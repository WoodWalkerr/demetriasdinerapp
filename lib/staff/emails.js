// /api/staff/emails   emails to newsletter subscribers (permission: settings; only admins send to everyone)
//   GET                                   list of emails + the welcome email + what the builder needs (products, codes, counts)
//   GET ?id=…                             one email
//   POST {action:'save', id?, subject, blocks}       save (new emails get an id)
//   POST {action:'preview', subject, blocks}         → {html}
//   POST {action:'test', id, to}          a test copy to one address
//   POST {action:'save', …, audience: 'customers'|'staff'}   who it's for: newsletter subscribers or the team
//   GET ?people=ID                        everyone it can go to (subscribers, or staff with an email), and whether they already got it
//   POST {action:'send', id, to?: [emails]}   send to everyone, or only the people picked (admins only; each person gets it once)
//   POST {action:'welcome', on}           turn the welcome email on / off
//   POST {action:'photo', photo}          upload a photo for an email → {src}
//   DELETE {id}                           delete a draft
import crypto from 'node:crypto';
import { HttpError, body, clean } from '../http.js';
import { sql, audit } from '../db.js';
import { requireStaff } from '../auth.js';
import { normEmail } from '../newsletter.js';
import { baseUrl } from '../paymongo.js';
import { codeLabel } from '../promocodes.js';
import { photoUrl } from '../pricing.js';
import { checkBlocks, renderEmail, sendTest, sendToAll, mailReady, mailFrom, testSenderOnly, newId } from '../mailer.js';

const shape = (c) => ({ id: c.id, audience: c.audience === 'staff' ? 'staff' : 'customers', subject: c.subject, preheader: c.preheader || '', blocks: c.blocks, status: c.status, sentAt: c.sent_at, sentCount: c.sent_count, updatedAt: c.updated_at });
const WELCOME_START = { subject: 'Welcome to Demetria\'s Diner 💚', preheader: 'Thanks for signing up. Here is what to expect.', blocks: [
  { type: 'title', text: 'Thanks for signing up!' },
  { type: 'text', text: "You'll be the first to hear about new drinks, promo codes and Buy 1 Take 1 deals." },
  { type: 'button', text: 'See the menu', url: '/#menu' },
] };

export async function emails(req, res) {
  const me = await requireStaff(req, 'settings');
  const base = baseUrl(req);
  if (req.method === 'GET' && req.query.people !== undefined) {
    const id = String(req.query.people);
    const [c] = await sql`SELECT audience FROM email_campaigns WHERE id = ${id}`;
    if ((req.query.aud || c?.audience) === 'staff') {
      const rows = await sql`SELECT DISTINCT ON (lower(u.email)) lower(u.email) AS email, u.name, u.role, EXISTS (SELECT 1 FROM email_sends e WHERE e.campaign_id = ${id} AND e.email = lower(u.email) AND e.error IS NULL) AS got
        FROM users u WHERE NOT u.deleted AND u.active AND u.email IS NOT NULL ORDER BY lower(u.email), u.name`;
      const [{ missing }] = await sql`SELECT COUNT(*)::int AS missing FROM users WHERE NOT deleted AND active AND email IS NULL`;
      return res.status(200).json({ audience: 'staff', missing, people: rows.sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ email: r.email, name: r.name, role: r.role, got: r.got })) });
    }
    const rows = await sql`SELECT s.email, s.name, s.subscribed_at, EXISTS (SELECT 1 FROM email_sends e WHERE e.campaign_id = ${id} AND e.email = s.email AND e.error IS NULL) AS got
      FROM subscribers s WHERE s.unsub_at IS NULL ORDER BY s.subscribed_at DESC`;
    return res.status(200).json({ audience: 'customers', people: rows.map((r) => ({ email: r.email, name: r.name || '', since: r.subscribed_at, got: r.got })) });
  }
  if (req.method === 'GET' && req.query.id) {
    const [c] = await sql`SELECT * FROM email_campaigns WHERE id = ${String(req.query.id)}`;
    if (!c) throw new HttpError(404, 'That email is gone.');
    return res.status(200).json(shape(c));
  }
  if (req.method === 'GET') {
    const [list, [w], products, codes, [{ subs }]] = await Promise.all([
      sql`SELECT id, audience, subject, '' AS preheader, status, sent_at, sent_count, updated_at, '[]'::jsonb AS blocks FROM email_campaigns WHERE id <> 'welcome' ORDER BY updated_at DESC LIMIT 50`,
      sql`SELECT * FROM email_campaigns WHERE id = 'welcome'`,
      sql`SELECT id, name, price, photo_ver FROM products WHERE NOT deleted ORDER BY cat, sort, name`,
      sql`SELECT * FROM promo_codes WHERE NOT deleted AND active ORDER BY created_at DESC`,
      sql`SELECT COUNT(*)::int AS subs FROM subscribers WHERE unsub_at IS NULL`,
    ]);
    const [{ team }] = await sql`SELECT COUNT(DISTINCT lower(email))::int AS team FROM users WHERE NOT deleted AND active AND email IS NOT NULL`;
    const [{ welcomed }] = await sql`SELECT COUNT(*)::int AS welcomed FROM email_sends WHERE campaign_id = 'welcome' AND error IS NULL`;
    return res.status(200).json({
      emails: list.map(shape), welcome: w ? { ...shape(w), on: w.status === 'on', sentCount: welcomed } : { id: 'welcome', ...WELCOME_START, on: false, sentCount: 0 },
      products: products.map((p) => ({ id: p.id, name: p.name, price: p.price, img: p.photo_ver ? photoUrl(p) : null })),
      codes: codes.map((c) => ({ code: c.code, label: codeLabel(c) })),
      subscribers: subs, team, ready: mailReady(), from: mailFrom(), testSender: testSenderOnly(), canSend: me.role === 'admin',
    });
  }
  if (req.method === 'DELETE') {
    const id = String(body(req).id || '');
    if (id === 'welcome') throw new HttpError(400, 'Turn the welcome email off instead.');
    const r = await sql`DELETE FROM email_campaigns WHERE id = ${id} AND status = 'draft' RETURNING subject`;
    if (!r.length) throw new HttpError(409, 'Only drafts can be deleted.');
    await audit(me, 'email.delete', r[0].subject);
    return res.status(200).json({ ok: true });
  }
  const b = body(req);
  if (b.action === 'photo') {
    const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.photo || ''));
    if (!m) throw new HttpError(400, 'Upload a JPG or PNG photo.');
    if (m[2].length > 900_000) throw new HttpError(400, 'That photo is too large. Please try a smaller one.');
    const id = crypto.randomBytes(10).toString('hex');
    await sql`INSERT INTO email_images (id, mime, data) VALUES (${id}, ${m[1]}, ${m[2]})`;
    return res.status(200).json({ src: `/api/news?img=${id}` });
  }
  if (b.action === 'preview') {
    const blocks = checkBlocks(b.blocks);
    return res.status(200).json({ html: await renderEmail({ subject: clean(b.subject, 120), preheader: clean(b.preheader, 150), blocks }, { base: '', unsub: '#', staff: b.audience === 'staff' }) });
  }
  if (b.action === 'save') {
    const subject = clean(b.subject, 120), preheader = clean(b.preheader, 150), blocks = checkBlocks(b.blocks);
    const audience = b.audience === 'staff' ? 'staff' : 'customers';
    if (!subject) throw new HttpError(400, 'Add a subject: it is the first thing people see in their inbox.');
    let id = String(b.id || '');
    if (id === 'welcome') {
      await sql`INSERT INTO email_campaigns (id, subject, preheader, blocks, status, created_by) VALUES ('welcome', ${subject}, ${preheader}, ${JSON.stringify(blocks)}::jsonb, 'off', ${me.id})
        ON CONFLICT (id) DO UPDATE SET subject = EXCLUDED.subject, preheader = EXCLUDED.preheader, blocks = EXCLUDED.blocks, updated_at = now()`;
    } else if (id) {
      const r = await sql`UPDATE email_campaigns SET subject = ${subject}, preheader = ${preheader}, audience = ${audience}, blocks = ${JSON.stringify(blocks)}::jsonb, updated_at = now() WHERE id = ${id} AND status = 'draft' RETURNING id`;
      if (!r.length) throw new HttpError(409, 'This email was already sent, so it cannot be changed. Make a copy instead.');
    } else {
      id = newId();
      await sql`INSERT INTO email_campaigns (id, audience, subject, preheader, blocks, created_by) VALUES (${id}, ${audience}, ${subject}, ${preheader}, ${JSON.stringify(blocks)}::jsonb, ${me.id})`;
    }
    const [c] = await sql`SELECT * FROM email_campaigns WHERE id = ${id}`;
    return res.status(200).json(shape(c));
  }
  if (b.action === 'welcome') {
    const [w] = await sql`SELECT subject, blocks FROM email_campaigns WHERE id = 'welcome'`;
    if (b.on && (!w || !w.subject || !(w.blocks || []).length)) throw new HttpError(400, 'Save the welcome email first.');
    if (b.on && !mailReady()) throw new HttpError(409, "Email isn't set up yet. Add RESEND_API_KEY in Vercel.");
    await sql`UPDATE email_campaigns SET status = ${b.on ? 'on' : 'off'}, updated_at = now() WHERE id = 'welcome'`;
    await audit(me, 'email.welcome', b.on ? 'on' : 'off');
    return res.status(200).json({ ok: true, on: !!b.on });
  }
  const [c] = await sql`SELECT * FROM email_campaigns WHERE id = ${String(b.id || '')}`;
  if (!c) throw new HttpError(404, 'Save the email first.');
  const mail = { id: c.id, audience: c.audience === 'staff' ? 'staff' : 'customers', subject: c.subject, preheader: c.preheader || '', blocks: c.blocks };
  if (b.action === 'test') {
    const to = normEmail(b.to);
    if (!to) throw new HttpError(400, 'Enter the email address to send the test to.');
    await sendTest(mail, to, base);
    return res.status(200).json({ ok: true, to });
  }
  if (b.action === 'send') {
    if (me.role !== 'admin') throw new HttpError(403, 'Only an admin can send emails.');
    if (c.id === 'welcome') throw new HttpError(400, 'The welcome email goes out by itself when someone signs up.');
    if (c.status === 'sent' && !b.retry) throw new HttpError(409, 'This email was already sent.');
    let pick = null;
    if (b.to !== undefined) {
      if (!Array.isArray(b.to) || b.to.length > 20000) throw new HttpError(400, 'Pick who gets it.');
      pick = [...new Set(b.to.map(normEmail).filter(Boolean))];
      if (!pick.length) throw new HttpError(400, 'Pick at least one person.');
    }
    if (testSenderOnly()) throw new HttpError(409, "Your sender is Resend's test address, which only reaches your own inbox. Verify your domain in Resend and set NEWS_FROM in Vercel first.");
    const [{ claimed }] = await sql`WITH x AS (UPDATE email_campaigns SET status = 'sending', updated_at = now() WHERE id = ${c.id} AND (status IN ('draft', 'sent') OR (status = 'sending' AND updated_at < now() - interval '10 minutes')) RETURNING 1) SELECT COUNT(*)::int AS claimed FROM x`;
    if (!claimed) throw new HttpError(409, 'This email is already being sent.');
    let r;
    try { r = await sendToAll(mail, base, null, pick); }
    finally {
      const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM email_sends WHERE campaign_id = ${c.id} AND error IS NULL`;
      await sql`UPDATE email_campaigns SET status = 'sent', sent_at = COALESCE(sent_at, now()), sent_count = ${n}, updated_at = now() WHERE id = ${c.id}`;
    }
    await audit(me, 'email.send', c.subject, { sent: r.sent, failed: r.failed });
    return res.status(200).json(r);
  }
  throw new HttpError(400, 'Unknown action.');
}
