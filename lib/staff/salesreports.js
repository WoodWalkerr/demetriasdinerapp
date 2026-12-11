// Shift sales reports (pop-up store, New Road, physical store) and supplies (cups, lids, milk…).
//
// /api/staff/salesreport      any signed-in staff, for THEIR OWN reports:
//   GET                                     my open report (if any), my recent reports, locations, drinks, supplies + stock
//   POST {action:'open', location, openingCash, supplies:[{id, start}]}       start a report (one open report at a time)
//   PUT  {id, items:[{id, qty}], gcash, maya, closingCash, cashOuts:[{category, amount, note}], supplies:[{id, start, added, end}], note}
//                                           save (a draft: change it any time until you submit)
//   POST {action:'submit', id, …same as PUT}  submit at the end of the shift: totals are worked out, supply stock is updated
// Admin ("sales" permission):
//   GET  ?list=1&from&to&location           every report in the dates (restricted locations like New Road: admins + people they allow)
//   GET  ?id=                               one report
//   GET  ?id=&format=xlsx|pdf  ·  ?from&to&format=xlsx|pdf     downloads
//   POST {action:'review', id, note}  ·  {action:'reopen', id}  (reopen undoes its supply changes so they're not counted twice)
//
// /api/staff/supplies         GET (pos) · POST {supply:{name, unit, lowAt}} · PUT {id, supply:{…, active}}
//                             POST {move:{id, location, mode:add|remove|set|transfer, to?, qty, reason}}  (inventory; transfer = out of one location, into another)
import crypto from 'node:crypto';
import { body, HttpError, clean } from '../http.js';
import { sql, batch, getSettings, audit } from '../db.js';
import { requireStaff } from '../auth.js';
import { businessDate, BTZ } from '../time.js';
import { kindOf, CASH_CATEGORIES } from '../menu.js';
import { productsQuery } from '../pricing.js';
import { rangeOf, niceDate } from '../rangereports.js';
import { xlsx, pdf } from '../reportfiles.js';
import { canUseLocation, locationsFor } from '../cups.js';
import { notifyStaff } from '../push.js';

const peso = (c) => (c == null ? '' : (c < 0 ? '-' : '') + '₱' + (Math.abs(c) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const num = (c) => (c == null ? null : Math.round(c) / 100);
const n2 = (v) => Math.round(Number(v) * 100) / 100; // supply quantities: up to 2 decimals (e.g. 1.5 L of milk)
export const CASH_OUT_CATS = CASH_CATEGORIES.out; // includes "Personal" (kept out of business costs)
const money = (v, label, { required = false } = {}) => {
  if (v === '' || v == null) { if (required) throw new HttpError(400, `Enter the ${label}.`); return 0; }
  const c = Math.round(Number(v) * 100);
  if (!Number.isFinite(c) || c < 0 || c > 100_000_000) throw new HttpError(400, `Check the ${label}.`);
  return c;
};
const qty = (v, label) => { if (v === '' || v == null) return null; const q = n2(v); if (!Number.isFinite(q) || q < 0 || q > 1_000_000) throw new HttpError(400, `Check ${label}.`); return q; };

/** Drinks for the shift report: the menu (drinks only, with a price), each with its size. */
async function drinks(cats) {
  const label = Object.fromEntries(cats.map((c) => [c.key, c.label])), size = Object.fromEntries(cats.map((c) => [c.key, c.oz]));
  const order = Object.fromEntries(cats.map((c, i) => [c.key, i]));
  return (await productsQuery()).filter((p) => kindOf(p.cat) === 'drink' && p.price != null)
    .sort((a, b) => (order[a.cat] ?? 99) - (order[b.cat] ?? 99) || a.sort - b.sort || a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name, cat: p.cat, catLabel: label[p.cat] || p.cat, price: p.price, oz: size[p.cat] ?? null, available: p.available }));
}
const supplyRows = () => sql`SELECT s.*, COALESCE(json_object_agg(st.location, st.qty) FILTER (WHERE st.location IS NOT NULL), '{}') AS stock
  FROM supplies s LEFT JOIN supply_stock st ON st.supply_id = s.id GROUP BY s.id ORDER BY s.sort, s.name`;
const shapeSupply = (s) => ({ id: s.id, name: s.name, unit: s.unit, lowAt: s.low_at == null ? null : Number(s.low_at), active: s.active,
  stock: Object.fromEntries(Object.entries(s.stock || {}).map(([k, v]) => [k, Number(v)])) });

/** Totals for a report (prices come from the menu at the time it's saved, never from the phone). */
function totalsOf(r, menu) {
  const byId = Object.fromEntries(menu.map((p) => [p.id, p]));
  const items = (r.items || []).filter((i) => i.qty > 0).map((i) => { const p = byId[i.id] || i; return { id: i.id, name: p.name, cat: p.cat, oz: p.oz ?? null, price: p.price ?? i.price, qty: i.qty, lineCents: (p.price ?? i.price) * i.qty }; });
  const salesCents = items.reduce((a, i) => a + i.lineCents, 0), cups = items.reduce((a, i) => a + i.qty, 0);
  const cashOutCents = (r.cash_outs || []).reduce((a, c) => a + c.cents, 0);
  const personalCents = (r.cash_outs || []).filter((c) => c.category === 'Personal').reduce((a, c) => a + c.cents, 0);
  const ewallet = (r.gcash_cents || 0) + (r.maya_cents || 0);
  const closing = r.closing_cents;
  // cash that came in during the shift = what's in the drawer now − what was there at the start + what was taken out
  const cashSalesCents = closing == null ? null : closing - r.opening_cents + cashOutCents;
  const collectedCents = cashSalesCents == null ? null : cashSalesCents + ewallet;
  const expectedCashCents = r.opening_cents + Math.max(0, salesCents - ewallet) - cashOutCents;
  const supplies = (r.supplies || []).map((s) => ({ ...s, used: s.auto ? s.used ?? 0 : s.start != null && s.end != null ? n2(s.start + (s.added || 0) - s.end) : null }));
  return { items, cups, salesCents, cashOutCents, personalCents, gcashCents: r.gcash_cents || 0, mayaCents: r.maya_cents || 0, openingCents: r.opening_cents, closingCents: closing,
    cashSalesCents, collectedCents, expectedCashCents, overShortCents: collectedCents == null ? null : collectedCents - salesCents, supplies };
}
const shape = (r, menu, names = {}) => ({
  id: r.id, userId: r.user_id, staffName: names[r.user_id] || r.user_name || '', location: r.location, locationName: '', date: r.work_date, status: r.status,
  openedAt: r.opened_at, submittedAt: r.submitted_at, reviewedAt: r.reviewed_at, reviewNote: r.review_note, note: r.note,
  openingCents: r.opening_cents, closingCents: r.closing_cents, gcashCents: r.gcash_cents, mayaCents: r.maya_cents,
  items: r.items, cashOuts: r.cash_outs, supplies: r.supplies, totals: r.status === 'open' ? totalsOf(r, menu) : (r.totals || totalsOf(r, menu)),
});

/** Check what the employee typed (PUT / submit). */
// paper cups by drink size: used = the drinks entered on the report (glassware is reusable, so it's not counted here)
const CUP_BY_OZ = { 16: 'cup-16', 18: 'cup-18', 22: 'cup-22' };
function readForm(b, menu, supplyList, r = null) {
  const byId = Object.fromEntries(menu.map((p) => [p.id, p]));
  const items = [];
  for (const x of Array.isArray(b.items) ? b.items.slice(0, 300) : []) {
    const p = byId[x?.id]; if (!p) continue;
    const q = Number(x.qty); if (!Number.isInteger(q) || q < 0 || q > 2000) throw new HttpError(400, `Check the quantity for ${p.name}.`);
    if (q) items.push({ id: p.id, name: p.name, cat: p.cat, oz: p.oz, price: p.price, qty: q });
  }
  const cashOuts = (Array.isArray(b.cashOuts) ? b.cashOuts.slice(0, 50) : []).filter((c) => c && (c.amount !== '' && c.amount != null)).map((c) => {
    const category = CASH_OUT_CATS.includes(c.category) ? c.category : 'Other expense';
    const cents = money(c.amount, 'cash out amount'); if (!cents) throw new HttpError(400, 'A cash out needs an amount.');
    const note = clean(c.note, 120); if (!note) throw new HttpError(400, `Write what the ${peso(cents)} cash out was for.`);
    return { category, cents, note, personal: category === 'Personal' };
  });
  const sById = Object.fromEntries(supplyList.map((s) => [s.id, s]));
  const supplies = (Array.isArray(b.supplies) ? b.supplies : []).filter((x) => sById[x?.id]).map((x) => ({
    id: x.id, name: sById[x.id].name, unit: sById[x.id].unit, start: qty(x.start, `the start count of ${sById[x.id].name}`),
    added: qty(x.added, `what was received of ${sById[x.id].name}`) || 0, end: qty(x.end, `the end count of ${sById[x.id].name}`) }));
  // a start count the system already had (your count in Supplies, or the last shift's end) can't be changed by the employee
  const was = Object.fromEntries(((r && r.supplies) || []).map((x) => [x.id, x]));
  for (const x of supplies) if (was[x.id]?.locked) { x.start = was[x.id].start; x.locked = true; }
  for (const id of Object.keys(was)) if (was[id].locked && !supplies.some((x) => x.id === id) && sById[id]) supplies.push({ id, name: sById[id].name, unit: sById[id].unit, start: was[id].start, added: 0, end: null, locked: true });
  // paper cups: used = drinks sold by size; left = start + received − used (nobody has to count cups)
  const cupUse = {};
  for (const i of items) { const c = CUP_BY_OZ[i.oz]; if (c) cupUse[c] = (cupUse[c] || 0) + i.qty; }
  for (const id of Object.values(CUP_BY_OZ)) {
    if (!sById[id]) continue;
    let x = supplies.find((s) => s.id === id);
    if (!x) { x = { id, name: sById[id].name, unit: sById[id].unit, start: null, added: 0, end: null }; supplies.push(x); }
    x.auto = true; x.used = cupUse[id] || 0; x.end = x.start == null ? null : n2(x.start + x.added - x.used);
  }
  return { items, cashOuts, supplies, gcash: money(b.gcash, 'GCash total'), maya: money(b.maya, 'Maya total'),
    closing: b.closingCash === '' || b.closingCash == null ? null : money(b.closingCash, 'closing cash'), note: clean(b.note, 500) };
}

export async function salesreport(req, res) {
  const s = await getSettings(), locs = s.locations, locName = Object.fromEntries(s.allLocations.map((l) => [l.key, l.name]));
  const today = businessDate();
  // admin badge + pop-up: submitted reports waiting for review (only the locations you may see)
  if (req.method === 'GET' && req.query.pending) {
    const me = await requireStaff(req, 'sales');
    const rows = await sql`SELECT r.id, r.location, r.work_date, r.submitted_at, u.name AS staff FROM shift_reports r LEFT JOIN users u ON u.id = r.user_id
      WHERE r.status = 'submitted' ORDER BY r.submitted_at DESC LIMIT 200`;
    const mine = rows.filter((r) => canUseLocation(me, s.allLocations.find((l) => l.key === r.location)));
    return res.status(200).json({ pending: mine.length, latest: mine.slice(0, 5).map((r) => ({ id: r.id, staff: r.staff || 'Employee', location: locName[r.location] || r.location, date: r.work_date, at: r.submitted_at })) });
  }
  if (req.method === 'GET' && (req.query.list || req.query.id || req.query.format)) return adminView(req, res, s, locName);
  if (req.method === 'POST' && ['review', 'reopen'].includes(body(req).action)) return salesreportAdmin(req, res);
  const me = await requireStaff(req);
  if (me.role !== 'admin' && !me.shift_report) throw new HttpError(403, 'Shift sales reports are only for people an admin allows. Ask an admin.');
  const [menu, sup] = await Promise.all([drinks(s.categories), supplyRows()]);
  const supplyList = sup.map(shapeSupply).filter((x) => x.active);
  const view = async () => {
    const mine = await sql`SELECT * FROM shift_reports WHERE user_id = ${me.id} ORDER BY opened_at DESC LIMIT 8`;
    const open = mine.find((r) => r.status === 'open');
    const out = (r) => ({ ...shape(r, menu, { [me.id]: me.name }), locationName: locName[r.location] || r.location });
    return { today, locations: locationsFor(me, locs), drinks: menu, supplies: supplyList.map((x) => ({ ...x, stock: Object.fromEntries(Object.entries(x.stock).filter(([k]) => canUseLocation(me, locs.find((l) => l.key === k)))) })), cashOutCategories: CASH_OUT_CATS,
      current: open ? out(open) : null, recent: mine.filter((r) => r.status !== 'open').map(out) };
  };
  if (req.method === 'GET') return res.status(200).json(await view());
  const b = body(req);
  if (req.method === 'POST' && b.action === 'open') {
    if (!locName[b.location]) throw new HttpError(400, 'Choose where you are working today.');
    if (!canUseLocation(me, locs.find((l) => l.key === b.location))) throw new HttpError(403, `Only people an admin allows can work at ${locName[b.location]}. Ask an admin.`);
    const opening = money(b.openingCash, 'opening cash (the money in the drawer now)', { required: true });
    const supplies = supplyList.map((x) => {
      const given = (Array.isArray(b.supplies) ? b.supplies : []).find((y) => y?.id === x.id);
      const known = x.stock[b.location];   // counted in the system already: that's the start, locked
      if (known != null) return { id: x.id, name: x.name, unit: x.unit, start: Number(known), added: 0, end: null, locked: true };
      return { id: x.id, name: x.name, unit: x.unit, start: given ? qty(given.start, `the start count of ${x.name}`) : null, added: 0, end: null };
    });
    const id = crypto.randomUUID();
    try {
      await batch([
        sql`INSERT INTO shift_reports (id, user_id, location, work_date, opening_cents, supplies, start_applied) VALUES (${id}, ${me.id}, ${b.location}, ${today}, ${opening}, ${JSON.stringify(supplies)}::jsonb,
          ${JSON.stringify(Object.fromEntries(supplies.filter((x) => x.start != null).map((x) => [x.id, x.start])))}::jsonb)`,
        // start counts go into the stock now: a difference from the last count shows as a count fix at the start of the shift
        ...supplies.filter((x) => x.start != null).map((x) => setTo(x.id, b.location, x.start, 'start-count', `Shift report ${today} (start count)`, id, me.id)),
        audit(me, 'salesreport.open', `${locName[b.location]} · ${today}`),
      ]);
    } catch (e) { if (/shift_reports_one_open|duplicate/i.test(e.message)) throw new HttpError(409, 'You already have a shift report open. Submit it first.'); throw e; }
    return res.status(200).json(await view());
  }
  // save / submit
  const [r] = await sql`SELECT * FROM shift_reports WHERE id = ${String(b.id || '')} AND user_id = ${me.id}`;
  if (!r) throw new HttpError(404, 'Shift report not found.');
  if (r.status !== 'open') throw new HttpError(409, 'This report was already submitted. Ask an admin to reopen it if something is wrong.');
  const f = readForm(b, menu, supplyList, r);
  const submit = req.method === 'POST' && b.action === 'submit';
  if (submit) {
    if (f.closing == null) throw new HttpError(400, 'Count the cash in the drawer and enter the closing cash.');
    if (!f.items.length && !f.gcash && !f.maya && f.closing === r.opening_cents) throw new HttpError(400, 'Enter the drinks you sold (or write in the note why there were no sales).');
    const missing = f.supplies.filter((x) => !x.auto && x.start != null && x.end == null);
    if (missing.length) throw new HttpError(400, `Count what's left at the end: ${missing.map((x) => x.name).join(', ')}.`);
  }
  const next = { ...r, items: f.items, cash_outs: f.cashOuts, supplies: f.supplies, gcash_cents: f.gcash, maya_cents: f.maya, closing_cents: f.closing, note: f.note };
  const totals = totalsOf(next, menu);
  const qs = [sql`UPDATE shift_reports SET items = ${JSON.stringify(f.items)}::jsonb, cash_outs = ${JSON.stringify(f.cashOuts)}::jsonb, supplies = ${JSON.stringify(f.supplies)}::jsonb,
      gcash_cents = ${f.gcash}, maya_cents = ${f.maya}, closing_cents = ${f.closing}, note = ${f.note}, updated_at = now(),
      status = ${submit ? 'submitted' : 'open'}, submitted_at = ${submit ? new Date().toISOString() : null}::timestamptz, totals = ${submit ? JSON.stringify(totals) : null}::jsonb
    WHERE id = ${r.id} AND status = 'open'`];
  if (submit) {
    qs.push(...supplyMoves(r, totals.supplies, me), audit(me, 'salesreport.submit', `${locName[r.location]} · ${r.work_date}`, { cups: totals.cups }));
  }
  await batch(qs);
  if (submit) {
    const loc = (s.allLocations || []).find((l) => l.key === r.location);
    await notifyStaff('reports', { title: `🧾 Shift report: ${loc?.name || r.location}`, body: `${me.name} · ${r.work_date} · ₱${(totals.salesCents / 100).toLocaleString('en-PH')} sales${totals.overShortCents ? ` · ${totals.overShortCents > 0 ? 'over' : 'short'} ₱${Math.abs(totals.overShortCents / 100).toLocaleString('en-PH')}` : ''}`, url: '/staff#reports' },
      (u) => !loc || canUseLocation(u, loc));
  }
  return res.status(200).json(await view());
}

/** Stock changes from a submitted report: a start count that differs from the stock, what was received, what was used. */
function supplyMoves(r, supplies, me) {
  const out = [], applied = r.start_applied || null;
  for (const x of supplies) {
    if (x.start == null && x.end == null && !x.added && !(x.auto && x.used)) continue;
    const reason = `Shift report ${r.work_date}`;
    if (x.start != null) {
      if (!applied || applied[x.id] == null) out.push(setTo(x.id, r.location, x.start, 'start-count', `${reason} (start count)`, r.id, me.id)); // older reports: start count applied at submit
      else if (Number(applied[x.id]) !== x.start) out.push(logMove(x.id, r.location, n2(x.start - Number(applied[x.id])), 'start-count', `${reason} (start count corrected)`, r.id, me.id));
    }
    if (x.added) out.push(logMove(x.id, r.location, x.added, 'added', `${reason}: received`, r.id, me.id));
    // paper cups: take the cups for the drinks on the report
    if (x.auto) { if (x.used) out.push(logMove(x.id, r.location, -x.used, 'used', `${reason}: ${x.used} drink${x.used === 1 ? '' : 's'}`, r.id, me.id)); continue; }
    // end count: the stock becomes what's left. Whatever POS / online orders already took during the shift isn't counted again.
    if (x.end != null) out.push(setTo(x.id, r.location, x.end, null, `${reason}: used`, r.id, me.id));
  }
  return out;
}
/** Set the stock to a counted number and log the difference. kind null = end of a shift report: less → 'used', more → 'count' (extra found). */
const setTo = (id, location, qty, kind, reason, reportId, userId) => sql`WITH old AS (SELECT COALESCE((SELECT qty FROM supply_stock WHERE supply_id = ${id} AND location = ${location}), 0) AS q),
    up AS (INSERT INTO supply_stock (supply_id, location, qty) VALUES (${id}, ${location}, ${qty}) ON CONFLICT (supply_id, location) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now())
  INSERT INTO supply_log (supply_id, location, delta, qty_after, kind, reason, report_id, user_id)
    SELECT ${id}, ${location}, ${qty} - old.q, ${qty}, COALESCE(${kind}::text, CASE WHEN ${qty} - old.q < 0 THEN 'used' ELSE 'count' END), ${reason}, ${reportId}, ${userId} FROM old WHERE ${qty} - old.q <> 0`;
const logMove = (id, location, delta, kind, reason, reportId, userId) => sql`WITH up AS (
    INSERT INTO supply_stock (supply_id, location, qty) VALUES (${id}, ${location}, ${delta}) ON CONFLICT (supply_id, location) DO UPDATE SET qty = supply_stock.qty + ${delta}, updated_at = now() RETURNING qty)
  INSERT INTO supply_log (supply_id, location, delta, qty_after, kind, reason, report_id, user_id) SELECT ${id}, ${location}, ${delta}, up.qty, ${kind}, ${reason}, ${reportId}, ${userId} FROM up`;

// ------------------------------------------------------------------ admin
async function adminView(req, res, s, locName) {
  const me = await requireStaff(req, 'sales');
  const menu = await drinks(s.categories);
  const users = Object.fromEntries((await sql`SELECT id, name FROM users`).map((u) => [u.id, u.name]));
  const out = (r) => ({ ...shape(r, menu, users), locationName: locName[r.location] || r.location });
  if (req.method === 'GET' && req.query.id) {
    const [r] = await sql`SELECT * FROM shift_reports WHERE id = ${String(req.query.id)}`;
    if (!r || !canUseLocation(me, s.allLocations.find((l) => l.key === r.location))) throw new HttpError(404, 'Shift report not found.');
    const R = out(r);
    if (req.query.format) return sendFile(req, res, me, [R], `${R.locationName} · ${R.staffName} · ${niceDate(R.date)}`, `ShiftReport_${R.date}_${R.staffName.split(' ')[0]}`);
    return res.status(200).json(R);
  }
  const Rg = rangeOf(req.query, businessDate());
  const loc = locName[req.query.location] ? String(req.query.location) : null;
  const rows = await sql`SELECT * FROM shift_reports WHERE work_date BETWEEN ${Rg.from} AND ${Rg.to} AND (${loc}::text IS NULL OR location = ${loc}) ORDER BY work_date DESC, opened_at DESC`;
  const list = rows.filter((r) => canUseLocation(me, s.allLocations.find((l) => l.key === r.location))).map(out); // New Road: admins + people they allow
  if (req.query.format) return sendFile(req, res, me, list, `${loc ? locName[loc] + ' · ' : ''}${Rg.label}`, `ShiftReports_${Rg.from}${Rg.to !== Rg.from ? '_to_' + Rg.to : ''}`);
  const T = list.filter((r) => r.status !== 'open').reduce((t, r) => { const x = r.totals; t.reports++; t.cups += x.cups; t.salesCents += x.salesCents; t.collectedCents += x.collectedCents || 0; t.overShortCents += x.overShortCents || 0; t.cashOutCents += x.cashOutCents; return t; },
    { reports: 0, cups: 0, salesCents: 0, collectedCents: 0, overShortCents: 0, cashOutCents: 0 });
  return res.status(200).json({ range: Rg, locations: locationsFor(me, s.locations), reports: list, totals: { ...T, open: list.filter((r) => r.status === 'open').length } });
}
async function salesreportAdmin(req, res) { // POST review / reopen
  const me = await requireStaff(req, 'sales');
  const b = body(req);
  const [r] = await sql`SELECT * FROM shift_reports WHERE id = ${String(b.id || '')}`;
  if (!r || !canUseLocation(me, (await getSettings()).allLocations.find((l) => l.key === r.location))) throw new HttpError(404, 'Shift report not found.');
  if (b.action === 'review') {
    if (r.status === 'open') throw new HttpError(409, 'It hasn\'t been submitted yet.');
    await batch([sql`UPDATE shift_reports SET status = 'reviewed', reviewed_by = ${me.id}, reviewed_at = now(), review_note = ${clean(b.note, 300)}, updated_at = now() WHERE id = ${r.id}`,
      audit(me, 'salesreport.review', `${r.work_date} · ${r.location}`)]);
  } else if (b.action === 'reopen') {
    if (r.status === 'open') throw new HttpError(409, 'It is already open.');
    // undo what the submit did, kind by kind, so every report counts the same before and after (start counts stay: they happened)
    const moves = await sql`SELECT supply_id, location, kind, SUM(delta)::float8 AS d FROM supply_log WHERE report_id = ${r.id} AND kind <> 'start-count' GROUP BY 1, 2, 3 HAVING SUM(delta) <> 0`;
    await batch([
      ...moves.map((m) => logMove(m.supply_id, m.location, -Number(m.d), m.kind, `Shift report ${r.work_date} reopened (undone)`, r.id, me.id)),
      sql`UPDATE shift_reports SET status = 'open', submitted_at = NULL, totals = NULL, reviewed_by = NULL, reviewed_at = NULL, updated_at = now() WHERE id = ${r.id}`,
      audit(me, 'salesreport.reopen', `${r.work_date} · ${r.location}`),
    ]);
  } else throw new HttpError(400, 'Unknown action.');
  const [x] = await sql`SELECT * FROM shift_reports WHERE id = ${r.id}`;
  const s = await getSettings();
  res.status(200).json({ ...shape(x, await drinks(s.categories)), locationName: (s.allLocations.find((l) => l.key === x.location) || {}).name || x.location });
}

async function sendFile(req, res, me, list, label, file) {
  const fmt = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
  await audit(me, 'report.export', `Shift sales reports · ${label}`.slice(0, 120), { format: fmt });
  const done = list.filter((r) => r.status !== 'open');
  const one = list.length === 1;
  // product totals across the reports
  const prod = new Map(), sup = new Map();
  for (const r of done) {
    for (const i of r.totals.items) { const p = prod.get(i.id) || { name: i.name, oz: i.oz, qty: 0, cents: 0 }; p.qty += i.qty; p.cents += i.lineCents; prod.set(i.id, p); }
    for (const x of r.totals.supplies) { const k = `${r.locationName}|${x.id}`; const p = sup.get(k) || { loc: r.locationName, name: x.name, unit: x.unit, added: 0, used: 0 }; p.added += x.added || 0; p.used += x.used || 0; sup.set(k, p); }
  }
  const head = ['Date', 'Location', 'Staff', 'Status', 'Drinks sold', 'Sales (menu prices)', 'Opening cash', 'Closing cash', 'Cash out', 'Cash sales', 'GCash', 'Maya', 'Collected', 'Over / short', 'Note'];
  const rowOf = (r) => { const t = r.totals; return [r.date, r.locationName, r.staffName, r.status, t.cups, num(t.salesCents), num(t.openingCents), num(t.closingCents), num(t.cashOutCents), num(t.cashSalesCents), num(t.gcashCents), num(t.mayaCents), num(t.collectedCents), num(t.overShortCents), r.note]; };
  const items = [...prod.values()].sort((a, b) => b.qty - a.qty);
  const sheets = [
    { name: 'Shift reports', freeze: 3, widths: [12, 16, 18, 11, 11, 15, 13, 13, 11, 12, 11, 11, 12, 12, 34], rows: [[`Shift sales reports · ${label}`], [], head, ...list.map(rowOf)], bold: [0, 2] },
    { name: 'Drinks sold', widths: [32, 8, 10, 14], rows: [['Drink', 'Size', 'Qty', 'Sales'], ...items.map((p) => [p.name, p.oz ? `${p.oz} oz` : '', p.qty, num(p.cents)]),
      ['TOTAL', '', items.reduce((a, p) => a + p.qty, 0), num(items.reduce((a, p) => a + p.cents, 0))]], bold: [0, items.length + 1] },
    { name: 'Cash out', widths: [12, 16, 18, 18, 12, 40], rows: [['Date', 'Location', 'Staff', 'Category', 'Amount', 'For'], ...done.flatMap((r) => r.cashOuts.map((c) => [r.date, r.locationName, r.staffName, c.category, num(c.cents), c.note]))] },
    { name: 'Supplies', widths: [16, 22, 8, 10, 10, 10, 10], rows: [['Location', 'Supply', 'Unit', 'Start', 'Received', 'Used', 'End'],
      ...(one ? list[0].totals.supplies.map((x) => [list[0].locationName, x.name, x.unit, x.start, x.added, x.used, x.end]) : [...sup.values()].map((x) => [x.loc, x.name, x.unit, '', x.added, x.used, '']))] },
  ];
  if (fmt === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Demetrias_${file.replace(/[^A-Za-z0-9_-]/g, '')}.xlsx"`);
    return res.status(200).send(xlsx(sheets));
  }
  const col = (label, w, align) => ({ label, w, ...(align ? { align } : {}) });
  const sections = [];
  if (one) {
    const r = list[0], t = r.totals;
    const kv = [['Location', r.locationName], ['Staff', r.staffName], ['Date', niceDate(r.date)], ['Status', r.status], ['Drinks sold', String(t.cups)], ['Sales (menu prices)', peso(t.salesCents)],
      ['Opening cash', peso(t.openingCents)], ['Closing cash', t.closingCents == null ? '-' : peso(t.closingCents)], ['Cash out', peso(t.cashOutCents)], ['Cash sales', t.cashSalesCents == null ? '-' : peso(t.cashSalesCents)],
      ['GCash', peso(t.gcashCents)], ['Maya', peso(t.mayaCents)], ['Collected (cash + GCash + Maya)', t.collectedCents == null ? '-' : peso(t.collectedCents)], ['OVER / SHORT', t.overShortCents == null ? '-' : peso(t.overShortCents)]];
    const half = Math.ceil(kv.length / 2);
    sections.push({ heading: 'Shift', columns: [col('', 190), col('', 170, 'right'), col('', 30), col('', 200), col('', 170, 'right')], rows: kv.slice(0, half).map((a, i) => [...a, '', ...(kv[half + i] || ['', ''])]) });
    sections.push({ heading: 'Drinks sold', columns: [col('Drink', 330), col('Size', 80), col('Qty', 80, 'right'), col('Price', 120, 'right'), col('Total', 140, 'right')],
      rows: t.items.map((i) => [i.name, i.oz ? `${i.oz} oz` : '', i.qty, peso(i.price), peso(i.lineCents)]), totals: [['TOTAL', '', t.cups, '', peso(t.salesCents)]] });
    if (r.cashOuts.length) sections.push({ heading: 'Cash out', columns: [col('Category', 180), col('For', 420), col('Amount', 150, 'right')], rows: r.cashOuts.map((c) => [c.category, c.note, peso(c.cents)]) });
    sections.push({ heading: 'Supplies', columns: [col('Supply', 260), col('Unit', 70), col('Start', 100, 'right'), col('Received', 100, 'right'), col('Used', 100, 'right'), col('End', 100, 'right')],
      rows: t.supplies.map((x) => [x.name, x.unit, x.start ?? '-', x.added || 0, x.used ?? '-', x.end ?? '-']) });
    if (r.note) sections.push({ heading: 'Note', columns: [col('', 760)], rows: [[r.note]] });
    sections.push({ heading: '', columns: [col('Submitted by: ______________________________', 380), col('Checked by: ______________________________', 380)], rows: [] });
  } else {
    sections.push({ heading: `Shift reports (${list.length})`, columns: [col('Date', 66), col('Location', 92), col('Staff', 92), col('Status', 58), col('Drinks', 44, 'right'), col('Sales', 70, 'right'), col('Cash out', 62, 'right'), col('Cash sales', 70, 'right'), col('GCash', 62, 'right'), col('Collected', 70, 'right'), col('Over/short', 70, 'right')],
      rows: list.map((r) => { const t = r.totals; return [r.date, r.locationName, r.staffName, r.status, t.cups, peso(t.salesCents), peso(t.cashOutCents), peso(t.cashSalesCents), peso(t.gcashCents), peso(t.collectedCents), r.status === 'open' ? 'open' : peso(t.overShortCents)]; }) });
    sections.push({ heading: 'Drinks sold', columns: [col('Drink', 360), col('Size', 100), col('Qty', 120, 'right'), col('Sales', 180, 'right')], rows: items.map((p) => [p.name, p.oz ? `${p.oz} oz` : '', p.qty, peso(p.cents)]) });
    sections.push({ heading: 'Supplies used', columns: [col('Location', 200), col('Supply', 260), col('Received', 140, 'right'), col('Used', 140, 'right')], rows: [...sup.values()].map((x) => [x.loc, `${x.name} (${x.unit})`, x.added, x.used]) });
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="Demetrias_${file.replace(/[^A-Za-z0-9_-]/g, '')}.pdf"`);
  return res.status(200).send(pdf({ title: "Demetria's Diner · Shift sales report", subtitle: `${label} · made ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`, sections }));
}

// ------------------------------------------------------------------ supplies (admin)
export async function supplies(req, res) {
  const s = await getSettings();
  const view = async (u) => { const L = locationsFor(u, s.locations), keys = new Set(L.map((l) => l.key));
    return { supplies: (await supplyRows()).map(shapeSupply).map((x) => ({ ...x, stock: Object.fromEntries(Object.entries(x.stock).filter(([k]) => keys.has(k))) })), locations: L }; };
  if (req.method === 'GET' && req.query.entries) return supplyEntries(req, res, s);
  if (req.method === 'GET') return res.status(200).json(await view(await requireStaff(req, 'pos')));
  const b = body(req);
  if (req.method === 'POST' && b.fix) return fixEntry(req, res, s, b.fix);
  const me = await requireStaff(req, 'inventory');
  const locs = Object.fromEntries(locationsFor(me, s.locations).map((l) => [l.key, l.name])); // New Road: admins + people they allow
  if (req.method === 'POST' && b.move) {
    const m = b.move, mode = ['add', 'remove', 'set', 'transfer'].includes(m.mode) ? m.mode : 'add';
    if (!locs[m.location]) throw new HttpError(400, 'Choose the location.');
    if (mode === 'transfer') { // stocking another location: out of one, into the other (both show in the reports)
      if (!locs[m.to] || m.to === m.location) throw new HttpError(400, 'Choose where the stock goes (a different location).');
      const [x] = await sql`SELECT * FROM supplies WHERE id = ${String(m.id || '')}`; if (!x) throw new HttpError(404, 'Supply not found.');
      const q = qty(m.qty, 'the quantity'); if (!q) throw new HttpError(400, 'Enter how many you are moving.');
      const [cur] = await sql`SELECT qty FROM supply_stock WHERE supply_id = ${x.id} AND location = ${m.location}`;
      if (Number(cur?.qty || 0) < q) throw new HttpError(409, `Only ${Number(cur?.qty || 0)} ${x.unit} of ${x.name} at ${locs[m.location]}. Count it first, or move fewer.`);
      const reason = clean(m.reason, 120);
      await batch([logMove(x.id, m.location, -q, 'transfer-out', `To ${locs[m.to]}${reason ? ': ' + reason : ''}`, null, me.id),
        logMove(x.id, m.to, q, 'transfer-in', `From ${locs[m.location]}${reason ? ': ' + reason : ''}`, null, me.id),
        audit(me, 'supply.move', `${x.name} · ${locs[m.location]} → ${locs[m.to]}`, { qty: q })]);
      return res.status(200).json(await view(me));
    }
    const [x] = await sql`SELECT * FROM supplies WHERE id = ${String(m.id || '')}`; if (!x) throw new HttpError(404, 'Supply not found.');
    const q = qty(m.qty, 'the quantity'); if (q == null || (mode !== 'set' && !q)) throw new HttpError(400, 'Enter the quantity.');
    const reason = clean(m.reason, 120) || (mode === 'add' ? 'Delivery' : mode === 'remove' ? 'Removed' : 'Count');
    const [cur] = await sql`SELECT qty FROM supply_stock WHERE supply_id = ${x.id} AND location = ${m.location}`;
    const delta = mode === 'set' ? n2(q - Number(cur?.qty || 0)) : mode === 'add' ? q : -q;
    await batch([logMove(x.id, m.location, delta, mode === 'set' ? 'count' : mode === 'add' ? 'added' : 'removed', reason, null, me.id), audit(me, 'supply.move', `${x.name} · ${locs[m.location]}`, { delta, reason })]);
  } else if (req.method === 'POST') {
    const v = b.supply || {}; const name = clean(v.name, 40); if (!name) throw new HttpError(400, 'Name the supply, e.g. "Cups 16 oz".');
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'supply';
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM supplies`;
    const [made] = await sql`INSERT INTO supplies (id, name, unit, sort, low_at) VALUES (${id}, ${name}, ${clean(v.unit, 12) || 'pcs'}, ${n + 1}, ${qty(v.lowAt, 'the low-stock alert')}) ON CONFLICT (id) DO NOTHING RETURNING id`;
    if (!made) throw new HttpError(409, `There's already a supply called "${name}".`);
    await audit(me, 'supply.add', name);
  } else if (req.method === 'PUT') {
    const [x] = await sql`SELECT * FROM supplies WHERE id = ${String(b.id || '')}`; if (!x) throw new HttpError(404, 'Supply not found.');
    const v = b.supply || {};
    await sql`UPDATE supplies SET name = ${clean(v.name ?? x.name, 40) || x.name}, unit = ${clean(v.unit ?? x.unit, 12) || x.unit}, low_at = ${v.lowAt !== undefined ? qty(v.lowAt, 'the low-stock alert') : x.low_at},
      active = ${typeof v.active === 'boolean' ? v.active : x.active} WHERE id = ${x.id}`;
    await audit(me, 'supply.edit', x.name);
  } else throw new HttpError(405, 'Method not allowed');
  res.status(200).json(await view(me));
}

// ------------------------------------------------------------------ the entries behind a number (Products → Supplies → Cups per location)
// GET ?entries=1&id=cup-16&location=store&from=…&to=…[&col=received]   who / when / why for every change in those dates
// POST {fix: {logId, qty?, undo?, reason}}   admins only: correct an entry by adding a correction (history isn't rewritten,
//                                            so each day's end still matches the next day's start)
const COL_LABEL = { received: 'Received', movedIn: 'Moved in', movedOut: 'Moved out', sold: 'Sold (orders)', shiftUsed: 'Used (shift report)', removed: 'Removed', countFix: 'Count fix' };
const colOf = (l) => (['used', 'served', 'returned'].includes(l.kind) && !l.report_id ? 'sold' : l.kind === 'used' ? 'shiftUsed' : l.kind === 'added' ? 'received'
  : l.kind === 'transfer-in' ? 'movedIn' : l.kind === 'transfer-out' ? 'movedOut' : l.kind === 'removed' ? 'removed' : 'countFix');
// entries an admin can change: deliveries, removals, counts and shift-report numbers (not order cups: change the cup on the order; not moves: move them back)
const FIXABLE = new Set(['added', 'removed', 'used', 'count', 'start-count']);
const fixable = (l) => FIXABLE.has(l.kind) && !(l.kind === 'used' && !l.report_id) && !l.fix_of;

async function supplyEntries(req, res, s) {
  const me = await requireStaff(req, 'pos');
  const loc = s.allLocations.find((l) => l.key === String(req.query.location || ''));
  if (!loc || !canUseLocation(me, loc)) throw new HttpError(404, 'Location not found.');
  const R = rangeOf(req.query, businessDate());
  const id = String(req.query.id || '');
  const rows = await sql`SELECT l.*, u.name AS user_name, r.work_date AS report_date, ru.name AS report_staff, o.code AS order_code,
      (SELECT COALESCE(SUM(f.delta), 0) FROM supply_log f WHERE f.fix_of = l.id)::float8 AS fixed
    FROM supply_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN shift_reports r ON r.id = l.report_id LEFT JOIN users ru ON ru.id = r.user_id
    LEFT JOIN orders o ON o.id = l.order_id
    WHERE l.supply_id = ${id} AND l.location = ${loc.key} AND (l.created_at AT TIME ZONE ${BTZ})::date BETWEEN ${R.from}::date AND ${R.to}::date
    ORDER BY l.created_at DESC, l.id DESC LIMIT 400`;
  const col = COL_LABEL[req.query.col] ? String(req.query.col) : null;
  const admin = me.role === 'admin';
  res.status(200).json({ range: R, location: loc.name, col, colLabel: col ? COL_LABEL[col] : null, admin,
    entries: rows.filter((l) => !col || colOf(l) === col).map((l) => ({
      id: Number(l.id), at: l.created_at, date: businessDate(l.created_at), col: colOf(l), colLabel: COL_LABEL[colOf(l)], kind: l.kind,
      qty: Number(l.delta), after: l.qty_after == null ? null : Number(l.qty_after), reason: l.reason, by: l.user_name || (l.order_id ? 'Order' : ''),
      source: l.report_id ? `Shift report · ${l.report_staff || 'employee'} · ${l.report_date}` : l.order_code ? `Order #${l.order_code}` : l.fix_of ? 'Correction' : l.kind.startsWith('transfer') ? 'Moved' : 'Supplies tab',
      fixOf: l.fix_of ? Number(l.fix_of) : null, fixedBy: Number(l.fixed) || 0, effective: Number(l.delta) + (Number(l.fixed) || 0),
      canFix: admin && fixable(l),
    })) });
}

async function fixEntry(req, res, s, f) {
  const me = await requireStaff(req, 'inventory');
  if (me.role !== 'admin') throw new HttpError(403, 'Only an admin can correct stock entries.');
  const [l] = await sql`SELECT l.*, (SELECT COALESCE(SUM(x.delta), 0) FROM supply_log x WHERE x.fix_of = l.id)::float8 AS fixed FROM supply_log l WHERE l.id = ${Number(f.logId) || 0}`;
  if (!l) throw new HttpError(404, 'Entry not found.');
  const loc = s.allLocations.find((x) => x.key === l.location);
  if (!loc || !canUseLocation(me, loc)) throw new HttpError(404, 'Entry not found.');
  if (!fixable(l)) throw new HttpError(409, l.order_id || ['used', 'served', 'returned'].includes(l.kind) ? 'Cups on an order change with the order: open the order and pick the right cup, or cancel it.'
    : l.kind.startsWith('transfer') ? 'To fix a move, move the cups back (Supplies → ⇄ Move).' : "This entry can't be changed.");
  const reason = clean(f.reason, 120);
  if (reason.length < 3) throw new HttpError(400, 'Write why you are correcting it (e.g. "delivery was 40, not 50").');
  const now = Number(l.delta) + Number(l.fixed);   // what the entry counts for today
  let want;
  if (f.undo) want = 0;
  else {
    const q = qty(f.qty, 'the correct amount'); if (q == null) throw new HttpError(400, 'Enter the correct amount.');
    if (['count', 'start-count'].includes(l.kind)) throw new HttpError(400, 'A count fix can only be undone. To set a new count, use "= Count" in Supplies.');
    want = l.kind === 'added' ? q : -q;               // received is +, removed / used are −
  }
  const delta = n2(want - now);
  if (!delta) return res.status(200).json({ ok: true, unchanged: true });
  const [x] = await sql`SELECT name, unit FROM supplies WHERE id = ${l.supply_id}`;
  await batch([
    sql`WITH up AS (INSERT INTO supply_stock (supply_id, location, qty) VALUES (${l.supply_id}, ${l.location}, ${delta})
          ON CONFLICT (supply_id, location) DO UPDATE SET qty = supply_stock.qty + ${delta}, updated_at = now() RETURNING qty)
        INSERT INTO supply_log (supply_id, location, delta, qty_after, kind, reason, report_id, user_id, fix_of)
        SELECT ${l.supply_id}, ${l.location}, ${delta}, up.qty, ${l.kind}, ${`Correction: ${reason}`}, ${l.report_id}, ${me.id}, ${l.id} FROM up`,
    audit(me, 'supply.fix', `${x?.name || l.supply_id} · ${loc.name}`, { entry: Number(l.id), was: now, now: want, reason }),
  ]);
  res.status(200).json({ ok: true, delta });
}
