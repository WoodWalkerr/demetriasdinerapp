// Staff accounts and sign-in.
//   • Each person has their own username + password (stored as a scrypt hash).
//   • The very first sign-in: username "admin" + the STAFF_PASSWORD from your
//     environment variables creates the owner (admin) account.
//   • Sessions are a signed cookie; changing a password or role signs that person out everywhere.
import crypto from 'node:crypto';
import { HttpError } from './http.js';
import { sql, ensureSchema } from './db.js';
import { PERMS, ROLES } from './menu.js';

const COOKIE = 'dd_staff';
const MAX_AGE = 60 * 60 * 14; // 14 hours: one long shift

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new HttpError(500, 'SESSION_SECRET is not configured (32+ characters).');
  return s;
}
const sign = (v) => crypto.createHmac('sha256', secret()).update(v).digest('base64url');
const same = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32);
  return ['scrypt', salt.toString('base64url'), hash.toString('base64url')].join('$');
}
function verifyPassword(pw, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64url'), 32);
  const want = Buffer.from(hash, 'base64url');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const COMMON = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000',
  'qwerty123', 'qwertyuiop', 'iloveyou', 'abc12345', 'abcd1234', 'admin123', 'admin1234', 'welcome1', 'letmein1', 'changeme',
  'demetria', 'demetrias', 'demetriasdiner', 'diner123', 'matcha123', 'cashier1', 'staff123', 'p@ssw0rd', 'passw0rd']);
export function checkNewPassword(pw, username = '') {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Passwords need at least 8 characters.');
  if (pw.length > 100) throw new HttpError(400, 'That password is too long.');
  const low = pw.toLowerCase();
  if (COMMON.has(low) || /^(.)\1+$/.test(pw) || /^(0123456789|1234567890|9876543210)/.test(pw)) throw new HttpError(400, 'That password is too easy to guess. Try a short phrase, like "green cat drinks 3 lattes".');
  const u = String(username || '').trim().toLowerCase();
  if (u.length >= 3 && low.includes(u)) throw new HttpError(400, "Don't use your username in your password.");
}

/** Admins always hold every permission; others hold what was ticked for them. */
export function permsOf(u) {
  if (u.role === 'admin') return Object.keys(PERMS);
  const list = Array.isArray(u.perms) ? u.perms : ROLES[u.role]?.perms || [];
  return list.filter((p) => p in PERMS);
}
/** Areas this person can see but not change (super admins: none). */
export function viewOnlyOf(u) {
  if (u.role === 'admin') return [];
  const own = permsOf(u);
  return (Array.isArray(u.ro_perms) ? u.ro_perms : []).filter((p) => own.includes(p));
}
const READ = new Set(['GET', 'HEAD', 'OPTIONS']);

export function setSession(res, user) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  const payload = `${user.id}.${user.session_ver}.${exp}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${payload}.${sign(payload)}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Strict`);
}
export function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
}
function readSession(req) {
  const raw = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const parts = raw.slice(COOKIE.length + 1).split('.');
  if (parts.length !== 4) return null;
  const [id, ver, exp, sig] = parts;
  if (Number(exp) < Date.now() / 1000) return null;
  if (!same(sig, sign(`${id}.${ver}.${exp}`))) return null;
  return { id, ver: Number(ver) };
}

/** The user id in a valid session cookie (not yet checked against the database). Lets a screen start its reads at the same time as requireStaff. */
export const sessionUserId = (req) => readSession(req)?.id || '';

/** The signed-in staff member (with their open shift, if any), or null. One database query. */
// Light sign-in checks are remembered for 30 seconds on a warm server (the order board asks every few seconds).
// Only for viewing: anything that changes data always checks the database.
const lightCache = new Map();
export async function getStaff(req, light = false) {
  const s = readSession(req);
  if (!s) return null;
  if (light === 'cached') { const c = lightCache.get(`${s.id}.${s.ver}`); if (c && Date.now() - c.at < 30_000) return c.u; }
  await ensureSchema();
  // light: only what the screens that refresh every few seconds need (fewer columns = less data from the database)
  const [u] = light
    ? await sql`SELECT u.id, u.name, u.username, u.role, u.perms, u.ro_perms, u.session_ver, u.must_change_pw, u.dtr, u.created_at, sh.id AS shift_id
        FROM users u LEFT JOIN shifts sh ON sh.user_id = u.id AND sh.closed_at IS NULL
        WHERE u.id = ${s.id} AND u.active AND NOT u.deleted`
    : await sql`
    SELECT u.*, sh.id AS shift_id, sh.opened_at AS shift_opened_at, sh.opening_cents AS shift_opening_cents
    FROM users u LEFT JOIN shifts sh ON sh.user_id = u.id AND sh.closed_at IS NULL
    WHERE u.id = ${s.id} AND u.active AND NOT u.deleted`;
  if (!u || u.session_ver !== s.ver) return null;
  u.permList = permsOf(u);
  u.can = (p) => u.permList.includes(p);
  u.viewOnly = viewOnlyOf(u);
  u.canEdit = (p) => u.can(p) && !u.viewOnly.includes(p);
  if (light === 'cached') { if (lightCache.size > 200) lightCache.clear(); lightCache.set(`${s.id}.${s.ver}`, { u, at: Date.now() }); }
  return u;
}

/** Forget a remembered sign-in check (e.g. after their shift opens or closes). */
export const forgetStaff = (userId) => { if (!userId) return lightCache.clear(); for (const k of lightCache.keys()) if (k.startsWith(userId + '.')) lightCache.delete(k); };

/** Throws 401 when signed out, 403 when the permission is missing. */
export async function requireStaff(req, perm, light = false) {
  const u = await getStaff(req, light);
  if (!u) throw new HttpError(401, 'Please sign in.');
  if (perm && !u.can(perm)) throw new HttpError(403, `You don't have permission for this (${PERMS[perm] || perm}). Ask an admin.`);
  // view only: they can look, but anything that changes data is refused here, for every screen at once
  if (perm && !READ.has(req.method) && !u.canEdit(perm)) throw new HttpError(403, `View only: you can look at this, but you can't change it (${PERMS[perm] || perm}). Ask the super admin for edit access.`);
  return u;
}

/** Money actions (POS, cash in/out, collecting payment) need an open shift. */
export function requireShift(u) {
  if (!u.shift_id) throw new HttpError(409, 'Open your shift first (Shift tab).');
  return u.shift_id;
}

export const publicUser = (u) => ({
  id: u.id, name: u.name, username: u.username, role: u.role, perms: permsOf(u), viewOnly: viewOnlyOf(u), mustChangePassword: !!u.must_change_pw, dtr: u.dtr || null,
  active: u.active, email: u.email || '', lastLogin: u.last_login, createdAt: u.created_at, locs: Array.isArray(u.locs) ? u.locs : [],
  shiftReport: u.role === 'admin' || !!u.shift_report, // shift sales report in the portal: admins + people an admin allows
});

/** Sign in. On a fresh install, "admin" + STAFF_PASSWORD creates the owner account. */
export async function signIn(username, password) {
  await ensureSchema();
  const uname = String(username || '').trim().toLowerCase();
  if (!uname || typeof password !== 'string') throw new HttpError(400, 'Enter your username and password.');

  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM users WHERE NOT deleted`;
  if (n === 0) {
    const boot = process.env.STAFF_PASSWORD;
    if (!boot) throw new HttpError(500, 'No staff accounts yet and STAFF_PASSWORD is not set.');
    if (uname !== 'admin' || !same(password, boot)) {
      await new Promise((r) => setTimeout(r, 600));
      throw new HttpError(401, 'First sign-in: use username "admin" and the STAFF_PASSWORD from your settings.');
    }
    const [u] = await sql`INSERT INTO users (id, name, username, pass_hash, role, perms)
      VALUES (${crypto.randomUUID()}, 'Owner', 'admin', ${hashPassword(password)}, 'admin', ${JSON.stringify(ROLES.admin.perms)}::jsonb)
      RETURNING *`;
    return u;
  }

  const [u] = await sql`SELECT * FROM users WHERE lower(username) = ${uname} AND NOT deleted`;
  if (u?.locked_until && new Date(u.locked_until) > new Date()) {
    const m = Math.ceil((new Date(u.locked_until) - Date.now()) / 60000);
    throw new HttpError(429, `Too many wrong passwords. Try again in ${m} minute${m === 1 ? '' : 's'}, or ask an admin to reset it.`);
  }
  const okPass = !!u && verifyPassword(password, u.pass_hash);
  if (!u || !u.active || !okPass) {
    if (u && u.active) { // 5 wrong passwords in a row → locked for 10 minutes
      await sql`UPDATE users SET failed_logins = CASE WHEN failed_logins >= 4 THEN 0 ELSE failed_logins + 1 END,
        locked_until = CASE WHEN failed_logins >= 4 THEN now() + interval '10 minutes' ELSE locked_until END WHERE id = ${u.id}`;
    }
    await new Promise((r) => setTimeout(r, 600)); // slow down guessing
    throw new HttpError(401, u && !u.active && okPass ? 'This account is switched off. Ask an admin.' : 'Wrong username or password.');
  }
  await sql`UPDATE users SET last_login = now(), failed_logins = 0, locked_until = NULL WHERE id = ${u.id}`;
  return u;
}
