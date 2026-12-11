// Phone notifications (Web Push) for the staff app: low stock alerts reach admins even when the app is closed.
// Keys are made once and kept in the database, so there is nothing to set up in Vercel.
import webpush from 'web-push';
import { sql, batch, getSettings } from './db.js';
import { permsOf } from './auth.js';
import { canUseLocation } from './cups.js';

let keys;
async function vapid() {
  if (keys) return keys;
  const rows = await sql`SELECT key, value FROM meta WHERE key IN ('vapid_public', 'vapid_private', 'push_subject')`;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (!m.vapid_public || !m.vapid_private) {
    const k = webpush.generateVAPIDKeys();
    await batch([
      sql`INSERT INTO meta (key, value) VALUES ('vapid_public', ${k.publicKey}) ON CONFLICT (key) DO NOTHING`,
      sql`INSERT INTO meta (key, value) VALUES ('vapid_private', ${k.privateKey}) ON CONFLICT (key) DO NOTHING`,
    ]);
    return vapid();
  }
  keys = { publicKey: m.vapid_public, privateKey: m.vapid_private, subject: m.push_subject || 'mailto:owner@demetrias.invalid' };
  return keys;
}
export const publicKey = async () => (await vapid()).publicKey;

export async function saveSubscription(user, sub, origin) {
  const endpoint = String(sub?.endpoint || ''), p256dh = String(sub?.keys?.p256dh || ''), auth = String(sub?.keys?.auth || '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || p256dh.length > 200 || !auth || auth.length > 100) return false;
  await sql`INSERT INTO push_subs (endpoint, user_id, p256dh, auth) VALUES (${endpoint}, ${user.id}, ${p256dh}, ${auth})
    ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, created_at = now()`;
  if (/^https:\/\/[^/]+$/.test(origin || '')) { await sql`INSERT INTO meta (key, value) VALUES ('push_subject', ${origin}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`; keys = undefined; }
  return true;
}
export const removeSubscription = (user, endpoint) => sql`DELETE FROM push_subs WHERE endpoint = ${String(endpoint || '')} AND user_id = ${user.id}`;
export async function deviceCount(user) { const [r] = await sql`SELECT COUNT(*)::int AS n FROM push_subs WHERE user_id = ${user.id}`; return r.n; }

/** Send one notification to each device of the given users. Dead subscriptions are removed. */
export async function sendTo(userIds, payload) {
  if (!userIds.length) return 0;
  const subs = await sql`SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ANY(${userIds})`;
  if (!subs.length) return 0;
  const k = await vapid();
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload),
        { vapidDetails: { subject: k.subject, publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 6 * 3600, timeout: 5000 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await sql`DELETE FROM push_subs WHERE endpoint = ${s.endpoint}`.catch(() => {});
      else console.error('push failed', e.statusCode || e.message);
    }
  }));
  return sent;
}

/** Everything low right now that this person may see (the list behind the notification). */
export async function lowList(user) {
  const S = await getSettings();
  const [prods, sups] = await batch([
    sql`SELECT id, name, stock, low_stock FROM products WHERE NOT deleted AND stock IS NOT NULL AND stock <= low_stock ORDER BY stock, name`,
    sql`SELECT s.id, s.name, s.unit, st.location, st.qty, s.low_at FROM supplies s JOIN supply_stock st ON st.supply_id = s.id
        WHERE s.active AND s.low_at IS NOT NULL AND st.qty <= s.low_at ORDER BY st.qty, s.name`,
  ]);
  const locOf = (k) => S.locations.find((l) => l.key === k);
  return [
    ...prods.map((p) => ({ kind: 'product', id: p.id, name: p.name, left: p.stock, unit: '', alertAt: p.low_stock })),
    ...sups.filter((x) => locOf(x.location) && canUseLocation(user, locOf(x.location)))
      .map((x) => ({ kind: 'supply', id: x.id, name: x.name, left: Number(x.qty), unit: x.unit, alertAt: Number(x.low_at), location: locOf(x.location).name })),
  ].sort((a, b) => a.left - b.left);
}

const fmt = (n) => Number(n).toLocaleString('en-PH', { maximumFractionDigits: 2 });
/**
 * Low stock: each product or supply is announced once when it reaches its "alert below" level,
 * and again only after it has been restocked above it.
 */
export async function checkLowStock() {
  try {
    const S = await getSettings();
    const [prods, sups, sent] = await batch([
      sql`SELECT id, name, stock, low_stock FROM products WHERE NOT deleted AND stock IS NOT NULL AND stock <= low_stock`,
      sql`SELECT s.id, s.name, s.unit, st.location, st.qty, s.low_at FROM supplies s JOIN supply_stock st ON st.supply_id = s.id
          WHERE s.active AND s.low_at IS NOT NULL AND st.qty <= s.low_at`,
      sql`SELECT k FROM low_alerts`,
    ]);
    const locs = S.locations, locOf = (k) => locs.find((l) => l.key === k);
    const now = [
      ...prods.map((p) => ({ k: `p:${p.id}`, text: `${p.name}: ${p.stock <= 0 ? 'out of stock' : `${p.stock} left`}` })),
      ...sups.filter((x) => locOf(x.location)).map((x) => ({ k: `s:${x.id}:${x.location}`, loc: locOf(x.location),
        text: `${x.name} at ${locOf(x.location).name}: ${Number(x.qty) <= 0 ? 'none left' : `${fmt(x.qty)} ${x.unit} left`}` })),
    ];
    const was = new Set(sent.map((r) => r.k)), low = new Set(now.map((x) => x.k));
    const fresh = now.filter((x) => !was.has(x.k)), cleared = [...was].filter((k) => !low.has(k));
    if (!fresh.length && !cleared.length) return 0;
    await batch([
      ...(cleared.length ? [sql`DELETE FROM low_alerts WHERE k = ANY(${cleared})`] : []),
      ...(fresh.length ? [sql`INSERT INTO low_alerts (k) SELECT unnest(${fresh.map((x) => x.k)}::text[]) ON CONFLICT DO NOTHING`] : []),
    ]);
    if (!fresh.length) return 0;
    const users = await sql`SELECT u.id, u.role, u.perms, u.locs FROM users u WHERE u.active AND NOT u.deleted AND EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id = u.id)`;
    let n = 0;
    for (const u of users) {
      if (!permsOf(u).includes('inventory')) continue;
      const mine = fresh.filter((x) => !x.loc || canUseLocation(u, x.loc));
      if (!mine.length) continue;
      n += await sendTo([u.id], { title: mine.length === 1 ? '⚠️ Low stock' : `⚠️ ${mine.length} items low`, body: mine.map((x) => x.text).join('\n'), tag: 'low-stock', url: '/staff#low' });
    }
    return n;
  } catch (e) {
    console.error('low stock check failed', e.message);
    return 0;
  }
}
