// Admin alerts to staff screens: a message that can be spoken out loud and/or flashed full-screen green for 2 seconds.
// GET  ?since=ID      → alerts for me newer than ID (screens check every few seconds); no since → just the latest ID (no replays)
// GET  ?history=1     → admin: the last alerts sent
// POST {text, speak, flash, to: 'all' | [userId…]}   admin only
import { body, HttpError, clean } from '../http.js';
import { sql, audit } from '../db.js';
import { requireStaff } from '../auth.js';

const shape = (a) => ({ id: Number(a.id), text: a.text, speak: a.speak, flash: a.flash, from: a.from_name || 'Admin', at: a.created_at });

export async function alerts(req, res) {
  if (req.method === 'GET' && !req.query.history) {
    const me = await requireStaff(req, undefined, 'cached'); // light: this runs every few seconds on every screen
    const [{ latest }] = await sql`SELECT COALESCE(MAX(id), 0)::bigint AS latest FROM alerts`;
    if (req.query.since == null || req.query.since === '') return res.status(200).json({ latest: Number(latest), alerts: [] });
    const since = Number(req.query.since) || 0;
    const rows = await sql`SELECT a.*, u.name AS from_name FROM alerts a LEFT JOIN users u ON u.id = a.from_user
      WHERE a.id > ${since} AND a.created_at > now() - interval '10 minutes' AND a.from_user <> ${me.id}
        AND (a.target IS NULL OR a.target ? ${me.id}) ORDER BY a.id LIMIT 10`;
    return res.status(200).json({ latest: Number(latest), alerts: rows.map(shape) });
  }
  const me = await requireStaff(req);
  if (me.role !== 'admin') throw new HttpError(403, 'Only an admin can send alerts to the screens.');
  if (req.method === 'GET') {
    const rows = await sql`SELECT a.*, u.name AS from_name FROM alerts a LEFT JOIN users u ON u.id = a.from_user ORDER BY a.id DESC LIMIT 15`;
    const people = await sql`SELECT id, name FROM users WHERE active AND NOT deleted ORDER BY name`;
    const names = Object.fromEntries(people.map((p) => [p.id, p.name]));
    return res.status(200).json({ history: rows.map((a) => ({ ...shape(a), to: a.target ? a.target.map((id) => names[id] || 'Former staff') : 'Everyone' })),
      people: people.filter((p) => p.id !== me.id) });
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
  const b = body(req);
  const text = clean(b.text, 200);
  if (!text) throw new HttpError(400, 'Type the message.');
  let target = null;
  if (b.to !== 'all') {
    const ids = [...new Set((Array.isArray(b.to) ? b.to : []).map(String))];
    if (!ids.length) throw new HttpError(400, 'Choose who gets it (or Everyone).');
    const ok = await sql`SELECT id FROM users WHERE id = ANY(${ids}) AND active AND NOT deleted`;
    if (ok.length !== ids.length) throw new HttpError(400, 'Someone you picked no longer has an active account.');
    target = ids;
  }
  const [a] = await sql`INSERT INTO alerts (from_user, text, speak, flash, target) VALUES (${me.id}, ${text}, ${!!b.speak}, ${!!b.flash}, ${target ? JSON.stringify(target) : null}::jsonb) RETURNING *`;
  await audit(me, 'alert.send', text.slice(0, 80), { speak: !!b.speak, flash: !!b.flash, to: target ? target.length : 'all' });
  res.status(201).json(shape({ ...a, from_name: me.name }));
}
