// Emails to newsletter subscribers: built from simple blocks (title, text, image, product, promo code, button, divider),
// sent through Resend. Every email has the person's own unsubscribe link (and the one-click unsubscribe header Gmail shows).
// Each address gets each email once, even if "Send" is pressed twice or a send is retried.
import crypto from 'node:crypto';
import { sql } from './db.js';
import { HttpError, clean } from './http.js';
import { codeLabel } from './promocodes.js';
import { photoUrl } from './pricing.js';

const RESEND = process.env.RESEND_API_BASE || 'https://api.resend.com';
export const BLOCK_TYPES = ['title', 'text', 'image', 'product', 'promo', 'button', 'divider'];
export const mailFrom = () => process.env.NEWS_FROM || process.env.SUMMARY_FROM || "Demetria's Diner <onboarding@resend.dev>";
export const mailReady = () => !!process.env.RESEND_API_KEY;
/** Resend's test sender only delivers to the Resend account's own email: customers need your own domain. */
export const testSenderOnly = () => /@resend\.dev>?$/i.test(mailFrom());

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const peso = (c) => '₱' + (c / 100).toLocaleString('en-PH', { maximumFractionDigits: 2 });
const okUrl = (u) => /^https?:\/\/[^\s"'<>]+$/i.test(u) || /^\/[^\s"'<>]*$/.test(u);

/** Clean what the editor sent: known block types, short texts, safe links. */
export function checkBlocks(list) {
  if (!Array.isArray(list)) throw new HttpError(400, 'Add at least one block.');
  if (list.length > 40) throw new HttpError(400, 'That email is too long: 40 blocks at most.');
  return list.map((b) => {
    const type = BLOCK_TYPES.includes(b?.type) ? b.type : null;
    if (!type) throw new HttpError(400, 'Unknown block.');
    if (type === 'title') return { type, text: clean(b.text, 120) };
    if (type === 'text') return { type, text: String(b.text ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').trim().slice(0, 2000) };
    if (type === 'image') {
      const src = String(b.src || '').trim(), link = String(b.link || '').trim();
      if (src && !okUrl(src)) throw new HttpError(400, 'That image address does not look right.');
      if (link && !okUrl(link)) throw new HttpError(400, 'Image links must start with https://');
      return { type, src: src.slice(0, 500), alt: clean(b.alt, 120), link: link.slice(0, 500) };
    }
    if (type === 'product') return { type, id: clean(b.id, 80) };
    if (type === 'promo') return { type, code: clean(b.code, 20).toUpperCase(), note: clean(b.note, 160) };
    if (type === 'button') {
      const url = String(b.url || '').trim() || '/';
      if (!okUrl(url)) throw new HttpError(400, 'Button links must start with https:// (or / for a page on your website).');
      return { type, text: clean(b.text, 40) || 'Order now', url: url.slice(0, 500) };
    }
    return { type: 'divider' };
  });
}

/** Products and promo codes the blocks mention (read once per email, not once per person). */
async function lookups(blocks) {
  const ids = [...new Set(blocks.filter((b) => b.type === 'product' && b.id).map((b) => b.id))];
  const codes = [...new Set(blocks.filter((b) => b.type === 'promo' && b.code).map((b) => b.code))];
  const [products, promos] = await Promise.all([
    ids.length ? sql`SELECT id, name, price, photo_ver, available, deleted FROM products WHERE id = ANY(${ids})` : [],
    codes.length ? sql`SELECT * FROM promo_codes WHERE upper(code) = ANY(${codes}) AND NOT deleted` : [],
  ]);
  return { products: new Map(products.map((p) => [p.id, p])), promos: new Map(promos.map((c) => [c.code.toUpperCase(), c])) };
}

const abs = (base, u) => (u.startsWith('/') ? base + u : u);
const btn = (href, text) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px auto"><tr><td style="border-radius:999px;background:#111111">
  <a href="${esc(href)}" style="display:inline-block;padding:12px 26px;font:600 16px/1 Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;border-radius:999px">${esc(text)}</a></td></tr></table>`;

/** The email itself. base = the website's address (for images and links); unsub = this person's unsubscribe link. */
export async function renderEmail({ subject, blocks }, { base, unsub = '#', look } = {}) {
  const L = look || (await lookups(blocks)), site = base + '/';
  const rows = blocks.map((b) => {
    if (b.type === 'title') return b.text ? `<h1 style="margin:8px 0 4px;font:800 26px/1.2 Arial,Helvetica,sans-serif;color:#111111;text-align:center">${esc(b.text)}</h1>` : '';
    if (b.type === 'text') return b.text ? `<p style="margin:10px 0;font:16px/1.55 Arial,Helvetica,sans-serif;color:#333333">${esc(b.text).replace(/\n/g, '<br>')}</p>` : '';
    if (b.type === 'image') {
      if (!b.src) return '';
      const img = `<img src="${esc(abs(base, b.src))}" alt="${esc(b.alt)}" width="520" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:14px;margin:10px auto">`;
      return b.link ? `<a href="${esc(abs(base, b.link))}">${img}</a>` : img;
    }
    if (b.type === 'product') {
      const p = L.products.get(b.id);
      if (!p || p.deleted) return '';
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:12px 0;border:1px solid #EDE3C4;border-radius:16px;background:#FFFDF6"><tr>
        ${p.photo_ver ? `<td width="140" style="padding:12px"><img src="${esc(base + photoUrl(p))}" alt="${esc(p.name)}" width="120" style="display:block;width:120px;height:auto;border-radius:12px;border:0"></td>` : ''}
        <td style="padding:12px;font-family:Arial,Helvetica,sans-serif"><div style="font:700 18px/1.3 Arial,Helvetica,sans-serif;color:#111111">${esc(p.name)}</div>
        <div style="margin:4px 0 10px;font:600 16px Arial,Helvetica,sans-serif;color:#066B23">${peso(p.price)}</div>
        <a href="${esc(site + '#menu')}" style="font:600 15px Arial,Helvetica,sans-serif;color:#066B23">Order now →</a></td></tr></table>`;
    }
    if (b.type === 'promo') {
      const c = L.promos.get(b.code);
      if (!c) return '';
      const extra = [c.min_cents ? `Min. order ${peso(c.min_cents)}` : '', c.ends_on ? `Until ${new Date(c.ends_on + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'short', day: 'numeric' })}` : '', c.channel === 'pos' ? 'At the counter' : c.channel === 'online' ? 'Online orders' : ''].filter(Boolean).join(' · ');
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0"><tr><td style="padding:18px;border:2px dashed #43B35E;border-radius:16px;background:#F1FAF3;text-align:center;font-family:Arial,Helvetica,sans-serif">
        <div style="font:600 15px Arial,Helvetica,sans-serif;color:#333333">${esc(b.note || codeLabel(c))}</div>
        <div style="margin:8px 0;font:800 28px/1.1 'Courier New',monospace;letter-spacing:3px;color:#111111">${esc(c.code)}</div>
        ${extra ? `<div style="font:13px Arial,Helvetica,sans-serif;color:#666666">${esc(extra)}</div>` : ''}</td></tr></table>`;
    }
    if (b.type === 'button') return btn(abs(base, b.url), b.text);
    return '<hr style="border:0;border-top:1px solid #EDE3C4;margin:18px 0">';
  }).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#FFF9E8">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFF9E8"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px"><tr><td style="padding:22px 20px">
<div style="text-align:center;font:800 20px Arial,Helvetica,sans-serif;color:#111111;margin-bottom:6px">🐱 Demetria's Diner</div>
${rows}
</td></tr></table>
<p style="max-width:520px;margin:16px auto 0;font:12px/1.5 Arial,Helvetica,sans-serif;color:#777777;text-align:center">You're getting this because you signed up on our website.<br>
<a href="${esc(unsub)}" style="color:#777777">Unsubscribe</a> · <a href="${esc(site)}" style="color:#777777">Order online</a></p>
</td></tr></table></body></html>`;
}

/** Plain-text copy (some inboxes prefer it; it also helps the email not look like spam). */
function plainText({ blocks }, L, base, unsub) {
  return blocks.map((b) => {
    if (b.type === 'title' || b.type === 'text') return b.text;
    if (b.type === 'product') { const p = L.products.get(b.id); return p && !p.deleted ? `${p.name} · ${peso(p.price)}` : ''; }
    if (b.type === 'promo') { const c = L.promos.get(b.code); return c ? `${b.note || codeLabel(c)}: ${c.code}` : ''; }
    if (b.type === 'button') return `${b.text}: ${abs(base, b.url)}`;
    return '';
  }).filter(Boolean).join('\n\n') + `\n\n—\nDemetria's Diner · ${base}/\nUnsubscribe: ${unsub}`;
}

async function resend(path, payload) {
  const r = await fetch(RESEND + path, { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `The email service said: ${out.message || out.error || r.status}`);
  return out;
}
const message = async (mail, to, token, base, L) => {
  const unsub = `${base}/api/news?unsub=${token}`;
  return { from: mailFrom(), to: [to], subject: mail.subject, html: await renderEmail(mail, { base, unsub, look: L }), text: plainText(mail, L, base, unsub),
    headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
};

/** One test copy (to you). Its unsubscribe link is a sample that does nothing. */
export async function sendTest(mail, to, base) {
  if (!mailReady()) throw new HttpError(409, "Email isn't set up yet. Add RESEND_API_KEY in Vercel.");
  const L = await lookups(mail.blocks), m = await message({ ...mail, subject: `[Test] ${mail.subject}` }, to, 'sample', base, L);
  return resend('/emails', m);
}

/** Send to everyone subscribed who hasn't had this email yet (100 per request to Resend). */
export async function sendToAll(mail, base, onlyEmail = null) {
  if (!mailReady()) throw new HttpError(409, "Email isn't set up yet. Add RESEND_API_KEY in Vercel.");
  const L = await lookups(mail.blocks);
  const people = onlyEmail
    ? await sql`SELECT email, token FROM subscribers WHERE email = ${onlyEmail} AND unsub_at IS NULL`
    : await sql`SELECT s.email, s.token FROM subscribers s WHERE s.unsub_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM email_sends e WHERE e.campaign_id = ${mail.id} AND e.email = s.email AND e.error IS NULL) ORDER BY s.subscribed_at`;
  let sent = 0, failed = 0, lastError = '';
  for (let i = 0; i < people.length; i += 100) {
    const group = people.slice(i, i + 100);
    try {
      const msgs = await Promise.all(group.map((p) => message(mail, p.email, p.token, base, L)));
      if (msgs.length === 1) await resend('/emails', msgs[0]); else await resend('/emails/batch', msgs);
      for (const p of group) await sql`INSERT INTO email_sends (campaign_id, email) VALUES (${mail.id}, ${p.email}) ON CONFLICT (campaign_id, email) DO UPDATE SET error = NULL, sent_at = now()`;
      sent += group.length;
    } catch (e) {
      lastError = e.message; failed += group.length;
      for (const p of group) await sql`INSERT INTO email_sends (campaign_id, email, error) VALUES (${mail.id}, ${p.email}, ${String(e.message).slice(0, 300)}) ON CONFLICT (campaign_id, email) DO NOTHING`;
    }
  }
  return { sent, failed, error: lastError };
}

/** After someone signs up: the welcome email, once per address (signing up again later doesn't resend it). */
export async function sendWelcome(email, base) {
  try {
    if (!mailReady()) return false;
    const [w] = await sql`SELECT id, subject, blocks FROM email_campaigns WHERE id = 'welcome' AND status = 'on'`;
    if (!w || !w.subject || !(w.blocks || []).length) return false;
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM email_sends WHERE campaign_id = 'welcome' AND email = ${email} AND error IS NULL`;
    if (n) return false;
    const r = await sendToAll({ id: 'welcome', subject: w.subject, blocks: w.blocks }, base, email);
    return r.sent === 1;
  } catch (e) { console.error('welcome email failed', e.message); return false; }
}

export const newId = () => 'em_' + crypto.randomBytes(8).toString('hex');
