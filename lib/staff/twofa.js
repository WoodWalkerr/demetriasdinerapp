// /api/staff/twofa   two-step login for your own account (any signed-in staff member)
//   GET                                   {on, backupLeft}
//   POST {action:'start'}                 a new secret to scan → {qr (svg), secret, url}
//   POST {action:'confirm', code}         first code from the app turns it on → {codes: [8 backup codes]} (shown once)
//   POST {action:'codes', password}       new backup codes (old ones stop working)
//   POST {action:'off', password}         turn it off
import QRCode from 'qrcode';
import { body, HttpError } from '../http.js';
import { sql, audit } from '../db.js';
import { requireStaff, signIn, setSession } from '../auth.js';
import { limit } from '../ratelimit.js';
import { newSecret, seal, unseal, checkCode, otpauthUrl, newBackupCodes } from '../totp.js';

export async function twofa(req, res) {
  const me = await requireStaff(req);
  const [u] = await sql`SELECT id, username, totp_secret, totp_pending, recovery FROM users WHERE id = ${me.id}`;
  if (req.method === 'GET') return res.status(200).json({ on: !!u.totp_secret, backupLeft: u.totp_secret ? (u.recovery || []).length : 0 });
  const b = body(req);
  await limit(req, 'twofa', 15, 15 * 60, me.id);
  if (b.action === 'start') {
    if (u.totp_secret) throw new HttpError(409, 'Two-step login is already on. Turn it off first to move it to a new phone.');
    const secret = newSecret(), url = otpauthUrl(secret, u.username);
    await sql`UPDATE users SET totp_pending = ${seal(secret)} WHERE id = ${u.id}`;
    const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
    return res.status(200).json({ qr, secret: secret.match(/.{1,4}/g).join(' '), url });
  }
  if (b.action === 'confirm') {
    if (u.totp_secret) throw new HttpError(409, 'Two-step login is already on.');
    if (!u.totp_pending) throw new HttpError(409, 'Start again: tap "Turn on".');
    const secret = unseal(u.totp_pending), step = checkCode(secret, b.code);
    if (step < 0) throw new HttpError(400, "That code doesn't match. Check the time on your phone is automatic and type the newest code.");
    const { codes, hashes } = newBackupCodes();
    await sql`UPDATE users SET totp_secret = ${u.totp_pending}, totp_pending = NULL, totp_step = ${step}, recovery = ${JSON.stringify(hashes)}::jsonb,
      session_ver = session_ver + 1 WHERE id = ${u.id}`; // other devices sign in again with a code
    await audit(me, '2fa.on', u.username);
    const [fresh] = await sql`SELECT * FROM users WHERE id = ${u.id}`;
    setSession(res, fresh); // keep this device signed in
    return res.status(200).json({ ok: true, codes });
  }
  if (b.action === 'codes' || b.action === 'off') {
    if (!u.totp_secret) throw new HttpError(409, 'Two-step login is off.');
    await signIn(u.username, b.password); // throws if the password is wrong
    if (b.action === 'codes') {
      const { codes, hashes } = newBackupCodes();
      await sql`UPDATE users SET recovery = ${JSON.stringify(hashes)}::jsonb WHERE id = ${u.id}`;
      await audit(me, '2fa.codes', u.username);
      return res.status(200).json({ ok: true, codes });
    }
    await sql`UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_step = NULL, recovery = NULL WHERE id = ${u.id}`;
    await audit(me, '2fa.off', u.username);
    return res.status(200).json({ ok: true });
  }
  throw new HttpError(400, 'Unknown action.');
}
