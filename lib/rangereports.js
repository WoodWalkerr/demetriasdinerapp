// Reports for any date range (one day, a week, a month, or any dates up to a year).
// Dates are business days: 4 AM → 4 AM café time (a sale at 2 AM belongs to the day before).
//
//   summary    sales breakdown: totals, by day / product / category / payment / type / hour / weekday / staff
//   cash       daily cash summary: opening cash, sales by payment, cash in / out, expected vs counted, over / short
//   shifts     every shift in the range
//   inventory  per product: sold in the range, stock left now, stock added / adjusted
import { HttpError } from './http.js';
import { sql, batch, paymentsOf } from './db.js';
import { BTZ, TZ, businessDate, addDays, DAY_NAMES } from './time.js';
import { salesTotals } from './shifts.js';

const D = /^\d{4}-\d{2}-\d{2}$/;
export const METHODS = { cash: 'Cash', gcash: 'GCash', paymaya: 'Maya', qrph: 'GCash/Maya QR', card: 'Card' };
const isSale = (o) => o.status !== 'cancelled' && o.payment_status === 'paid';
const bday = (t) => businessDate(t);
const clock = (t) => new Intl.DateTimeFormat('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(t));
const hourOf = (t) => +new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date(t));

/** Check a date range: ?from&to (or ?date, or ?month=YYYY-MM). Up to 366 days. */
export function rangeOf(q, today = businessDate()) {
  let from = String(q.from || q.date || ''), to = String(q.to || q.date || '');
  if (/^\d{4}-\d{2}$/.test(String(q.month || ''))) { from = `${q.month}-01`; to = addDays(`${addDays(`${q.month}-28`, 4).slice(0, 7)}-01`, -1); }
  if (!from && !to) from = to = today;
  if (!D.test(from) || !D.test(to)) throw new HttpError(400, 'Choose the dates (YYYY-MM-DD).');
  if (from > to) [from, to] = [to, from];
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  if (days > 366) throw new HttpError(400, 'Choose up to one year at a time.');
  const label = from === to ? niceDate(from) : `${niceDate(from)} – ${niceDate(to)}`;
  return { from, to, days, label, dates: Array.from({ length: days }, (_, i) => addDays(from, i)) };
}
export const niceDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

// Only the columns the reports use (less data from the database).
const ordersIn = (R) => sql`SELECT o.id, o.code, o.location, o.created_at, o.status, o.payment_status, o.payment_method, o.payments, o.total_cents, o.subtotal_cents,
    o.discount_cents, o.discount_type, o.delivery_fee_cents, o.items, o.source, o.order_type, o.shift_id, o.name, u.name AS user_name
  FROM orders o LEFT JOIN users u ON u.id = o.user_id
  WHERE (o.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY o.created_at`;
const movesIn = (R) => sql`SELECT m.kind, m.cents, m.category, m.note, m.created_at, m.shift_id, u.name AS user_name FROM cash_moves m LEFT JOIN users u ON u.id = m.user_id
  WHERE (m.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY m.created_at`;
const shiftsIn = (R) => sql`SELECT s.id, s.user_id, s.opened_at, s.closed_at, s.opening_cents, s.counted_cents, s.expected_cents, s.note, s.summary, u.name AS user_name, c.name AS closed_by_name
  FROM shifts s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users c ON c.id = s.closed_by
  WHERE (s.opened_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY s.opened_at`;

// ------------------------------------------------------------------ sales breakdown
export async function summaryReport(R, categories = {}) {
  const [orders, moves] = await batch([ordersIn(R), movesIn(R)]);
  const sales = orders.filter(isSale);
  const T = salesTotals(orders);
  const cashIn = moves.filter((m) => m.kind === 'in').reduce((a, m) => a + m.cents, 0), cashOut = moves.filter((m) => m.kind === 'out').reduce((a, m) => a + m.cents, 0);
  const day = Object.fromEntries(R.dates.map((d) => [d, { date: d, orders: 0, items: 0, grossCents: 0, discountCents: 0, netCents: 0, byMethod: {} }]));
  const prod = new Map(), cat = new Map(), method = new Map(), type = new Map(), staff = new Map();
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: 0, netCents: 0 }));
  const wk = DAY_NAMES.map((n) => ({ day: n, orders: 0, netCents: 0, days: 0 }));
  for (const d of R.dates) wk[new Date(d + 'T00:00:00Z').getUTCDay()].days++;
  const add = (m, k, f) => { const x = m.get(k) || f(); m.set(k, x); return x; };
  for (const o of sales) {
    const dd = day[bday(o.created_at)]; if (!dd) continue;
    const sub = o.subtotal_cents ?? o.total_cents;
    dd.orders++; dd.grossCents += sub + (o.delivery_fee_cents || 0); dd.discountCents += o.discount_cents || 0; dd.netCents += o.total_cents;
    for (const p of paymentsOf(o)) { dd.byMethod[p.method] = (dd.byMethod[p.method] || 0) + p.cents; const m = add(method, p.method, () => ({ method: p.method, label: METHODS[p.method] || p.method, orders: 0, cents: 0 })); m.orders++; m.cents += p.cents; }
    const tk = o.source === 'pos' ? `POS · ${o.order_type === 'takeout' ? 'Takeout' : 'Dine-in'}` : `Online · ${o.order_type === 'delivery' ? 'Delivery' : 'Pickup'}`;
    const t = add(type, tk, () => ({ type: tk, orders: 0, netCents: 0 })); t.orders++; t.netCents += o.total_cents;
    const h = hours[hourOf(o.created_at)]; h.orders++; h.netCents += o.total_cents;
    const w = wk[new Date(bday(o.created_at) + 'T00:00:00Z').getUTCDay()]; w.orders++; w.netCents += o.total_cents;
    const sk = o.source === 'pos' ? (o.user_name || 'Former staff') : 'Online (website)';
    const s = add(staff, sk, () => ({ name: sk, orders: 0, netCents: 0 })); s.orders++; s.netCents += o.total_cents;
    for (const i of o.items) {
      dd.items += i.qty;
      const line = i.unitCents * i.qty;
      const p = add(prod, i.id || i.name, () => ({ id: i.id, name: i.name, cat: i.cat, catLabel: categories[i.cat] || i.cat || '', qty: 0, salesCents: 0 })); p.qty += i.qty; p.salesCents += line;
      const c = add(cat, i.cat || '-', () => ({ cat: i.cat, label: categories[i.cat] || i.cat || 'Other', qty: 0, salesCents: 0 })); c.qty += i.qty; c.salesCents += line;
    }
  }
  const itemSales = [...cat.values()].reduce((a, c) => a + c.salesCents, 0) || 1;
  const byDay = Object.values(day);
  const best = byDay.reduce((b, d) => (d.netCents > (b?.netCents || 0) ? d : b), null);
  return {
    range: R,
    totals: { ...T, avgCents: T.orders ? Math.round(T.netCents / T.orders) : 0, cashInCents: cashIn, cashOutCents: cashOut, daysWithSales: byDay.filter((d) => d.orders).length,
      avgPerDayCents: Math.round(T.netCents / R.days), bestDay: best?.orders ? { date: best.date, netCents: best.netCents } : null },
    byDay,
    byProduct: [...prod.values()].sort((a, b) => b.qty - a.qty || b.salesCents - a.salesCents),
    byCategory: [...cat.values()].map((c) => ({ ...c, sharePct: Math.round((c.salesCents / itemSales) * 1000) / 10 })).sort((a, b) => b.salesCents - a.salesCents),
    byMethod: [...method.values()].sort((a, b) => b.cents - a.cents),
    byType: [...type.values()].sort((a, b) => b.netCents - a.netCents),
    byHour: hours.filter((h) => h.orders),
    byWeekday: wk.map((w) => ({ ...w, avgCents: w.days ? Math.round(w.netCents / w.days) : 0 })),
    byStaff: [...staff.values()].sort((a, b) => b.netCents - a.netCents),
  };
}

// ------------------------------------------------------------------ daily cash summary
export async function cashReport(R) {
  const [orders, moves, shifts] = await batch([ordersIn(R), movesIn(R), shiftsIn(R)]);
  const blank = (d) => ({ date: d, shifts: 0, openingCents: 0, orders: 0, netCents: 0, byMethod: { cash: 0, gcash: 0, paymaya: 0, qrph: 0 }, cashInCents: 0, cashOutCents: 0,
    expectedCents: 0, countedCents: 0, overShortCents: 0, closedShifts: 0, openShifts: 0, voidsCents: 0, outByCat: {} });
  const days = Object.fromEntries(R.dates.map((d) => [d, blank(d)]));
  for (const o of orders) {
    const d = days[bday(o.created_at)]; if (!d) continue;
    if (o.status === 'cancelled' && ['voided', 'refunded'].includes(o.payment_status)) d.voidsCents += o.total_cents;
    if (!isSale(o)) continue;
    d.orders++; d.netCents += o.total_cents;
    for (const p of paymentsOf(o)) d.byMethod[p.method] = (d.byMethod[p.method] || 0) + p.cents;
  }
  for (const m of moves) {
    const d = days[bday(m.created_at)]; if (!d) continue;
    if (m.kind === 'in') d.cashInCents += m.cents; else { d.cashOutCents += m.cents; d.outByCat[m.category || 'Other'] = (d.outByCat[m.category || 'Other'] || 0) + m.cents; }
  }
  const shiftRows = shifts.map(shiftRow);
  for (const s of shiftRows) {
    const d = days[s.date]; if (!d) continue;
    d.shifts++; d.openingCents += s.openingCents;
    if (s.closedAt) { d.closedShifts++; d.expectedCents += s.expectedCents || 0; d.countedCents += s.countedCents || 0; d.overShortCents += s.overShortCents || 0; } else d.openShifts++;
  }
  const list = Object.values(days);
  const sum = (k) => list.reduce((a, d) => a + d[k], 0);
  const outByCat = {};
  for (const d of list) for (const [k, v] of Object.entries(d.outByCat)) outByCat[k] = (outByCat[k] || 0) + v;
  return {
    range: R, days: list,
    totals: { shifts: sum('shifts'), openingCents: sum('openingCents'), orders: sum('orders'), netCents: sum('netCents'), cashInCents: sum('cashInCents'), cashOutCents: sum('cashOutCents'),
      expectedCents: sum('expectedCents'), countedCents: sum('countedCents'), overShortCents: sum('overShortCents'), voidsCents: sum('voidsCents'), openShifts: sum('openShifts'),
      byMethod: Object.fromEntries(['cash', 'gcash', 'paymaya', 'qrph'].map((k) => [k, list.reduce((a, d) => a + (d.byMethod[k] || 0), 0)])) },
    cashOutByCategory: Object.entries(outByCat).map(([category, cents]) => ({ category, cents })).sort((a, b) => b.cents - a.cents),
    moves: moves.map((m) => ({ date: bday(m.created_at), time: clock(m.created_at), kind: m.kind, cents: m.cents, category: m.category, note: m.note, staffName: m.user_name || '' })),
    shifts: shiftRows,
  };
}

/** One shift as a report row (closed shifts use their saved summary; open ones show live numbers elsewhere). */
function shiftRow(s) {
  const sm = s.summary || {}, st = sm.sales || {};
  const expected = s.expected_cents ?? sm.expectedCashCents ?? null;
  return {
    id: s.id, staffName: s.user_name || 'Former staff', date: bday(s.opened_at), openedAt: s.opened_at, closedAt: s.closed_at, opened: clock(s.opened_at), closed: s.closed_at ? clock(s.closed_at) : '',
    closedBy: s.closed_by_name || '', openingCents: s.opening_cents, orders: st.orders ?? null, netCents: st.netCents ?? null, discountCents: st.discountCents ?? null,
    byMethod: st.byMethod || {}, cashInCents: sm.cashInCents ?? null, cashOutCents: sm.cashOutCents ?? null, expectedCents: expected, countedCents: s.counted_cents,
    overShortCents: s.counted_cents == null || expected == null ? null : s.counted_cents - expected, voidsCents: st.voids?.cents ?? null, note: s.note || '',
  };
}
export async function shiftsReport(R) {
  const [shifts] = await batch([shiftsIn(R)]);
  const rows = shifts.map(shiftRow);
  const closed = rows.filter((r) => r.closedAt);
  return { range: R, shifts: rows, totals: { shifts: rows.length, open: rows.length - closed.length, netCents: closed.reduce((a, r) => a + (r.netCents || 0), 0),
    overShortCents: closed.reduce((a, r) => a + (r.overShortCents || 0), 0), short: closed.filter((r) => r.overShortCents < 0).length, over: closed.filter((r) => r.overShortCents > 0).length } };
}

// ------------------------------------------------------------------ inventory
export async function inventoryReport(R, categories = {}) {
  const [orders, products, log] = await batch([
    sql`SELECT items FROM orders WHERE status <> 'cancelled' AND payment_status = 'paid' AND (created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date`,
    sql`SELECT id, name, cat, stock, low_stock, available, price, sort FROM products WHERE NOT deleted ORDER BY sort, name`,
    sql`SELECT product_id, delta, reason FROM stock_log WHERE (created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date`,
  ]);
  const sold = new Map();
  for (const o of orders) for (const i of o.items) { const s = sold.get(i.id) || { qty: 0, salesCents: 0 }; s.qty += i.qty; s.salesCents += i.unitCents * i.qty; sold.set(i.id, s); }
  const moves = new Map();
  for (const l of log) {
    if (/^(Sale|Order|Failed|Cancelled|Payment not received|Expired|Re-opened) #/i.test(l.reason || '')) continue; // sales and their returns come from the orders
    const m = moves.get(l.product_id) || { addedQty: 0, adjustedQty: 0 };
    if (l.delta > 0) m.addedQty += l.delta; else m.adjustedQty += l.delta;
    moves.set(l.product_id, m);
  }
  const items = products.map((p) => ({
    id: p.id, name: p.name, cat: p.cat, catLabel: categories[p.cat] || p.cat, soldQty: sold.get(p.id)?.qty || 0, salesCents: sold.get(p.id)?.salesCents || 0,
    stockLeft: p.stock, tracked: p.stock != null, lowStock: p.low_stock, soldOut: p.available === false, low: p.stock != null && p.stock <= (p.low_stock ?? 0),
    addedQty: moves.get(p.id)?.addedQty || 0, adjustedQty: moves.get(p.id)?.adjustedQty || 0,
  }));
  return { range: R, items, totals: { soldQty: items.reduce((a, i) => a + i.soldQty, 0), salesCents: items.reduce((a, i) => a + i.salesCents, 0), products: items.filter((i) => i.soldQty).length,
    low: items.filter((i) => i.low).length, out: items.filter((i) => i.soldOut || (i.tracked && i.stockLeft <= 0)).length } };
}

// ------------------------------------------------------------------ expenses & inventory
// Every peso spent, from three places: expenses you record (Finance), cash taken from a shift drawer (Shift → Cash out),
// and cash out written on shift sales reports (pop-up etc.). "Personal" is tracked but kept apart from business costs.
// Plus stock movement: products (sold, received, counted) and supplies (cups, lids, milk… per location).
export async function expensesReport(R, { expenseCats, cashOutMap, locations = [] }) {
  const locName = Object.fromEntries(locations.map((l) => [l.key, l.name]));
  const [recorded, drawer, reports, prodLog, supLog, products, supplies] = await batch([
    sql`SELECT e.category, e.description, e.reference, e.cents, to_char(e.spent_on, 'YYYY-MM-DD') AS d, u.name AS user_name FROM expenses e LEFT JOIN users u ON u.id = e.user_id
        WHERE NOT e.deleted AND e.spent_on BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY e.spent_on, e.created_at`,
    sql`SELECT m.category, m.note, m.cents, m.created_at, u.name AS user_name FROM cash_moves m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.kind = 'out' AND (m.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY m.created_at`,
    sql`SELECT r.work_date, r.location, r.cash_outs, u.name AS user_name FROM shift_reports r LEFT JOIN users u ON u.id = r.user_id
        WHERE r.status <> 'open' AND r.work_date BETWEEN ${R.from} AND ${R.to} AND jsonb_array_length(r.cash_outs) > 0 ORDER BY r.work_date`,
    sql`SELECT l.delta, l.stock_after, l.reason, l.created_at, p.name, u.name AS user_name FROM stock_log l LEFT JOIN products p ON p.id = l.product_id LEFT JOIN users u ON u.id = l.user_id
        WHERE (l.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY l.created_at`,
    sql`SELECT l.delta, l.qty_after, l.kind, l.reason, l.location, l.created_at, s.name, s.unit, u.name AS user_name FROM supply_log l LEFT JOIN supplies s ON s.id = l.supply_id LEFT JOIN users u ON u.id = l.user_id
        WHERE (l.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date ORDER BY l.created_at`,
    sql`SELECT name, stock, low_stock FROM products WHERE NOT deleted AND stock IS NOT NULL ORDER BY sort, name`,
    sql`SELECT s.name, s.unit, s.low_at, st.location, st.qty FROM supplies s LEFT JOIN supply_stock st ON st.supply_id = s.id WHERE s.active ORDER BY s.sort, s.name`,
  ]);
  const label = (k) => expenseCats[k]?.label || k, groupOf = (k) => expenseCats[k]?.group || 'operating';
  const entries = [
    ...recorded.map((e) => ({ date: e.d, source: 'Recorded expense', category: e.category, description: e.description + (e.reference ? ` (ref ${e.reference})` : ''), cents: e.cents, staff: e.user_name || '', location: '' })),
    ...drawer.map((m) => ({ date: bday(m.created_at), source: 'Cash out (shift drawer)', category: cashOutMap[m.category] || 'misc', cashOut: m.category, description: m.note, cents: m.cents, staff: m.user_name || '', location: '' })),
    ...reports.flatMap((r) => r.cash_outs.map((c) => ({ date: r.work_date, source: 'Cash out (shift report)', category: cashOutMap[c.category] || 'misc', cashOut: c.category, description: c.note, cents: c.cents, staff: r.user_name || '', location: locName[r.location] || r.location }))),
  ].map((e) => ({ ...e, label: label(e.category), group: groupOf(e.category), type: groupOf(e.category) === 'personal' ? 'Personal' : 'Business' }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const sum = (f) => entries.filter(f).reduce((a, e) => a + e.cents, 0);
  const byCat = new Map();
  for (const e of entries) { const c = byCat.get(e.category) || { category: e.category, label: e.label, group: e.group, recordedCents: 0, cashOutCents: 0, totalCents: 0, n: 0 };
    if (e.source === 'Recorded expense') c.recordedCents += e.cents; else c.cashOutCents += e.cents; c.totalCents += e.cents; c.n++; byCat.set(e.category, c); }
  const byDay = Object.fromEntries(R.dates.map((d) => [d, { date: d, businessCents: 0, personalCents: 0, cashOutCents: 0 }]));
  for (const e of entries) { const d = byDay[e.date]; if (!d) continue; if (e.type === 'Personal') d.personalCents += e.cents; else d.businessCents += e.cents; if (e.source !== 'Recorded expense') d.cashOutCents += e.cents; }
  const supNow = new Map();
  for (const s of supplies) { const x = supNow.get(s.name) || { name: s.name, unit: s.unit, lowAt: s.low_at == null ? null : Number(s.low_at), stock: {} }; if (s.location) x.stock[locName[s.location] || s.location] = Number(s.qty); supNow.set(s.name, x); }
  return {
    range: R, locations: locations.filter((l) => !l.removed).map((l) => l.name),
    totals: {
      allCents: sum(() => true), businessCents: sum((e) => e.type === 'Business'), personalCents: sum((e) => e.type === 'Personal'),
      cashOutCents: sum((e) => e.source !== 'Recorded expense'), recordedCents: sum((e) => e.source === 'Recorded expense'),
      operatingCents: sum((e) => e.group === 'operating'), purchasesCents: sum((e) => e.group === 'purchase'), entries: entries.length,
    },
    byCategory: [...byCat.values()].sort((a, b) => b.totalCents - a.totalCents),
    byDay: Object.values(byDay), entries,
    productMoves: prodLog.map((l) => ({ date: bday(l.created_at), time: clock(l.created_at), item: l.name || '(deleted)', delta: l.delta, after: l.stock_after, reason: l.reason, staff: l.user_name || '' })),
    supplyMoves: supLog.map((l) => ({ date: bday(l.created_at), time: clock(l.created_at), item: `${l.name || '?'} (${l.unit || ''})`, location: locName[l.location] || l.location, delta: Number(l.delta), after: l.qty_after == null ? null : Number(l.qty_after), kind: l.kind, reason: l.reason, staff: l.user_name || '' })),
    productStock: products.map((p) => ({ name: p.name, stock: p.stock, low: p.stock <= p.low_stock })),
    supplyStock: [...supNow.values()],
  };
}

// ------------------------------------------------------------------ cups (glassware, 16 / 18 / 22 oz) per day and location
// Sold / served = cups on orders (minus any put back when an order was cancelled) · shift reports = what staff counted as used
// Received, moved in / out (stocking another location), counts. Glassware is reusable: "served" only, never taken from stock.
export const CUP_IDS = ['glass', 'cup-16', 'cup-18', 'cup-22'];

// ------------------------------------------------------------------ cups: a day-by-day ledger per location
// Start of day → + received + moved in − moved out − sold (orders) − used (shift reports) − removed ± count fixes → End of day.
// Each day's end is the next day's start. Glassware is reusable: "served" is counted but never changes the stock.
const CUP_ROW = () => ({ start: 0, received: 0, movedIn: 0, movedOut: 0, sold: 0, served: 0, shiftUsed: 0, removed: 0, countFix: 0, end: 0 });
const r2 = (n) => Math.round(n * 100) / 100;
async function cupLedger(R, locations, label) {
  const keys = locations.map((l) => l.key), today = businessDate(), dates = R.dates.filter((d) => d <= today);
  const [opening, logs, reports] = await batch([
    sql`SELECT DISTINCT ON (supply_id, location) supply_id, location, qty_after FROM supply_log
        WHERE supply_id = ANY(${CUP_IDS}) AND location = ANY(${keys}) AND qty_after IS NOT NULL AND (created_at AT TIME ZONE ${BTZ})::date < ${R.from}::date
        ORDER BY supply_id, location, created_at DESC, id DESC`,
    sql`SELECT supply_id, location, delta, kind, order_id, report_id, (created_at AT TIME ZONE ${BTZ})::date::text AS day FROM supply_log
        WHERE supply_id = ANY(${CUP_IDS}) AND location = ANY(${keys}) AND (created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date
        ORDER BY created_at, id`,
    sql`SELECT r.work_date, r.location, r.status, r.supplies, r.opened_at, u.name AS staff FROM shift_reports r LEFT JOIN users u ON u.id = r.user_id
        WHERE r.work_date BETWEEN ${R.from} AND ${R.to} AND r.location = ANY(${keys}) ORDER BY r.opened_at`,
  ]);
  const open0 = new Map(opening.map((o) => [`${o.location}|${o.supply_id}`, Number(o.qty_after)]));
  const byDay = new Map(); for (const l of logs) { const k = `${l.day}|${l.location}|${l.supply_id}`; (byDay.get(k) || byDay.set(k, []).get(k)).push(l); }
  const out = [];
  for (const loc of locations) {
    // a removed location only shows when something happened there in these dates
    if (loc.removed && !logs.some((l) => l.location === loc.key) && !reports.some((r) => r.location === loc.key)) continue;
    const days = dates.map((d) => ({ date: d, cups: [], reports: reports.filter((r) => r.location === loc.key && r.work_date === d).map((r) => ({
      staff: r.staff || 'Former staff', status: r.status,
      counts: Object.fromEntries((r.supplies || []).filter((s) => CUP_IDS.includes(s.id)).map((s) => [s.id, { start: s.start ?? null, added: s.added || 0, end: s.end ?? null, ...(s.auto ? { auto: true, used: s.used || 0 } : {}) }])) })) }));
    const summary = [];
    for (const cup of CUP_IDS) {
      const reusable = cup === 'glass'; let bal = open0.get(`${loc.key}|${cup}`) ?? 0;
      const sum = { cupId: cup, cup: label[cup] || cup, reusable, ...CUP_ROW(), start: bal };
      days.forEach((day) => {
        const row = { cupId: cup, cup: label[cup] || cup, reusable, ...CUP_ROW(), start: bal };
        for (const l of byDay.get(`${day.date}|${loc.key}|${cup}`) || []) {
          const q = Number(l.delta); let moves = true;
          if (['used', 'served', 'returned'].includes(l.kind) && !l.report_id) { if (reusable) { row.served -= q; moves = false; } else row.sold -= q; } // orders (a cancelled order's cups come back)
          else if (l.kind === 'used') row.shiftUsed -= q;
          else if (l.kind === 'added') row.received += q;
          else if (l.kind === 'transfer-in') row.movedIn += q;
          else if (l.kind === 'transfer-out') row.movedOut -= q;
          else if (l.kind === 'removed') row.removed -= q;
          else row.countFix += q;                       // "= Count" and shift-report start counts: the difference from what we expected
          if (moves) bal += q;
        }
        row.end = bal;
        for (const k of Object.keys(CUP_ROW())) if (k !== 'start' && k !== 'end') sum[k] += row[k];
        for (const k of Object.keys(row)) if (typeof row[k] === 'number') row[k] = r2(row[k]);
        day.cups.push(row);
      });
      sum.end = bal;
      for (const k of Object.keys(sum)) if (typeof sum[k] === 'number') sum[k] = r2(sum[k]);
      summary.push(sum);
    }
    out.push({ key: loc.key, name: loc.name, removed: !!loc.removed, summary, days: days.slice().reverse() });
  }
  return { asOf: today, endIsNow: R.to >= today, locations: out };
}

export async function cupsReport(R, locations) {
  const keys = locations.map((l) => l.key), name = Object.fromEntries(locations.map((l) => [l.key, l.name]));
  const [logs, stock, sup] = await batch([
    sql`SELECT supply_id, location, delta, kind, created_at FROM supply_log WHERE supply_id = ANY(${CUP_IDS}) AND location = ANY(${keys})
        AND (created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date`,
    sql`SELECT supply_id, location, qty FROM supply_stock WHERE supply_id = ANY(${CUP_IDS}) AND location = ANY(${keys})`,
    sql`SELECT id, name, low_at FROM supplies WHERE id = ANY(${CUP_IDS})`,
  ]);
  const label = Object.fromEntries(sup.map((s) => [s.id, s.name])), lowAt = Object.fromEntries(sup.map((s) => [s.id, s.low_at == null ? null : Number(s.low_at)]));
  const ledger = await cupLedger(R, locations, label);
  const rows = new Map(), blank = (date, loc, cup) => ({ date, location: name[loc], cup: label[cup] || cup, cupId: cup, sold: 0, shift: 0, received: 0, movedIn: 0, movedOut: 0, counted: 0 });
  for (const l of logs) {
    const d = bday(l.created_at), k = `${d}|${l.location}|${l.supply_id}`, r = rows.get(k) || blank(d, l.location, l.supply_id), q = Number(l.delta);
    if (['used', 'served', 'returned'].includes(l.kind)) r.sold -= q;                  // orders (a cancelled order's cups come back)
    else if (l.kind === 'transfer-in') r.movedIn += q;
    else if (l.kind === 'transfer-out') r.movedOut -= q;
    else if (l.kind === 'added') r.received += q;
    else r.counted += q;                                                               // counts, removals, shift-report start counts, undo
    rows.set(k, r);
  }
  // shift reports log their usage as kind 'used' too, but without an order: tell them apart
  const fromReports = await sql`SELECT supply_id, location, SUM(delta)::float8 AS d, (created_at AT TIME ZONE ${BTZ})::date::text AS day FROM supply_log
    WHERE supply_id = ANY(${CUP_IDS}) AND location = ANY(${keys}) AND kind = 'used' AND report_id IS NOT NULL AND (created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date GROUP BY 1, 2, 4`;
  for (const f of fromReports) { const r = rows.get(`${f.day}|${f.location}|${f.supply_id}`); if (r) { r.sold += f.d; r.shift -= f.d; } }
  const list = [...rows.values()].sort((a, b) => a.date.localeCompare(b.date) || a.location.localeCompare(b.location) || CUP_IDS.indexOf(a.cupId) - CUP_IDS.indexOf(b.cupId));
  const tot = {}; for (const r of list) { const t = tot[r.cupId] || { cup: r.cup, cupId: r.cupId, sold: 0, shift: 0, received: 0, movedIn: 0, movedOut: 0 }; for (const k of ['sold', 'shift', 'received', 'movedIn', 'movedOut']) t[k] += r[k]; tot[r.cupId] = t; }
  return {
    range: R, ledger, lowAt, locations: locations.filter((l) => !l.removed).map((l) => l.name), rows: list,
    totals: CUP_IDS.map((c) => tot[c] || { cup: label[c] || c, cupId: c, sold: 0, shift: 0, received: 0, movedIn: 0, movedOut: 0 }),
    stock: CUP_IDS.map((c) => ({ cup: label[c] || c, cupId: c, reusable: c === 'glass', lowAt: lowAt[c], byLocation: Object.fromEntries(locations.filter((l) => !l.removed).map((l) => [l.name, Number(stock.find((s) => s.supply_id === c && s.location === l.key)?.qty ?? 0)])) })),
  };
}

// ------------------------------------------------------------------ sales by location (POS + online orders + shift sales reports)
export async function locationsReport(R, locations, categories = {}) {
  const keys = locations.map((l) => l.key), today = businessDate();
  const [orders, reps] = await batch([ordersIn(R),
    sql`SELECT r.*, u.name AS staff FROM shift_reports r LEFT JOIN users u ON u.id = r.user_id WHERE r.work_date BETWEEN ${R.from} AND ${R.to} AND r.location = ANY(${keys})`]);
  const blankDay = (d) => ({ date: d, posCents: 0, reportCents: 0, totalCents: 0, items: 0 });
  const L = new Map(locations.map((l) => [l.key, { key: l.key, name: l.name, restricted: !!l.restricted, removed: !!l.removed,
    totalCents: 0, items: 0, pos: { orders: 0, salesCents: 0, items: 0, online: 0, byMethod: {} },
    reports: { count: 0, open: 0, drinks: 0, salesCents: 0, collectedCents: 0, overShortCents: 0, gcashCents: 0, mayaCents: 0, cashOutCents: 0, staff: [] },
    top: new Map(), days: Object.fromEntries(R.dates.filter((d) => d <= today).map((d) => [d, blankDay(d)])) }]));
  const topAdd = (x, i, cents) => { const t = x.top.get(i.id || i.name) || { name: i.name, qty: 0, salesCents: 0 }; t.qty += i.qty; t.salesCents += cents; x.top.set(i.id || i.name, t); };
  for (const o of orders.filter(isSale)) {
    const x = L.get(o.location || 'store'); if (!x) continue;            // orders from before locations existed count as the Physical store
    x.pos.orders++; x.pos.salesCents += o.total_cents; if (o.source !== 'pos') x.pos.online++;
    for (const p of paymentsOf(o)) x.pos.byMethod[p.method] = (x.pos.byMethod[p.method] || 0) + p.cents;
    const d = x.days[bday(o.created_at)];
    for (const i of o.items) { x.pos.items += i.qty; topAdd(x, i, i.unitCents * i.qty); if (d) d.items += i.qty; }
    if (d) d.posCents += o.total_cents;
  }
  for (const r of reps) {
    const x = L.get(r.location); if (!x) continue;
    if (r.status === 'open') { x.reports.open++; continue; }             // counted once it's submitted
    const t = r.totals || {}; x.reports.count++;
    x.reports.drinks += t.cups || 0; x.reports.salesCents += t.salesCents || 0; x.reports.collectedCents += t.collectedCents || 0; x.reports.overShortCents += t.overShortCents || 0;
    x.reports.gcashCents += t.gcashCents || 0; x.reports.mayaCents += t.mayaCents || 0; x.reports.cashOutCents += t.cashOutCents || 0;
    if (r.staff && !x.reports.staff.includes(r.staff)) x.reports.staff.push(r.staff);
    for (const i of t.items || []) topAdd(x, i, i.lineCents || 0);
    const d = x.days[r.work_date]; if (d) { d.reportCents += t.salesCents || 0; d.items += t.cups || 0; }
  }
  const list = [];
  for (const x of L.values()) {
    x.totalCents = x.pos.salesCents + x.reports.salesCents; x.items = x.pos.items + x.reports.drinks;
    const days = Object.values(x.days).map((d) => ({ ...d, totalCents: d.posCents + d.reportCents }));
    x.bothDays = days.filter((d) => d.posCents && d.reportCents).map((d) => d.date);   // POS + a shift report the same day: check the report doesn't repeat the POS sales
    if (x.removed && !x.totalCents && !x.reports.open) continue;
    list.push({ ...x, top: [...x.top.values()].sort((a, b) => b.qty - a.qty || b.salesCents - a.salesCents).slice(0, 5), days: days.reverse() });
  }
  const totalCents = list.reduce((a, x) => a + x.totalCents, 0);
  for (const x of list) x.sharePct = totalCents ? Math.round((x.totalCents / totalCents) * 1000) / 10 : 0;
  return { range: R, totalCents, items: list.reduce((a, x) => a + x.items, 0), locations: list,
    days: R.dates.filter((d) => d <= today).reverse().map((d) => ({ date: d, byLocation: Object.fromEntries(list.map((x) => [x.key, x.days.find((y) => y.date === d)?.totalCents || 0])) })) };
}

// ------------------------------------------------------------------ best times and best / worst sellers
const WEEK = [1, 2, 3, 4, 5, 6, 0];
export const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
export async function timesReport(R, categories = {}) {
  const [orders, products] = await batch([ordersIn(R), sql`SELECT id, name, cat, available, hidden FROM products WHERE NOT deleted ORDER BY sort, name`]);
  const sales = orders.filter(isSale);
  const seen = DAY_NAMES.map(() => 0);
  for (const d of R.dates) seen[new Date(d + 'T00:00:00Z').getUTCDay()]++;
  const heat = DAY_NAMES.map(() => Array.from({ length: 24 }, () => ({ orders: 0, cents: 0 })));
  const prod = new Map();
  const hourTot = Array.from({ length: 24 }, () => ({ orders: 0, cents: 0, items: new Map() }));
  const dayTot = DAY_NAMES.map(() => ({ orders: 0, cents: 0, items: new Map() }));
  const bump = (m, i) => { const x = m.get(i.id || i.name) || { name: i.name, qty: 0 }; x.qty += i.qty; m.set(i.id || i.name, x); };
  for (const o of sales) {
    const wd = new Date(bday(o.created_at) + 'T00:00:00Z').getUTCDay(), h = hourOf(o.created_at);
    const c = heat[wd][h]; c.orders++; c.cents += o.total_cents;
    hourTot[h].orders++; hourTot[h].cents += o.total_cents; dayTot[wd].orders++; dayTot[wd].cents += o.total_cents;
    for (const i of o.items || []) {
      const p = prod.get(i.id || i.name) || { id: i.id, name: i.name, cat: i.cat, catLabel: categories[i.cat] || i.cat || '', qty: 0, salesCents: 0, hours: Array(24).fill(0), days: Array(7).fill(0) };
      p.qty += i.qty; p.salesCents += (i.unitCents || 0) * i.qty; p.hours[h] += i.qty; p.days[wd] += i.qty; prod.set(i.id || i.name, p);
      bump(hourTot[h].items, i); bump(dayTot[wd].items, i);
    }
  }
  const top3 = (m) => [...m.values()].sort((a, b) => b.qty - a.qty).slice(0, 3);
  const active = [...new Set(sales.map((o) => hourOf(o.created_at)))].sort((a, b) => a - b);
  const open = active.length ? Array.from({ length: active.at(-1) - active[0] + 1 }, (_, k) => active[0] + k) : [];
  const peak = (p) => { const m = Math.max(...p.hours); return m ? p.hours.indexOf(m) : null; };
  const sold = [...prod.values()].map((p) => ({ ...p, peakHour: peak(p), peakDay: p.days.some(Boolean) ? DAY_NAMES[p.days.indexOf(Math.max(...p.days))] : null }));
  const soldIds = new Set(sold.map((p) => p.id));
  const onMenu = products.filter((p) => p.available !== false && !soldIds.has(p.id));
  const best = [...sold].sort((a, b) => b.qty - a.qty || b.salesCents - a.salesCents);
  const worst = [...onMenu.map((p) => ({ id: p.id, name: p.name, cat: p.cat, catLabel: categories[p.cat] || p.cat || '', qty: 0, salesCents: 0, peakHour: null, peakDay: null, unsold: true })), ...[...sold].sort((a, b) => a.qty - b.qty || a.salesCents - b.salesCents)];
  const slots = [];
  for (const wd of WEEK) if (seen[wd]) for (const h of open) { const c = heat[wd][h]; slots.push({ day: DAY_NAMES[wd], hour: h, label: `${DAY_NAMES[wd]} ${hourLabel(h)}`, avgOrders: Math.round((c.orders / seen[wd]) * 10) / 10, avgCents: Math.round(c.cents / seen[wd]) }); }
  const ranked = [...slots].sort((a, b) => b.avgOrders - a.avgOrders || b.avgCents - a.avgCents);
  return {
    range: R, orders: sales.length, totalCents: sales.reduce((a, o) => a + o.total_cents, 0), hours: open,
    heat: WEEK.map((wd) => ({ day: DAY_NAMES[wd], times: seen[wd], cells: open.map((h) => ({ hour: h, orders: heat[wd][h].orders, cents: heat[wd][h].cents,
      avgOrders: seen[wd] ? Math.round((heat[wd][h].orders / seen[wd]) * 10) / 10 : 0 })) })),
    byHour: open.map((h) => ({ hour: h, label: hourLabel(h), orders: hourTot[h].orders, cents: hourTot[h].cents, top: top3(hourTot[h].items) })),
    byWeekday: WEEK.map((wd) => ({ day: DAY_NAMES[wd], times: seen[wd], orders: dayTot[wd].orders, cents: dayTot[wd].cents,
      avgOrders: seen[wd] ? Math.round((dayTot[wd].orders / seen[wd]) * 10) / 10 : 0, avgCents: seen[wd] ? Math.round(dayTot[wd].cents / seen[wd]) : 0, top: top3(dayTot[wd].items) })),
    busiest: ranked.filter((s) => s.avgOrders > 0).slice(0, 3),
    quietest: ranked.length > 6 ? ranked.slice(-3).reverse() : [],
    best: best.slice(0, 10), worst: worst.slice(0, 10), unsoldCount: onMenu.length,
  };
}
