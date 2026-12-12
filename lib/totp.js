// Two-step login: 6-digit codes from an authenticator app (TOTP, RFC 6238) and one-time backup codes.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newSecret = () => {
  const bytes = crypto.randomBytes(20);
  let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out; // 32 characters
};
const fromB32 = (s) => {
  let bits = '';
  for (const ch of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(ch); if (v < 0) throw new Error('bad secret'); bits += v.toString(2).padStart(5, '0'); }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
};

/** The 6-digit code for one 30-second step. */
export function codeAt(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromB32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}
export const stepNow = (t = Date.now()) => Math.floor(t / 30000);

/** Checks a code (allowing 30 s of clock difference either way). Returns the step it matched, or -1.
 *  lastStep: the step used last time, so the same code can't be used twice. */
export function checkCode(secret, code, lastStep = -1) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const now = stepNow();
  for (const s of [now, now - 1, now + 1]) {
    if (s <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(c))) return s;
  }
  return -1;
}

export const otpauthUrl = (secret, account) =>
  `otpauth://totp/${encodeURIComponent("Demetria's Diner")}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent("Demetria's Diner")}&algorithm=SHA1&digits=6&period=30`;

// ---- the secret is stored encrypted (a database leak alone doesn't give away the codes)
const key = () => crypto.createHash('sha256').update(`totp:${process.env.SESSION_SECRET || ''}`).digest();
export function seal(secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
export function unseal(box) {
  const [v, iv, tag, enc] = String(box || '').split('.');
  if (v !== 'v1') throw new Error('bad box');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}

// ---- backup codes: 8 × "xxxx-xxxx", each works once; only their hashes are kept
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
const hashCode = (c) => crypto.createHash('sha256').update('rc:' + c.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
export function newBackupCodes() {
  const codes = Array.from({ length: 8 }, () => { const b = crypto.randomBytes(8); let s = ''; for (const x of b) s += ALPHA[x % ALPHA.length]; return `${s.slice(0, 4)}-${s.slice(4)}`; });
  return { codes, hashes: codes.map(hashCode) };
}
/** If code is one of the backup codes, returns the list without it; otherwise null. */
export function useBackupCode(hashes, code) {
  const list = Array.isArray(hashes) ? hashes : [];
  const h = hashCode(String(code || ''));
  if (!/^[a-z0-9]{4}[\s-]?[a-z0-9]{4}$/i.test(String(code || '').trim())) return null;
  const i = list.indexOf(h);
  return i < 0 ? null : list.filter((_, k) => k !== i);
}
