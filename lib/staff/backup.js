// GET /api/staff/backup?from=YYYY-MM-DD&to=YYYY-MM-DD   one Excel file with everything for those dates (admins only)
//   orders + items, shifts, cash in/out, expenses, shift reports, attendance, payroll, stock and supply movements,
//   activity log, letters; plus what is true now: products and stock, supplies per location, staff accounts, subscribers.
import { HttpError } from '../http.js';
import { sql, batch, getSettings, audit } from '../db.js';
import { requireStaff } from '../auth.js';
import { BTZ, TZ, businessDate } from '../time.js';
import { rangeOf } from '../rangereports.js';
import { xlsx } from '../reportfiles.js';

const num = (c) => (c == null ? null : Math.round(c) / 100);
const when = (t) => (t ? new Date(t).toLocaleString('en-PH', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const txt = (v) => { const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > 32000 ? s.slice(0, 32000) + '…' : s; };
const sheet = (name, head, rows, widths) => ({ name, freeze: 1, widths: widths || head.map(() => 16), rows: [head, ...rows.map((r) => r.map((v) => (typeof v === 'number' || v === null ? v : txt(v))))] });

export async function backup(req, res) {
  const me = await requireStaff(req);
  if (me.role !== 'admin') throw new HttpError(403, 'Only an admin can download a backup.');
  const R = rangeOf(req.query, businessDate());
  const S = await getSettings();
  const locName = (k) => (S.allLocations.find((l) => l.key === k) || {}).name || k || '';
  const [orders, shifts, cash, expenses, reports, attendance, payroll, stockLog, supplyLog, activity, letters, products, supplies, stock, users, subs] = await batch([
    sql`SELECT o.*, u.name AS staff FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE (o.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY o.created_at`,
    sql`SELECT s.*, u.name AS staff, c.name AS closed_by_name FROM shifts s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users c ON c.id = s.closed_by
        WHERE (s.opened_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY s.opened_at`,
    sql`SELECT m.*, u.name AS staff FROM cash_moves m LEFT JOIN users u ON u.id = m.user_id WHERE (m.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY m.created_at`,
    sql`SELECT e.*, u.name AS staff FROM expenses e LEFT JOIN users u ON u.id = e.user_id WHERE NOT e.deleted AND e.spent_on BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY e.spent_on, e.created_at`,
    sql`SELECT r.*, u.name AS staff FROM shift_reports r LEFT JOIN users u ON u.id = r.user_id WHERE r.work_date BETWEEN ${R.from} AND ${R.to} ORDER BY r.work_date, r.opened_at`,
    sql`SELECT a.*, u.name AS staff FROM attendance a LEFT JOIN users u ON u.id = a.user_id WHERE a.work_date::text BETWEEN ${R.from} AND ${R.to} ORDER BY a.work_date, u.name`,
    sql`SELECT p.id, p.period, p.period_from, p.period_to, p.status, p.created_at, p.finalized_at, f.name AS finalized_by_name, p.snapshot FROM payroll_runs p LEFT JOIN users f ON f.id = p.finalized_by
        WHERE p.period_to::text >= ${R.from} AND p.period_from::text <= ${R.to} ORDER BY p.period_from`,
    sql`SELECT l.*, p.name AS product, u.name AS staff FROM stock_log l LEFT JOIN products p ON p.id = l.product_id LEFT JOIN users u ON u.id = l.user_id
        WHERE (l.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY l.created_at`,
    sql`SELECT l.*, s.name AS supply, u.name AS staff FROM supply_log l LEFT JOIN supplies s ON s.id = l.supply_id LEFT JOIN users u ON u.id = l.user_id
        WHERE (l.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY l.created_at`,
    sql`SELECT * FROM audit_log WHERE (at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY at`,
    sql`SELECT l.*, u.name AS writer FROM letters l LEFT JOIN users u ON u.id = l.user_id WHERE (l.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY l.created_at`,
    sql`SELECT id, name, cat, price, cost, stock, low_stock, available, hidden, deleted FROM products ORDER BY deleted, sort, name`,
    sql`SELECT * FROM supplies ORDER BY sort, name`,
    sql`SELECT * FROM supply_stock`,
    sql`SELECT name, username, role, active, deleted, last_login, created_at FROM users ORDER BY deleted, name`,
    sql`SELECT email, name, phone, source, created_at FROM subscribers ORDER BY created_at`,
  ]);
  const pays = (o) => (Array.isArray(o.payments) && o.payments.length ? o.payments.map((p) => `${p.method} ${num(p.cents)}`).join(' + ') : o.paid_via || o.payment_method || '');
  const sheets = [
    { name: 'About', widths: [28, 60], rows: [["Demetria's Diner backup"], [], ['Dates', R.label], ['Made', when(new Date())], ['Made by', me.name],
      [], ['Orders', orders.length], ['Shifts', shifts.length], ['Shift reports', reports.length], ['Attendance days', attendance.length], ['Payroll runs', payroll.length],
      [], ['Keep this file somewhere safe: it has sales, pay and staff details.']], bold: [0] },
    sheet('Orders', ['Date & time', 'Business day', 'Code', 'Source', 'Type', 'Location', 'Status', 'Payment status', 'Paid with', 'Subtotal', 'Discount', 'Delivery fee', 'Total', 'Customer', 'Staff', 'Promo code', 'Stamp card', 'Items'],
      orders.map((o) => [when(o.created_at), businessDate(o.created_at), o.code, o.source, o.order_type, locName(o.location), o.status, o.payment_status, pays(o), num(o.subtotal_cents), num(o.discount_cents), num(o.delivery_fee_cents), num(o.total_cents),
        o.name, o.staff || '', o.promo_code || '', o.loyalty_phone || '', (o.items || []).map((i) => `${i.qty} × ${i.name}`).join(', ')]), [17, 12, 9, 8, 10, 14, 10, 12, 18, 10, 10, 10, 10, 18, 16, 12, 14, 60]),
    sheet('Order items', ['Business day', 'Code', 'Item', 'Qty', 'Unit price', 'Line total', 'Options', 'Add-ons', 'Status'],
      orders.flatMap((o) => (o.items || []).map((i) => [businessDate(o.created_at), o.code, i.name, i.qty, num(i.unitCents), num((i.unitCents || 0) * i.qty), i.opts || '', (i.addons || []).map((a) => a.name).join(', '), o.status])), [12, 9, 28, 6, 10, 10, 26, 24, 10]),
    sheet('Shifts', ['Opened', 'Closed', 'Staff', 'Opening cash', 'Expected', 'Counted', 'Over / short', 'Closed by', 'Note'],
      shifts.map((s) => [when(s.opened_at), when(s.closed_at), s.staff || '', num(s.opening_cents), num(s.expected_cents), num(s.counted_cents),
        s.counted_cents != null && s.expected_cents != null ? num(s.counted_cents - s.expected_cents) : null, s.closed_by_name || '', s.note || '']), [17, 17, 18, 12, 12, 12, 12, 18, 40]),
    sheet('Cash in-out', ['When', 'Staff', 'In / out', 'Amount', 'Category', 'Note'], cash.map((m) => [when(m.created_at), m.staff || '', m.kind, num(m.cents), m.category || '', m.note || '']), [17, 18, 8, 12, 18, 40]),
    sheet('Expenses', ['Date', 'Category', 'Description', 'Amount', 'Reference', 'Added by'], expenses.map((e) => [String(e.spent_on).slice(0, 10), e.category, e.description, num(e.cents), e.reference || '', e.staff || '']), [12, 18, 40, 12, 16, 18]),
    sheet('Shift reports', ['Date', 'Location', 'Staff', 'Status', 'Opening cash', 'Closing cash', 'GCash', 'Maya', 'Sales', 'Over / short', 'Submitted', 'Reviewed', 'Note', 'Items', 'Supplies', 'Cash out'],
      reports.map((r) => [r.work_date, locName(r.location), r.staff || '', r.status, num(r.opening_cents), num(r.closing_cents), num(r.gcash_cents), num(r.maya_cents), num(r.totals?.salesCents), num(r.totals?.overShortCents),
        when(r.submitted_at), when(r.reviewed_at), r.note || '', r.items, r.supplies, r.cash_outs]), [12, 14, 18, 10, 12, 12, 10, 10, 12, 12, 17, 17, 30, 40, 40, 30]),
    sheet('Attendance', ['Date', 'Employee', 'Time in', 'Time out', 'Breaks (min)', 'Outside the shop', 'Corrected by admin', 'Reason'],
      attendance.map((a) => [String(a.work_date).slice(0, 10), a.staff || '', when(a.time_in), when(a.time_out), (a.breaks || []).reduce((t, b) => t + (b.min ?? (b.e && b.s ? Math.round((Date.parse(b.e) - Date.parse(b.s)) / 60000) : 0)), 0),
        [a.in_outside ? 'in' : '', a.out_outside ? 'out' : ''].filter(Boolean).join(', '), a.edited_at ? 'yes' : '', a.edit_reason || '']), [12, 20, 17, 17, 12, 14, 14, 36]),
    sheet('Payroll', ['Period', 'From', 'To', 'Status', 'Finalized', 'Finalized by', 'Details'],
      payroll.map((p) => [p.period, String(p.period_from).slice(0, 10), String(p.period_to).slice(0, 10), p.status, when(p.finalized_at), p.finalized_by_name || '', p.snapshot]), [14, 12, 12, 10, 17, 18, 80]),
    sheet('Products now', ['Product', 'Category', 'Price', 'Cost', 'Stock', 'Alert below', 'Available', 'Hidden online', 'Deleted'],
      products.map((p) => [p.name, p.cat, num(p.price), num(p.cost), p.stock, p.low_stock, p.available ? 'yes' : 'no', p.hidden ? 'yes' : '', p.deleted ? 'yes' : '']), [30, 16, 10, 10, 8, 11, 10, 12, 8]),
    sheet('Supplies now', ['Supply', 'Unit', ...S.allLocations.map((l) => l.name), 'Alert below', 'Active'],
      supplies.map((x) => [x.name, x.unit, ...S.allLocations.map((l) => { const s = stock.find((y) => y.supply_id === x.id && y.location === l.key); return s ? Number(s.qty) : null; }), x.low_at == null ? null : Number(x.low_at), x.active ? 'yes' : 'no']), [22, 8, ...S.allLocations.map(() => 14), 11, 8]),
    sheet('Stock changes', ['When', 'Product', 'Change', 'Stock after', 'Reason', 'Staff'], stockLog.map((l) => [when(l.created_at), l.product || l.product_id, l.delta, l.stock_after, l.reason, l.staff || '']), [17, 28, 8, 10, 30, 18]),
    sheet('Supply changes', ['When', 'Supply', 'Location', 'Change', 'After', 'Kind', 'Reason', 'Staff'], supplyLog.map((l) => [when(l.created_at), l.supply || l.supply_id, locName(l.location), Number(l.delta), l.qty_after == null ? null : Number(l.qty_after), l.kind, l.reason, l.staff || '']), [17, 18, 14, 8, 8, 10, 30, 18]),
    sheet('Activity log', ['When', 'Who', 'Action', 'What', 'Details'], activity.map((a) => [when(a.at), a.user_name, a.action, a.target, a.detail]), [17, 18, 20, 30, 50]),
    sheet('Letters', ['When', 'From', 'About', 'Likes', "Doesn't like", 'Ideas', 'Read'], letters.map((l) => [when(l.created_at), l.writer || '', l.about, l.likes, l.dislikes, l.ideas, when(l.read_at)]), [17, 18, 12, 40, 40, 40, 17]),
    sheet('Staff accounts', ['Name', 'Username', 'Role', 'Active', 'Removed', 'Last sign-in', 'Created'], users.map((u) => [u.name, u.username, u.role, u.active ? 'yes' : 'no', u.deleted ? 'yes' : '', when(u.last_login), when(u.created_at)]), [20, 16, 10, 8, 8, 17, 17]),
    sheet('Newsletter', ['Email', 'Name', 'Phone', 'Signed up from', 'When'], subs.map((s) => [s.email, s.name, s.phone || '', s.source, when(s.created_at)]), [28, 18, 14, 14, 17]),
  ];
  await audit(me, 'backup.download', R.label);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Demetrias_Backup_${R.from}${R.to !== R.from ? `_to_${R.to}` : ''}.xlsx"`);
  res.status(200).send(xlsx(sheets));
}
