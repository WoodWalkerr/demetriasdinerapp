// Private letters from employees to the owner: what they like and dislike about the owner, the shop and coworkers.
// - Any signed-in employee writes letters and sees only their own.
// - Only admins read them, with the writer's name. Managers and coworkers never see them (whatever their permissions).
// - Nothing about letters goes into the Activity log (it would show who wrote one to people who can read the log).
//
// GET                      → my letters
// GET ?all=1               → admin: every letter with the writer's name (+ unread count)
// POST {about[], likes, dislikes, ideas} → send a letter
// PUT  {id, read}          → admin: mark read / unread
// DELETE {id}              → the writer (until it's been read) or an admin
import crypto from 'node:crypto';
import { body, HttpError } from '../http.js';
import { sql } from '../db.js';
import { requireStaff } from '../auth.js';
import { notifyStaff } from '../push.js';

export const LETTER_ABOUT = { owner: 'The owner', shop: 'The shop', coworkers: 'Coworkers', other: 'Something else' };
const MAX_TEXT = 3000, PER_DAY = 5;
const text = (v) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);

const shape = (r, withWriter) => ({
  id: r.id, about: r.about, likes: r.likes, dislikes: r.dislikes, ideas: r.ideas, createdAt: r.created_at, read: !!r.read_at, readAt: r.read_at,
  ...(withWriter ? { writer: r.writer || '(deleted account)', writerRole: r.writer_role || '' } : {}),
});

export async function letters(req, res) {
  const me = await requireStaff(req);
  const isAdmin = me.role === 'admin';

  if (req.method === 'GET') {
    if (req.query.all) {
      if (!isAdmin) throw new HttpError(403, 'Only the owner (admin) can read the letters.');
      const rows = await sql`SELECT l.*, u.name AS writer, u.role AS writer_role FROM letters l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 500`;
      return res.status(200).json({ letters: rows.map((r) => shape(r, true)), unread: rows.filter((r) => !r.read_at).length, about: LETTER_ABOUT });
    }
    const rows = await sql`SELECT * FROM letters WHERE user_id = ${me.id} ORDER BY created_at DESC LIMIT 100`;
    return res.status(200).json({ letters: rows.map((r) => shape(r, false)), about: LETTER_ABOUT });
  }

  const b = body(req);
  if (req.method === 'POST') {
    const about = [...new Set((Array.isArray(b.about) ? b.about : []).map(String))].filter((k) => LETTER_ABOUT[k]);
    const likes = text(b.likes), dislikes = text(b.dislikes), ideas = text(b.ideas);
    if (!likes && !dislikes && !ideas) throw new HttpError(400, 'Write something first: what you like, what you don\'t, or an idea.');
    if (!about.length) throw new HttpError(400, 'Pick who or what the letter is about.');
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM letters WHERE user_id = ${me.id} AND created_at > now() - interval '1 day'`;
    if (n >= PER_DAY) throw new HttpError(429, `You've sent ${PER_DAY} letters today. Try again tomorrow.`);
    const [r] = await sql`INSERT INTO letters (id, user_id, about, likes, dislikes, ideas) VALUES (${crypto.randomUUID()}, ${me.id}, ${JSON.stringify(about)}::jsonb, ${likes}, ${dislikes}, ${ideas}) RETURNING *`;
    await notifyStaff('letters', { title: '💌 New letter', body: 'An employee wrote you a letter. Open the Letters tab to read it.', url: '/staff#letters' });
    return res.status(201).json(shape(r, false));
  }

  const id = String(b.id || '');
  const [cur] = await sql`SELECT * FROM letters WHERE id = ${id}`;
  // someone else's letter looks the same as no letter (no hint that it exists)
  if (!cur || (!isAdmin && cur.user_id !== me.id)) throw new HttpError(404, 'Letter not found.');

  if (req.method === 'PUT') {
    if (!isAdmin) throw new HttpError(403, 'Only the owner (admin) can mark letters as read.');
    const [r] = await sql`UPDATE letters SET read_at = CASE WHEN ${!!b.read}::boolean THEN COALESCE(read_at, now()) ELSE NULL END, read_by = CASE WHEN ${!!b.read}::boolean THEN ${me.id} ELSE NULL END WHERE id = ${id} RETURNING *`;
    return res.status(200).json(shape(r, false));
  }
  if (req.method === 'DELETE') {
    if (!isAdmin && cur.read_at) throw new HttpError(409, 'The owner has already read this letter, so it can\'t be taken back.');
    await sql`DELETE FROM letters WHERE id = ${id}`;
    return res.status(200).json({ ok: true });
  }
  throw new HttpError(405, 'Method not allowed.');
}
