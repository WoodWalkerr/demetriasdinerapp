// GET /api/staff/closing?date=YYYY-MM-DD   end-of-day checklist for one business day (permission: sales)
//   shifts closed · cash counted (over / short) · shift reports submitted · orders finished and paid ·
//   everyone timed out · stock counted per location · low stock · unread customer messages
import { HttpError } from '../http.js';
import { sql, batch, getSettings } from '../db.js';
import { requireStaff } from '../auth.js';
import { BTZ, TZ, businessDate } from '../time.js';
import { locationsFor } from '../cups.js';
import { lowList } from '../push.js';

const D = /^\d{4}-\d{2}-\d{2}$/;
const clock = (t) => new Date(t).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const peso = (c) => `${c < 0 ? '-' : ''}₱${(Math.abs(c) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function closing(req, res) {
  const me = await requireStaff(req, 'sales');
  const today = businessDate();
  const date = D.test(String(req.query.date || '')) ? String(req.query.date) : today;
  if (date > today) throw new HttpError(400, "That day hasn't happened yet.");
  const S = await getSettings(), locs = locationsFor(me, S.locations), keys = locs.map((l) => l.key);
  const [openShifts, dayShifts, reports, orders, timeIns, counts, unread] = await batch([
    sql`SELECT s.opened_at, u.name FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.closed_at IS NULL AND (s.opened_at AT TIME ZONE ${BTZ})::date <= ${date}::date ORDER BY s.opened_at`,
    sql`SELECT s.counted_cents, s.expected_cents, s.note, s.closed_at, u.name FROM shifts s JOIN users u ON u.id = s.user_id
        WHERE s.closed_at IS NOT NULL AND (s.opened_at AT TIME ZONE ${BTZ})::date = ${date}::date ORDER BY s.opened_at`,
    sql`SELECT r.location, r.status, r.totals, u.name FROM shift_reports r JOIN users u ON u.id = r.user_id WHERE r.work_date = ${date} ORDER BY r.opened_at`,
    sql`SELECT code, status, payment_status, payment_method, source, location FROM orders
        WHERE (created_at AT TIME ZONE ${BTZ})::date = ${date}::date AND status <> 'cancelled'
          AND (status IN ('new', 'making', 'ready', 'delivering') OR payment_status IN ('pending', 'awaiting_proof', 'submitted', 'unpaid'))`,
    sql`SELECT a.time_in, a.time_out, a.breaks, u.name FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.work_date::text = ${date} AND a.time_in IS NOT NULL`,
    sql`SELECT DISTINCT location FROM supply_log WHERE kind = 'count' AND (created_at AT TIME ZONE ${BTZ})::date = ${date}::date`,
    sql`SELECT COUNT(*)::int AS n FROM orders o WHERE (o.created_at AT TIME ZONE ${BTZ})::date = ${date}::date AND EXISTS (SELECT 1 FROM messages m WHERE m.order_id = o.id
          AND m.sender = 'customer' AND m.created_at > COALESCE(o.staff_read_at, 'epoch'::timestamptz))`,
  ]);
  const mine = (loc) => !loc || keys.includes(loc);
  const locName = (k) => (S.allLocations.find((l) => l.key === k) || {}).name || k;
  const items = [];
  const add = (key, title, ok, details = [], tab = null, warn = false) => items.push({ key, title, status: ok ? 'ok' : warn ? 'warn' : 'todo', details, tab });

  add('shifts', 'All shifts closed', !openShifts.length, openShifts.map((s) => `${s.name}'s shift is still open (since ${clock(s.opened_at)})`), 'shift');

  const off = dayShifts.filter((s) => s.counted_cents != null && s.expected_cents != null && s.counted_cents !== s.expected_cents);
  add('cash', dayShifts.length ? 'Cash counted, no over / short' : 'Cash counted', !off.length,
    off.map((s) => `${s.name}: ${s.counted_cents > s.expected_cents ? 'over' : 'short'} ${peso(Math.abs(s.counted_cents - s.expected_cents))}${s.note ? ` · “${s.note}”` : ' · no note why'}`), 'shift', true);

  const rep = reports.filter((r) => mine(r.location));
  const openRep = rep.filter((r) => r.status === 'open');
  const offRep = rep.filter((r) => r.status !== 'open' && r.totals?.overShortCents);
  add('reports', rep.length ? 'Shift reports submitted' : 'Shift reports (none today)', !openRep.length,
    [...openRep.map((r) => `${r.name} · ${locName(r.location)}: not submitted yet`), ...offRep.map((r) => `${r.name} · ${locName(r.location)}: ${r.totals.overShortCents > 0 ? 'over' : 'short'} ${peso(Math.abs(r.totals.overShortCents))}`)],
    'reports', !openRep.length && offRep.length > 0);
  if (!openRep.length && offRep.length) items.at(-1).status = 'warn';

  const ords = orders.filter((o) => mine(o.location));
  const notDone = ords.filter((o) => ['new', 'making', 'ready', 'delivering'].includes(o.status));
  const notPaid = ords.filter((o) => !notDone.includes(o) && o.payment_status !== 'paid');
  add('orders', 'Orders finished and paid', !ords.length, [
    ...notDone.map((o) => `#${o.code} is still “${o.status}”`),
    ...notPaid.map((o) => `#${o.code} done but not paid (${o.payment_status === 'submitted' ? 'GCash/Maya reference to check' : o.payment_status})`)], 'board');

  const working = timeIns.filter((a) => !a.time_out);
  add('timeout', 'Everyone timed out', !working.length, working.map((a) => `${a.name} timed in at ${clock(a.time_in)} but hasn't timed out${(a.breaks || []).some((b) => b.s && !b.e) ? ' (on break)' : ''}`), 'attendance');

  const counted = new Set([...counts.map((c) => c.location), ...rep.filter((r) => r.status !== 'open').map((r) => r.location)]);
  const notCounted = locs.filter((l) => !counted.has(l.key));
  add('count', 'Cups and supplies counted', !notCounted.length, notCounted.map((l) => `${l.name}: no count or shift report today`), 'products', true);

  if (me.can('inventory')) {
    const low = await lowList(me);
    add('low', low.length ? `${low.length} item${low.length === 1 ? '' : 's'} running low` : 'Nothing running low', !low.length, low.slice(0, 8).map((x) => `${x.name}${x.location ? ` (${x.location})` : ''}: ${x.left <= 0 ? 'none left' : `${x.left}${x.unit ? ' ' + x.unit : ''} left`}`).concat(low.length > 8 ? [`…and ${low.length - 8} more`] : []), 'products', true);
  }
  add('messages', 'Customer messages answered', !unread[0].n, unread[0].n ? [`${unread[0].n} order${unread[0].n === 1 ? ' has' : 's have'} unread messages`] : [], 'board', true);

  const todo = items.filter((i) => i.status === 'todo').length, warn = items.filter((i) => i.status === 'warn').length;
  res.status(200).json({ date, today: date === today, items, todo, warn, ready: !todo });
}
