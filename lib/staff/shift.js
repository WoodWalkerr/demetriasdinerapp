import crypto from 'node:crypto';
import { body, HttpError, clean, centsOf } from '../http.js';
import { sql, audit } from '../db.js';
import { requireStaff, requireShift, forgetStaff } from '../auth.js';
import { CASH_CATEGORIES } from '../menu.js';
import { shiftSummary } from '../shifts.js';

// /api/staff/shift
//   GET                                       your open shift (live totals) + recent shifts
//   POST {action:'open', openingCents}        start your shift with the cash in the drawer
//   POST {action:'close', countedCents, note, shiftId?}   count the drawer and close
//        (staff with "sales" permission can close someone else's forgotten shift via shiftId)
//   GET ?id=<shiftId>                         one shift's full summary (yours, or any with "sales")
//   POST {action:'reopen', shiftId, reason}   admins: undo a close (that person's most recent shift only)
export async function shift(req, res) {
  const u = await requireStaff(req);
  if (req.method === 'GET') {
    if (req.query.id) {
      const s = await shiftSummary(String(req.query.id));
      if (!s || (s.userId !== u.id && !u.can('sales'))) throw new HttpError(404, 'Shift not found.');
      return res.status(200).json(s);
    }
    const mine = u.shift_id ? await shiftSummary(u.shift_id) : null;
    const recent = u.can('sales')
      ? await sql`SELECT s.id, s.opened_at, s.closed_at, s.opening_cents, s.counted_cents, s.expected_cents, u.name AS user_name, s.user_id,
                    NOT EXISTS (SELECT 1 FROM shifts s2 WHERE s2.user_id = s.user_id AND s2.opened_at > s.opened_at) AS latest
                  FROM shifts s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.opened_at DESC LIMIT 30`
      : await sql`SELECT s.id, s.opened_at, s.closed_at, s.opening_cents, s.counted_cents, s.expected_cents, u.name AS user_name, s.user_id
                  FROM shifts s LEFT JOIN users u ON u.id = s.user_id WHERE s.user_id = ${u.id} ORDER BY s.opened_at DESC LIMIT 15`;
    return res.status(200).json({
      current: mine, cashCategories: CASH_CATEGORIES,
      recent: recent.map((s) => ({
        id: s.id, staffName: s.user_name || 'Former staff', openedAt: s.opened_at, closedAt: s.closed_at,
        openingCents: s.opening_cents, countedCents: s.counted_cents, expectedCents: s.expected_cents,
        overShortCents: s.counted_cents == null || s.expected_cents == null ? null : s.counted_cents - s.expected_cents,
        mine: s.user_id === u.id,
        canReopen: u.role === 'admin' && !!s.closed_at && !!s.latest, // admins: undo a close (only someone's most recent shift)
      })),
    });
  }

  const b = body(req);
  if (b.action === 'open') {
    if (u.shift_id) throw new HttpError(409, 'Your shift is already open.');
    const opening = centsOf(b.openingCents, { label: 'Opening cash' });
    try {
      await sql`INSERT INTO shifts (id, user_id, opening_cents) VALUES (${crypto.randomUUID()}, ${u.id}, ${opening})`;
      forgetStaff(u.id); // the order board shows the new shift right away
    } catch { throw new HttpError(409, 'Your shift is already open.'); }
    const [s] = await sql`SELECT id FROM shifts WHERE user_id = ${u.id} AND closed_at IS NULL`;
    await audit(u, 'shift.open', u.name, { openingCents: opening });
    return res.status(201).json(await shiftSummary(s.id));
  }
  if (b.action === 'close') {
    let shiftId = u.shift_id;
    if (b.shiftId && b.shiftId !== u.shift_id) {
      if (!u.can('sales')) throw new HttpError(403, "Only managers can close someone else's shift.");
      shiftId = String(b.shiftId);
    }
    if (!shiftId) throw new HttpError(409, "You don't have an open shift.");
    const counted = centsOf(b.countedCents, { label: 'Counted cash' });
    const before = await shiftSummary(shiftId);
    if (!before || before.closedAt) throw new HttpError(409, 'That shift is already closed.');
    const summary = { ...before, countedCents: counted, overShortCents: counted - before.expectedCashCents, moves: undefined };
    await sql`UPDATE shifts SET closed_at = now(), counted_cents = ${counted}, expected_cents = ${before.expectedCashCents},
        note = ${clean(b.note, 300)}, summary = ${JSON.stringify(summary)}::jsonb, closed_by = ${u.id}
      WHERE id = ${shiftId} AND closed_at IS NULL`;
    forgetStaff(); // (an admin may close someone else's shift)
    await audit(u, 'shift.close', before.staffName || '', { countedCents: counted, expectedCents: before.expectedCashCents, overShortCents: counted - before.expectedCashCents, closedFor: shiftId !== u.shift_id ? before.staffName : undefined });
    return res.status(200).json(await shiftSummary(shiftId));
  }
  if (b.action === 'reopen') {
    if (u.role !== 'admin') throw new HttpError(403, 'Only an admin can reopen a shift.');
    const [s] = await sql`SELECT s.*, us.name AS user_name FROM shifts s LEFT JOIN users us ON us.id = s.user_id WHERE s.id = ${String(b.shiftId || '')}`;
    if (!s) throw new HttpError(404, 'Shift not found.');
    if (!s.closed_at) throw new HttpError(409, 'That shift is still open.');
    const reason = clean(b.reason, 120);
    if (reason.length < 3) throw new HttpError(400, 'Write why you are reopening it (e.g. "closed by mistake", "wrong count").');
    const [newer] = await sql`SELECT 1 FROM shifts n, shifts me WHERE me.id = ${s.id} AND n.user_id = me.user_id AND n.id <> me.id AND n.opened_at > me.opened_at LIMIT 1`; // compared in the database (exact to the microsecond)
    if (newer) throw new HttpError(409, `${s.user_name || 'This person'} has started a newer shift since, so this one can't be reopened.`);
    try {
      await sql`UPDATE shifts SET closed_at = NULL, counted_cents = NULL, expected_cents = NULL, summary = NULL, closed_by = NULL, note = ''
        WHERE id = ${s.id} AND closed_at IS NOT NULL`;
    } catch (e) {
      if (e?.code === '23505') throw new HttpError(409, `${s.user_name || 'This person'} already has an open shift. Close that one first.`);
      throw e;
    }
    forgetStaff(s.user_id); // their screens pick the open shift up again
    await audit(u, 'shift.reopen', s.user_name || '', { reason, closedAt: s.closed_at, countedCents: s.counted_cents, expectedCents: s.expected_cents });
    return res.status(200).json(await shiftSummary(s.id));
  }
  throw new HttpError(400, 'Unknown action.');
}

// /api/staff/cash  (permission: cash)
//   POST {kind:'in'|'out', cents, category, note}                 record (needs your open shift)
//   POST {action:'edit', id, kind, cents, category, note}         fix an entry
//   POST {action:'delete', id, reason}                            remove an entry
//   Edit/delete only while the shift is still open: your own entries, or any entry if you're an admin.
//   Every change goes to the Activity log with the old values.
function checkMove(kind, cents, category, note) {
  if (!['in', 'out'].includes(kind)) throw new HttpError(400, 'Choose Cash in or Cash out.');
  const c = centsOf(cents, { min: 1, label: 'Amount' });
  const cat = CASH_CATEGORIES[kind].includes(category) ? category : null;
  if (!cat) throw new HttpError(400, 'Choose a category.');
  const n = clean(note, 200);
  if (kind === 'out' && n.length < 3) throw new HttpError(400, 'Add a short note for cash out (what was bought).');
  return { cents: c, category: cat, note: n };
}

export async function cash(req, res) {
  const u = await requireStaff(req, 'cash');
  const b = body(req);

  if (b.action === 'edit' || b.action === 'delete') {
    const [m] = await sql`SELECT m.*, s.closed_at, s.user_id AS shift_user FROM cash_moves m JOIN shifts s ON s.id = m.shift_id
      WHERE m.id = ${String(b.id || '')}`;
    if (!m) throw new HttpError(404, 'That entry is gone. It may have been deleted already.');
    if (m.user_id !== u.id && u.role !== 'admin') throw new HttpError(403, 'You can only change entries you recorded. Ask an admin.');
    if (m.closed_at) throw new HttpError(409, 'That shift is closed. An admin can reopen it first, then fix the entry.');
    const before = { kind: m.kind, cents: m.cents, category: m.category, note: m.note };
    if (b.action === 'delete') {
      const reason = clean(b.reason, 120);
      if (reason.length < 3) throw new HttpError(400, 'Write why you are deleting it (e.g. "typed twice").');
      await sql`DELETE FROM cash_moves WHERE id = ${m.id}`;
      await audit(u, 'cash.delete', m.category, { ...before, reason, shiftId: m.shift_id });
    } else {
      const v = checkMove(b.kind, b.cents, b.category, b.note);
      await sql`UPDATE cash_moves SET kind = ${b.kind}, cents = ${v.cents}, category = ${v.category}, note = ${v.note} WHERE id = ${m.id}`;
      await audit(u, 'cash.edit', v.category, { before, after: { kind: b.kind, ...v }, shiftId: m.shift_id });
    }
    return res.status(200).json(await shiftSummary(m.shift_id));
  }

  const shiftId = requireShift(u);
  const v = checkMove(b.kind, b.cents, b.category, b.note);
  await sql`INSERT INTO cash_moves (id, shift_id, user_id, kind, cents, category, note)
    VALUES (${crypto.randomUUID()}, ${shiftId}, ${u.id}, ${b.kind}, ${v.cents}, ${v.category}, ${v.note})`;
  await audit(u, b.kind === 'in' ? 'cash.in' : 'cash.out', v.category, { cents: v.cents, note: v.note });
  res.status(201).json(await shiftSummary(shiftId));
}
