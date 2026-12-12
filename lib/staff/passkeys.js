// /api/staff/passkey   sign in with fingerprint / Face ID (passkeys)
//   GET                                          your devices → {items:[{id,name,created,lastUsed}]}
//   POST {action:'reg-options', password?, name} start adding this device (password, or signed in in the last 10 minutes)
//   POST {action:'reg-verify', ticket, response} finish adding it
//   POST {action:'remove', id}                   remove one of your devices
//   POST {action:'login-options'}                (signed out) start a fingerprint sign-in
//   POST {action:'login-verify', ticket, response}
import crypto from 'node:crypto';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { body, HttpError } from '../http.js';
import { sql, audit, ensureSchema } from '../db.js';
import { requireStaff, signIn, setSession } from '../auth.js';
import { limit } from '../ratelimit.js';

const RP_NAME = "Demetria's Diner";
const MAX_DEVICES = 10;
const b64u = (buf) => Buffer.from(buf).toString('base64url');

function site(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const rpID = host.replace(/:\d+$/, '');
  if (!rpID) throw new HttpError(400, 'Unknown site.');
  const local = rpID === 'localhost' || rpID === '127.0.0.1';
  return { rpID, origin: `${local ? 'http' : 'https'}://${host}` };
}

async function newTicket(challenge, kind, userId = null) {
  const id = crypto.randomBytes(18).toString('base64url');
  await sql`DELETE FROM passkey_challenges WHERE expires_at < now()`;
  await sql`INSERT INTO passkey_challenges (id, challenge, kind, user_id, expires_at)
    VALUES (${id}, ${challenge}, ${kind}, ${userId}, now() + interval '3 minutes')`;
  return id;
}
async function takeTicket(id, kind) {
  const [t] = await sql`DELETE FROM passkey_challenges WHERE id = ${String(id || '')} AND kind = ${kind} AND expires_at > now() RETURNING *`;
  if (!t) throw new HttpError(400, 'That took too long. Try again.');
  return t;
}
const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) || 'This device';

export async function passkey(req, res) {
  await ensureSchema();
  const b = req.method === 'POST' ? body(req) : {};

  // ---- signed out: fingerprint sign-in
  if (b.action === 'login-options') {
    await limit(req, 'passkey-login', 30, 15 * 60);
    const { rpID } = site(req);
    const opts = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 60000 });
    return res.status(200).json({ ticket: await newTicket(opts.challenge, 'login'), options: opts });
  }
  if (b.action === 'login-verify') {
    await limit(req, 'passkey-login', 30, 15 * 60);
    const t = await takeTicket(b.ticket, 'login');
    const resp = b.response || {};
    const [pk] = await sql`SELECT * FROM passkeys WHERE id = ${String(resp.id || '')}`;
    const fail = async (why) => {
      await audit(null, 'login.failed', `fingerprint (${why})`).catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
      throw new HttpError(401, "That fingerprint isn't set up for an account here. Sign in with your password, then add this device.");
    };
    if (!pk) return fail('unknown device');
    const [u] = await sql`SELECT * FROM users WHERE id = ${pk.user_id} AND NOT deleted`;
    if (!u || !u.active) return fail('account off');
    if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(429, 'This account is locked for a few minutes. Try again later, or ask an admin.');
    const { rpID, origin } = site(req);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: resp, expectedChallenge: t.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: pk.id, publicKey: new Uint8Array(Buffer.from(pk.public_key, 'base64url')), counter: Number(pk.counter), transports: pk.transports || undefined },
      });
    } catch { return fail('check failed'); }
    if (!v.verified) return fail('check failed');
    await sql`UPDATE passkeys SET counter = ${v.authenticationInfo.newCounter}, last_used = now() WHERE id = ${pk.id}`;
    await sql`UPDATE users SET last_login = now(), failed_logins = 0, locked_until = NULL WHERE id = ${u.id}`;
    setSession(res, u);
    await audit(u, 'login', `${u.username} · fingerprint (${pk.name})`);
    return res.status(200).json({ ok: true });
  }

  // ---- signed in: your own devices
  const me = await requireStaff(req);
  if (req.method === 'GET') {
    const rows = await sql`SELECT id, name, created_at, last_used FROM passkeys WHERE user_id = ${me.id} ORDER BY created_at`;
    return res.status(200).json({ items: rows.map((r) => ({ id: r.id, name: r.name, created: r.created_at, lastUsed: r.last_used })) });
  }
  await limit(req, 'passkey', 20, 15 * 60, me.id);
  if (b.action === 'reg-options') {
    const [fresh] = await sql`SELECT last_login > now() - interval '10 minutes' AS ok FROM users WHERE id = ${me.id}`;
    if (!b.password && !fresh?.ok) throw new HttpError(401, 'Type your password first.');
    if (b.password) try { await signIn(me.username, b.password); } catch (e) {
      if (e.status === 429) throw e; // locked after too many wrong passwords: say so, don't call it "wrong"
      throw new HttpError(401, 'That password is wrong. Type the password you use to sign in (not the 6-digit code). If your browser filled it in, clear it and type it yourself.');
    }
    const mine = await sql`SELECT id, transports FROM passkeys WHERE user_id = ${me.id}`;
    if (mine.length >= MAX_DEVICES) throw new HttpError(400, `You already have ${MAX_DEVICES} devices. Remove one first.`);
    const { rpID } = site(req);
    const opts = await generateRegistrationOptions({
      rpName: RP_NAME, rpID, userName: me.username, userDisplayName: me.name, userID: new TextEncoder().encode(me.id),
      attestationType: 'none', timeout: 60000, preferredAuthenticatorType: 'localDevice', // this phone's own fingerprint / Face ID, not a USB / NFC key
      authenticatorSelection: { residentKey: 'required', userVerification: 'required', authenticatorAttachment: 'platform' },
      excludeCredentials: mine.map((m) => ({ id: m.id, transports: m.transports || undefined })),
    });
    const ticket = await newTicket(opts.challenge, 'reg:' + cleanName(b.name), me.id);
    return res.status(200).json({ ticket, options: opts });
  }
  if (b.action === 'reg-verify') {
    const [t] = await sql`DELETE FROM passkey_challenges WHERE id = ${String(b.ticket || '')} AND user_id = ${me.id} AND kind LIKE 'reg:%' AND expires_at > now() RETURNING *`;
    if (!t) throw new HttpError(400, 'That took too long. Try again.');
    const { rpID, origin } = site(req);
    let v;
    try {
      v = await verifyRegistrationResponse({ response: b.response || {}, expectedChallenge: t.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    } catch { throw new HttpError(400, "This device couldn't be added. Try again."); }
    if (!v.verified || !v.registrationInfo) throw new HttpError(400, "This device couldn't be added. Try again.");
    const c = v.registrationInfo.credential, name = t.kind.slice(4);
    const [dup] = await sql`SELECT user_id FROM passkeys WHERE id = ${c.id}`;
    if (dup) throw new HttpError(409, 'This device is already added.');
    await sql`INSERT INTO passkeys (id, user_id, public_key, counter, transports, name)
      VALUES (${c.id}, ${me.id}, ${b64u(c.publicKey)}, ${c.counter}, ${JSON.stringify(c.transports || b.response?.response?.transports || [])}::jsonb, ${name})`;
    await audit(me, 'passkey.add', `${me.username} · ${name}`);
    return res.status(200).json({ ok: true, name });
  }
  if (b.action === 'remove') {
    const [r] = await sql`DELETE FROM passkeys WHERE id = ${String(b.id || '')} AND user_id = ${me.id} RETURNING name`;
    if (!r) throw new HttpError(404, 'Not found.');
    await audit(me, 'passkey.remove', `${me.username} · ${r.name}`);
    return res.status(200).json({ ok: true });
  }
  throw new HttpError(400, 'Unknown action.');
}
