import crypto from 'node:crypto';
import { body, HttpError, clean, BUILD } from '../http.js';
import { getSettings } from '../db.js';
import { sql, batch, versionQuery, audit } from '../db.js';
import { PERMS, ROLES } from '../menu.js';
import { limit } from '../ratelimit.js';
import { normEmail } from '../newsletter.js';
import { signIn, setSession, clearSession, getStaff, requireStaff, publicUser, hashPassword, checkNewPassword, permsOf } from '../auth.js';

export const meView = (u, v) => ({
  signedIn: true, v, build: BUILD,
  user: { ...publicUser(u), perms: u.permList, theme: u.theme || 'auto' },
  shift: u.shift_id ? { id: u.shift_id, openedAt: u.shift_opened_at, openingCents: u.shift_opening_cents } : null,
  roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, { label: r.label, perms: r.perms }])),
  permLabels: PERMS,
});

// POST /api/staff/login {username, password} · GET → who is signed in
export async function login(req, res) {
  if (req.method === 'GET') {
    const u = await getStaff(req);
    if (!u) return res.status(200).json({ signedIn: false, build: BUILD });
    const [v] = await versionQuery();
    return res.status(200).json(meView(u, v?.value));
  }
  const { username, password } = body(req);
  await limit(req, 'login', 20, 15 * 60);
  let u;
  try { u = await signIn(username, password); } catch (e) {
    await audit(null, 'login.failed', clean(username, 40)).catch(() => {});
    throw e;
  }
  setSession(res, u);
  await audit(u, 'login', u.username);
  res.status(200).json(await viewFor(u.id));
}
async function viewFor(id) {
  const [u] = await sql`SELECT u.*, sh.id AS shift_id, sh.opened_at AS shift_opened_at, sh.opening_cents AS shift_opening_cents
    FROM users u LEFT JOIN shifts sh ON sh.user_id = u.id AND sh.closed_at IS NULL WHERE u.id = ${id}`;
  u.permList = permsOf(u);
  const [v] = await versionQuery();
  return meView(u, v?.value);
}

// POST /api/staff/logout
export async function logout(_req, res) {
  clearSession(res);
  res.status(200).json({ signedIn: false });
}

// PUT /api/staff/me {theme: 'light'|'dark'|'auto'}: your saved theme
// PUT /api/staff/me {currentPassword, newPassword}: change your own password
export async function me(req, res) {
  const u = await requireStaff(req);
  const b = body(req);
  if (b.theme !== undefined) {
    if (!['light', 'dark', 'auto'].includes(b.theme)) throw new HttpError(400, 'Unknown theme.');
    await sql`UPDATE users SET theme = ${b.theme} WHERE id = ${u.id}`;
    return res.status(200).json({ ok: true, theme: b.theme });
  }
  const { currentPassword, newPassword } = b;
  await limit(req, 'password', 10, 15 * 60, u.id);
  await signIn(u.username, currentPassword); // throws if the current password is wrong
  checkNewPassword(newPassword, u.username);
  if (currentPassword === newPassword) throw new HttpError(400, 'Choose a new password that is different from the current one.');
  const [x] = await sql`UPDATE users SET pass_hash = ${hashPassword(newPassword)}, must_change_pw = FALSE, session_ver = session_ver + 1 WHERE id = ${u.id} RETURNING *`;
  await audit(u, 'user.password', u.username);
  setSession(res, x);
  res.status(200).json({ ok: true });
}

// /api/staff/users  (permission: users)
//   GET                                     list
//   POST {name, username, password, role, perms[]}
//   PUT  {id, name?, username?, role?, perms?, active?, password?, locs?}   (locs = restricted locations like New Road: only an ADMIN can grant)
//   DELETE {id}
export async function users(req, res) {
  const me = await requireStaff(req, 'users');
  const cleanPerms = (role, perms) => (role === 'admin' ? ROLES.admin.perms : (Array.isArray(perms) ? perms : ROLES[role]?.perms || []).filter((p) => p in PERMS));
  const checkRole = (r) => { if (!ROLES[r]) throw new HttpError(400, 'Choose a role.'); return r; };
  // only a super admin creates, changes or removes admins (and decides what they can only view)
  const ADMINS = new Set(['admin', 'subadmin']), boss = me.role === 'admin';
  const guardAdmins = (...roles) => { if (!boss && roles.some((r) => ADMINS.has(r))) throw new HttpError(403, 'Only the super admin can add or change admins.'); };
  const cleanRo = (role, perms, ro, fallback) => {
    if (role === 'admin') return [];
    const list = ro === undefined ? fallback : Array.isArray(ro) ? ro : [];
    return [...new Set(list.map(String))].filter((p) => perms.includes(p));
  };
  const checkUsername = (s) => {
    const n = String(s || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(n)) throw new HttpError(400, 'Usernames are 3–30 letters, numbers, dots or dashes (no spaces).');
    return n;
  };
  const taken = async (uname, exceptId = '') => {
    const [x] = await sql`SELECT id FROM users WHERE lower(username) = ${uname} AND NOT deleted AND id <> ${exceptId}`;
    if (x) throw new HttpError(409, 'That username is already used.');
  };
  const activeAdmins = async (exceptId) => {
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin' AND active AND NOT deleted AND id <> ${exceptId}`;
    return n;
  };

  if (req.method === 'GET') {
    const rows = await sql`SELECT u.* FROM users u WHERE NOT deleted ORDER BY role = 'admin' DESC, role = 'subadmin' DESC, name`;
    return res.status(200).json({ users: rows.map(publicUser), roles: ROLES, permLabels: PERMS, restrictedLocations: (await getSettings()).locations.filter((l) => l.restricted) });
  }
  const b = body(req);
  if (req.method === 'POST') {
    const name = clean(b.name, 60);
    if (!name) throw new HttpError(400, "Enter the staff member's name.");
    const uname = checkUsername(b.username);
    await taken(uname);
    checkNewPassword(b.password, uname);
    const role = checkRole(b.role || 'cashier');
    guardAdmins(role);
    const perms = cleanPerms(role, b.perms);
    const ro = cleanRo(role, perms, boss ? b.viewOnly : undefined, ROLES[role]?.viewOnly ? perms : []);
    // admin-only grants (shift report, New Road): ignored unless an admin is creating the account
    const grants = me.role === 'admin' ? await adminGrants(b, { locs: [], shift_report: false }) : { locs: [], shift_report: false };
    const email = me.role === 'admin' ? staffEmail(b.email) : null;
    const [u] = await sql`INSERT INTO users (id, name, username, pass_hash, role, perms, ro_perms, must_change_pw, locs, shift_report, email)
      VALUES (${crypto.randomUUID()}, ${name}, ${uname}, ${hashPassword(b.password)}, ${role}, ${JSON.stringify(perms)}::jsonb, ${JSON.stringify(ro)}::jsonb, ${b.temporary !== false},
        ${JSON.stringify(grants.locs)}::jsonb, ${grants.shift_report}, ${email})
      RETURNING *`;
    await audit(me, 'user.add', `${u.name} (${u.username})`, { role, ...(ro.length ? { viewOnly: ro } : {}), ...(grants.locs.length ? { locations: grants.locs } : {}), ...(grants.shift_report ? { shiftReport: true } : {}) });
    return res.status(201).json(publicUser(u));
  }
  const [cur] = await sql`SELECT * FROM users WHERE id = ${String(b.id)} AND NOT deleted`;
  if (!cur) throw new HttpError(404, 'Staff account not found.');
  guardAdmins(cur.role);

  if (req.method === 'DELETE') {
    if (cur.id === me.id) throw new HttpError(400, "You can't delete your own account.");
    if (cur.role === 'admin' && (await activeAdmins(cur.id)) === 0) throw new HttpError(400, 'Keep at least one admin.');
    await batch([
      sql`UPDATE users SET deleted = TRUE, active = FALSE, session_ver = session_ver + 1, username = username || '#deleted-' || substr(id, 1, 8) WHERE id = ${cur.id}`,
      audit(me, 'user.delete', `${cur.name} (${cur.username})`),
    ]);
    return res.status(200).json({ ok: true });
  }

  // PUT
  const name = b.name !== undefined ? clean(b.name, 60) || cur.name : cur.name;
  const uname = b.username !== undefined ? checkUsername(b.username) : cur.username;
  if (uname !== cur.username) await taken(uname, cur.id);
  const role = b.role !== undefined ? checkRole(b.role) : cur.role;
  const perms = b.perms !== undefined || b.role !== undefined ? cleanPerms(role, b.perms ?? cur.perms) : cur.perms;
  const active = typeof b.active === 'boolean' ? b.active : cur.active;
  guardAdmins(role);
  if (b.viewOnly !== undefined && !boss) throw new HttpError(403, 'Only the super admin can set view-only access.');
  const curRo = Array.isArray(cur.ro_perms) ? cur.ro_perms : [];
  const ro = cleanRo(role, perms, b.viewOnly, role !== cur.role && ROLES[role]?.viewOnly ? perms : curRo);
  if (cur.id === me.id && (role !== 'admin' || !active)) throw new HttpError(400, "You can't remove your own admin access or switch yourself off.");
  if (cur.role === 'admin' && (role !== 'admin' || !active) && (await activeAdmins(cur.id)) === 0) throw new HttpError(400, 'Keep at least one admin.');
  if ((b.locs !== undefined || b.shiftReport !== undefined) && me.role !== 'admin') throw new HttpError(403, 'Only an admin can give access to shift reports or admin-only locations (New Road).');
  if (b.email !== undefined && me.role !== 'admin') throw new HttpError(403, 'Only an admin can change email addresses (payslips are sent there).');
  const email = b.email !== undefined ? staffEmail(b.email) : cur.email || null;
  const { locs, shift_report: shiftReport } = await adminGrants(b, { locs: Array.isArray(cur.locs) ? cur.locs : [], shift_report: !!cur.shift_report });
  let passHash = cur.pass_hash;
  if (b.password) { checkNewPassword(b.password, cur.username); passHash = hashPassword(b.password); }
  const signOut = passHash !== cur.pass_hash || role !== cur.role || !active || JSON.stringify(perms) !== JSON.stringify(cur.perms) || JSON.stringify(ro) !== JSON.stringify(curRo);
  const [u] = await sql`UPDATE users SET name = ${name}, username = ${uname}, role = ${role}, perms = ${JSON.stringify(perms)}::jsonb, ro_perms = ${JSON.stringify(ro)}::jsonb,
      active = ${active}, pass_hash = ${passHash}, locs = ${JSON.stringify(locs)}::jsonb, shift_report = ${shiftReport}, email = ${email}, session_ver = session_ver + ${signOut && cur.id !== me.id ? 1 : 0},
      must_change_pw = ${passHash !== cur.pass_hash && cur.id !== me.id ? b.temporary !== false : cur.must_change_pw},
      failed_logins = ${passHash !== cur.pass_hash ? 0 : cur.failed_logins}, locked_until = ${passHash !== cur.pass_hash ? null : cur.locked_until}
    WHERE id = ${cur.id} RETURNING *`;
  const changes = {};
  if (name !== cur.name) changes.name = [cur.name, name];
  if (uname !== cur.username) changes.username = [cur.username, uname];
  if (role !== cur.role) changes.role = [cur.role, role];
  if (active !== cur.active) changes.active = [cur.active, active];
  if (JSON.stringify(perms) !== JSON.stringify(cur.perms)) changes.perms = [cur.perms, perms];
  if (JSON.stringify(ro) !== JSON.stringify(curRo)) changes.viewOnly = [curRo, ro];
  if (passHash !== cur.pass_hash) changes.password = 'reset';
  if (JSON.stringify(locs) !== JSON.stringify(Array.isArray(cur.locs) ? cur.locs : [])) changes.locations = [cur.locs || [], locs];
  if ((email || '') !== (cur.email || '')) changes.email = [cur.email || '', email || ''];
  if (shiftReport !== !!cur.shift_report) changes.shiftReport = [!!cur.shift_report, shiftReport];
  if (Object.keys(changes).length) await audit(me, 'user.edit', `${cur.name} (${cur.username})`, changes);
  res.status(200).json(publicUser(u));
}

/** An employee's email (optional). Blank clears it. */
function staffEmail(v) {
  if (v == null || String(v).trim() === '') return null;
  const e = normEmail(v);
  if (!e) throw new HttpError(400, "That email address doesn't look right.");
  return e;
}

/** What only an admin can hand out: admin-only locations (New Road) and the portal's shift sales report. */
async function adminGrants(b, cur) {
  let locs = cur.locs, shift_report = cur.shift_report;
  if (b.locs !== undefined) {
    const allowed = new Set((await getSettings()).locations.filter((l) => l.restricted).map((l) => l.key));
    locs = [...new Set((Array.isArray(b.locs) ? b.locs : []).map(String).filter((k) => allowed.has(k)))];
  }
  if (b.shiftReport !== undefined) shift_report = !!b.shiftReport;
  return { locs, shift_report };
}
