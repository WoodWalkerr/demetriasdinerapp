// GET /api/staff/reports?kind=…&from=YYYY-MM-DD&to=YYYY-MM-DD
//   kind=expenses   cash out, business + personal expenses, by category, product + supply stock movement   (permission: finance)   (or &date=… for one day, or &month=YYYY-MM)
//     &format=json (default) | xlsx | pdf     (&inline=1 opens the PDF to print)
//   kind=summary    sales breakdown for the range                       (permission: sales)
//   kind=cash       daily cash summary                                  (permission: sales)
//   kind=shifts     every shift in the range                            (permission: sales)
//   kind=shift&id=  one shift's report (your own, or any with "sales")
//   kind=inventory  sold in the range + stock left now                  (permission: pos; peso amounts only with "sales")
import { HttpError } from '../http.js';
import { getSettings, audit } from '../db.js';
import { requireStaff } from '../auth.js';
import { catObject } from '../menu.js';
import { shiftSummary } from '../shifts.js';
import { businessDate } from '../time.js';
import { rangeOf, niceDate, summaryReport, cashReport, shiftsReport, inventoryReport, expensesReport, cupsReport, locationsReport, timesReport, METHODS } from '../rangereports.js';
import { locationsFor } from '../cups.js';
import { EXPENSE_CATEGORIES, CASH_OUT_TO_EXPENSE } from '../menu.js';
import { xlsx, pdf } from '../reportfiles.js';

const peso = (c) => (c == null ? '' : (c < 0 ? '-' : '') + '₱' + (Math.abs(c) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const num = (c) => (c == null ? null : Math.round(c) / 100);
const M4 = ['cash', 'gcash', 'paymaya', 'qrph'];
const KINDS = { summary: 'Sales breakdown', cash: 'Daily cash summary', shifts: 'Shifts', shift: 'Shift report', inventory: 'Inventory', expenses: 'Expenses and inventory', cups: 'Cups', locations: 'Sales by location', times: 'Best times and sellers' };

export async function reports(req, res) {
  const kind = KINDS[req.query.kind] ? String(req.query.kind) : 'summary';
  const me = await requireStaff(req, kind === 'inventory' || kind === 'shift' || kind === 'cups' ? 'pos' : kind === 'expenses' ? 'finance' : 'sales');
  const format = ['xlsx', 'pdf'].includes(req.query.format) ? req.query.format : 'json';
  const S0 = await getSettings(), cats = catObject(S0.categories);

  let data;
  if (kind === 'shift') {
    data = await shiftSummary(String(req.query.id || ''));
    if (!data) throw new HttpError(404, 'Shift not found.');
    if (data.userId !== me.id && !me.can('sales')) throw new HttpError(403, "You can only download your own shifts.");
  } else {
    const R = rangeOf(req.query, businessDate());
    data = kind === 'summary' ? await summaryReport(R, cats) : kind === 'cash' ? await cashReport(R) : kind === 'shifts' ? await shiftsReport(R)
      : kind === 'cups' ? await cupsReport(R, locationsFor(me, S0.allLocations)) // New Road only for admins + people they allow
      : kind === 'locations' ? await locationsReport(R, locationsFor(me, S0.allLocations), cats)
      : kind === 'times' ? await timesReport(R, cats)
      : kind === 'expenses' ? await expensesReport(R, { expenseCats: EXPENSE_CATEGORIES, cashOutMap: CASH_OUT_TO_EXPENSE, locations: S0.allLocations }) : await inventoryReport(R, cats);
    if (kind === 'inventory' && !me.can('sales')) { data.items.forEach((i) => { delete i.salesCents; }); delete data.totals.salesCents; }
  }
  if (format === 'json') return res.status(200).json(data);

  const label = kind === 'shift' ? `${data.staffName} · ${niceDate(businessDate(data.openedAt))}` : data.range.label;
  const file = `Demetrias_${kind === 'shift' ? `Shift_${businessDate(data.openedAt)}_${data.staffName.split(' ')[0]}` : `${KINDS[kind].replace(/ /g, '_')}_${data.range.from}${data.range.to !== data.range.from ? `_to_${data.range.to}` : ''}`}`.replace(/[^A-Za-z0-9_-]/g, '');
  await audit(me, 'report.export', `${KINDS[kind]} · ${label}`.slice(0, 120), { format });
  const doc = BUILD[kind](data, me);
  if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.xlsx"`);
    return res.status(200).send(xlsx(doc.sheets));
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="${file}.pdf"`);
  return res.status(200).send(pdf({ title: `Demetria's Diner · ${KINDS[kind]}`, subtitle: `${label} · made ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`, sections: doc.sections }));
}

// ------------------------------------------------------------------ file layouts (Excel sheets + PDF sections)
const col = (label, w, align) => ({ label, w, ...(align ? { align } : {}) });
const BUILD = {
  summary(S) {
    const T = S.totals;
    const kpis = [['Orders', T.orders], ['Items sold', T.items], ['Gross sales', T.grossCents, 1], ['Discounts', T.discountCents, 1], ['Delivery fees', T.deliveryCents, 1], ['NET SALES', T.netCents, 1],
      ['Average order', T.avgCents, 1], ['Average per day', T.avgPerDayCents, 1], ['Best day', T.bestDay ? `${niceDate(T.bestDay.date)} (${peso(T.bestDay.netCents)})` : '-'],
      ['Voided / refunded', T.voids.cents, 1], ['Cash in (drawer)', T.cashInCents, 1], ['Cash out (drawer)', T.cashOutCents, 1]];
    const dayCols = ['Date', 'Orders', 'Items', 'Gross', 'Discounts', 'Net sales', ...M4.map((m) => METHODS[m])];
    return {
      sheets: [
        { name: 'Summary', widths: [26, 22], rows: [[`Sales breakdown · ${S.range.label}`], [], ...kpis.map(([k, v, m]) => [k, m ? num(v) : v])], bold: [0, 8] },
        { name: 'By day', widths: [16, 9, 9, 12, 12, 13, 12, 12, 12, 14], freeze: 1, rows: [dayCols, ...S.byDay.map((d) => [d.date, d.orders, d.items, num(d.grossCents), num(d.discountCents), num(d.netCents), ...M4.map((m) => num(d.byMethod[m] || 0))]),
          ['TOTAL', T.orders, T.items, num(T.grossCents), num(T.discountCents), num(T.netCents), ...M4.map((m) => num(T.byMethod[m] || 0))]], bold: [0, S.byDay.length + 1] },
        { name: 'By product', widths: [32, 18, 10, 14], freeze: 1, rows: [['Product', 'Category', 'Qty sold', 'Sales (before order discounts)'], ...S.byProduct.map((p) => [p.name, p.catLabel, p.qty, num(p.salesCents)])] },
        { name: 'By category', widths: [24, 10, 14, 10], rows: [['Category', 'Qty sold', 'Sales', 'Share %'], ...S.byCategory.map((c) => [c.label, c.qty, num(c.salesCents), c.sharePct])] },
        { name: 'By payment', widths: [18, 10, 14], rows: [['Payment', 'Orders', 'Amount'], ...S.byMethod.map((m) => [m.label, m.orders, num(m.cents)])] },
        { name: 'By type', widths: [24, 10, 14], rows: [['Order type', 'Orders', 'Net sales'], ...S.byType.map((t) => [t.type, t.orders, num(t.netCents)])] },
        { name: 'By hour', widths: [12, 10, 14], rows: [['Hour', 'Orders', 'Net sales'], ...S.byHour.map((h) => [hourLabel(h.hour), h.orders, num(h.netCents)])] },
        { name: 'By weekday', widths: [14, 10, 14, 16], rows: [['Weekday', 'Orders', 'Net sales', 'Average that day'], ...S.byWeekday.map((w) => [w.day, w.orders, num(w.netCents), num(w.avgCents)])] },
        { name: 'By staff', widths: [24, 10, 14], rows: [['Rung up by', 'Orders', 'Net sales'], ...S.byStaff.map((s) => [s.name, s.orders, num(s.netCents)])] },
      ],
      sections: [
        { heading: 'Summary', columns: [col('', 260), col('', 200, 'right'), col('', 30), col('', 260), col('', 30)],
          rows: pairs(kpis.map(([k, v, m]) => [k, m ? peso(v) : String(v)])) },
        { heading: 'By day', columns: [col('Date', 110), col('Orders', 50, 'right'), col('Items', 48, 'right'), col('Gross', 78, 'right'), col('Discounts', 74, 'right'), col('Net sales', 84, 'right'), ...M4.map((m) => col(METHODS[m], m === 'qrph' ? 98 : 72, 'right'))],
          rows: S.byDay.filter((d) => d.orders || S.range.days <= 31).map((d) => [niceDate(d.date), d.orders, d.items, peso(d.grossCents), peso(d.discountCents), peso(d.netCents), ...M4.map((m) => peso(d.byMethod[m] || 0))]),
          totals: [['TOTAL', T.orders, T.items, peso(T.grossCents), peso(T.discountCents), peso(T.netCents), ...M4.map((m) => peso(T.byMethod[m] || 0))]] },
        { heading: 'By category', columns: [col('Category', 300), col('Qty sold', 120, 'right'), col('Sales', 180, 'right'), col('Share', 120, 'right')], rows: S.byCategory.map((c) => [c.label, c.qty, peso(c.salesCents), `${c.sharePct}%`]) },
        { heading: 'Products', columns: [col('Product', 330), col('Category', 200), col('Qty sold', 100, 'right'), col('Sales', 130, 'right')], rows: S.byProduct.map((p) => [p.name, p.catLabel, p.qty, peso(p.salesCents)]) },
        { heading: 'By payment and order type', columns: [col('Payment', 200), col('Orders', 80, 'right'), col('Amount', 100, 'right'), col('', 30), col('Order type', 200), col('Orders', 60, 'right'), col('Net', 90, 'right')],
          rows: zip(S.byMethod.map((m) => [m.label, m.orders, peso(m.cents)]), S.byType.map((t) => [t.type, t.orders, peso(t.netCents)])) },
        { heading: 'By hour and weekday', columns: [col('Hour', 120), col('Orders', 80, 'right'), col('Net', 110, 'right'), col('', 30), col('Weekday', 140), col('Orders', 70, 'right'), col('Net', 110, 'right'), col('Avg / day', 100, 'right')],
          rows: zip(S.byHour.map((h) => [hourLabel(h.hour), h.orders, peso(h.netCents)]), S.byWeekday.map((w) => [w.day, w.orders, peso(w.netCents), peso(w.avgCents)])) },
        { heading: 'By staff', columns: [col('Rung up by', 400), col('Orders', 150, 'right'), col('Net sales', 200, 'right')], rows: S.byStaff.map((s) => [s.name, s.orders, peso(s.netCents)]) },
      ],
    };
  },
  cash(C) {
    const T = C.totals;
    const head = ['Date', 'Shifts', 'Opening cash', 'Orders', 'Net sales', 'Cash sales', 'GCash', 'Maya', 'GCash/Maya QR', 'Cash in', 'Cash out', 'Expected cash', 'Counted cash', 'Over / short', 'Voided'];
    const rowOf = (d) => [d.date, d.shifts, num(d.openingCents), d.orders, num(d.netCents), ...M4.map((m) => num(d.byMethod[m] || 0)), num(d.cashInCents), num(d.cashOutCents), num(d.expectedCents), num(d.countedCents), num(d.overShortCents), num(d.voidsCents)];
    return {
      sheets: [
        { name: 'Daily cash summary', freeze: 3, widths: [12, 7, 13, 8, 13, 12, 11, 11, 14, 11, 11, 13, 13, 12, 10],
          rows: [[`Daily cash summary · ${C.range.label}`], [], head, ...C.days.map(rowOf),
            ['TOTAL', T.shifts, num(T.openingCents), T.orders, num(T.netCents), ...M4.map((m) => num(T.byMethod[m])), num(T.cashInCents), num(T.cashOutCents), num(T.expectedCents), num(T.countedCents), num(T.overShortCents), num(T.voidsCents)],
            [], ['Expected cash = opening cash + cash sales + cash in − cash out (closed shifts). Over / short = counted − expected.']], bold: [0, 2, C.days.length + 3] },
        { name: 'Cash out by category', widths: [26, 14], rows: [['Category', 'Cash out'], ...C.cashOutByCategory.map((c) => [c.category, num(c.cents)])] },
        { name: 'Cash in-out entries', freeze: 1, widths: [12, 10, 18, 10, 20, 12, 40], rows: [['Date', 'Time', 'Staff', 'Type', 'Category', 'Amount', 'Note'], ...C.moves.map((m) => [m.date, m.time, m.staffName, m.kind === 'in' ? 'Cash in' : 'Cash out', m.category, num(m.cents), m.note])] },
        shiftSheet(C.shifts),
      ],
      sections: [
        { heading: 'Daily cash summary', columns: [col('Date', 92), col('Shifts', 38, 'right'), col('Opening', 62, 'right'), col('Cash sales', 66, 'right'), col('GCash', 60, 'right'), col('Maya', 56, 'right'), col('QR', 56, 'right'),
          col('Cash in', 56, 'right'), col('Cash out', 58, 'right'), col('Expected', 64, 'right'), col('Counted', 64, 'right'), col('Over/short', 64, 'right')],
          rows: C.days.filter((d) => d.shifts || d.orders || d.cashInCents || d.cashOutCents || C.range.days <= 31).map((d) => [niceDate(d.date), d.shifts, peso(d.openingCents), peso(d.byMethod.cash), peso(d.byMethod.gcash), peso(d.byMethod.paymaya), peso(d.byMethod.qrph),
            peso(d.cashInCents), peso(d.cashOutCents), d.closedShifts ? peso(d.expectedCents) : '-', d.closedShifts ? peso(d.countedCents) : '-', d.closedShifts ? peso(d.overShortCents) : (d.openShifts ? 'open' : '-')]),
          totals: [['TOTAL', T.shifts, peso(T.openingCents), peso(T.byMethod.cash), peso(T.byMethod.gcash), peso(T.byMethod.paymaya), peso(T.byMethod.qrph), peso(T.cashInCents), peso(T.cashOutCents), peso(T.expectedCents), peso(T.countedCents), peso(T.overShortCents)]] },
        { heading: 'Cash out by category', columns: [col('Category', 400), col('Amount', 200, 'right')], rows: C.cashOutByCategory.map((c) => [c.category, peso(c.cents)]) },
        { heading: 'Cash in / out entries', columns: [col('Date', 80), col('Time', 60), col('Staff', 110), col('Type', 60), col('Category', 120), col('Amount', 80, 'right'), col('Note', 260)],
          rows: C.moves.map((m) => [m.date, m.time, m.staffName, m.kind === 'in' ? 'In' : 'Out', m.category, peso(m.cents), m.note]) },
        shiftSection(C.shifts),
      ],
    };
  },
  shifts(S) {
    const T = S.totals;
    return { sheets: [shiftSheet(S.shifts)], sections: [shiftSection(S.shifts, `Shifts (${T.shifts}${T.open ? `, ${T.open} still open` : ''}) · over/short total ${peso(T.overShortCents)}`)] };
  },
  shift(s) {
    const st = s.sales || {}, bm = st.byMethod || {};
    const lines = [['Staff', s.staffName], ['Opened', new Date(s.openedAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })], ['Closed', s.closedAt ? new Date(s.closedAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : 'Still open'],
      ['Closed by', s.closedBy || ''], ['Opening cash', s.openingCents, 1], ['Orders', st.orders ?? 0], ['Items', st.items ?? 0], ['Gross sales', st.grossCents, 1], ['Discounts', st.discountCents, 1], ['Net sales', st.netCents, 1],
      ...M4.map((m) => [`  ${METHODS[m]}`, bm[m] || 0, 1]), ['Cash in', s.cashInCents, 1], ['Cash out', s.cashOutCents, 1], ['EXPECTED CASH', s.expectedCashCents, 1], ['Counted cash', s.countedCents, 1],
      ['OVER / SHORT', s.overShortCents, 1], ['Voided / refunded', st.voids?.cents || 0, 1], ['Note', s.note || '']];
    return {
      sheets: [{ name: 'Shift', widths: [22, 26], rows: [[`Shift report · ${s.staffName}`], [], ...lines.map(([k, v, m]) => [k, m ? num(v) : v])], bold: [0] },
        { name: 'Cash in-out', widths: [10, 10, 20, 12, 40, 18], rows: [['Time', 'Type', 'Category', 'Amount', 'Note', 'Staff'], ...s.moves.map((m) => [new Date(m.at).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' }), m.kind === 'in' ? 'Cash in' : 'Cash out', m.category, num(m.cents), m.note, m.staffName || ''])] }],
      sections: [{ heading: 'Shift', columns: [col('', 260), col('', 200, 'right'), col('', 30), col('', 260), col('', 30)], rows: pairs(lines.map(([k, v, m]) => [k, m ? (v == null ? '-' : peso(v)) : String(v)])) },
        { heading: 'Cash in / out', columns: [col('Time', 80), col('Type', 80), col('Category', 140), col('Amount', 100, 'right'), col('Note', 360)],
          rows: s.moves.map((m) => [new Date(m.at).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' }), m.kind === 'in' ? 'In' : 'Out', m.category, peso(m.cents), m.note]) },
        { heading: '', columns: [col('Counted by: ______________________________', 380), col('Checked by: ______________________________', 380)], rows: [] }],
    };
  },
  expenses(E) {
    const T = E.totals, grp = { operating: 'Operating', purchase: 'Purchase (stock)', personal: 'Personal', cogs: 'Cost adjustment' };
    const kpis = [['Total spent', T.allCents], ['Business expenses', T.businessCents], ['  operating', T.operatingCents], ['  purchases (stock)', T.purchasesCents], ['Personal expenses', T.personalCents],
      ['Cash out (from drawers + shift reports)', T.cashOutCents], ['Recorded expenses (Finance)', T.recordedCents], ['Entries', T.entries, 0]];
    const locs = E.locations;
    return {
      sheets: [
        { name: 'Summary', widths: [40, 16], rows: [[`Expenses and inventory · ${E.range.label}`], [], ...kpis.map(([k, v, m]) => [k, m === 0 ? v : num(v)]), [], ['Personal expenses are tracked here but are not business costs (not in profit).']], bold: [0, 2, 7] },
        { name: 'By category', widths: [40, 18, 14, 16, 14, 8], rows: [['Category', 'Type', 'Recorded', 'Cash out', 'Total', 'Entries'], ...E.byCategory.map((c) => [c.label, grp[c.group] || c.group, num(c.recordedCents), num(c.cashOutCents), num(c.totalCents), c.n]),
          ['TOTAL', '', num(T.recordedCents), num(T.cashOutCents), num(T.allCents), T.entries]], bold: [0, E.byCategory.length + 1] },
        { name: 'All entries', freeze: 1, widths: [12, 22, 34, 12, 16, 40, 12, 18, 16], rows: [['Date', 'Source', 'Category', 'Type', 'Cash out as', 'Description', 'Amount', 'Staff', 'Location'],
          ...E.entries.map((e) => [e.date, e.source, e.label, e.type, e.cashOut || '', e.description, num(e.cents), e.staff, e.location])] },
        { name: 'By day', widths: [12, 14, 14, 14], rows: [['Date', 'Business', 'Personal', 'Cash out'], ...E.byDay.map((d) => [d.date, num(d.businessCents), num(d.personalCents), num(d.cashOutCents)])] },
        { name: 'Product stock moves', freeze: 1, widths: [12, 10, 30, 10, 12, 34, 16], rows: [['Date', 'Time', 'Product', 'Change', 'Stock after', 'Reason', 'Staff'], ...E.productMoves.map((m) => [m.date, m.time, m.item, m.delta, m.after, m.reason, m.staff])] },
        { name: 'Supply stock moves', freeze: 1, widths: [12, 10, 26, 16, 10, 12, 12, 30, 16], rows: [['Date', 'Time', 'Supply', 'Location', 'Change', 'After', 'What', 'Reason', 'Staff'], ...E.supplyMoves.map((m) => [m.date, m.time, m.item, m.location, m.delta, m.after, m.kind, m.reason, m.staff])] },
        { name: 'Stock now', widths: [30, 10, ...locs.map(() => 16)], rows: [['Supply', 'Unit', ...locs], ...E.supplyStock.map((x) => [x.name, x.unit, ...locs.map((l) => x.stock[l] ?? '')]), [], ['Product (stock tracked)', 'Stock'], ...E.productStock.map((p) => [p.name, p.stock])] },
      ],
      sections: [
        { heading: 'Summary', columns: [col('', 260), col('', 200, 'right'), col('', 30), col('', 260), col('', 30)], rows: pairs(kpis.map(([k, v, m]) => [k, m === 0 ? String(v) : peso(v)])) },
        { heading: 'By category', columns: [col('Category', 300), col('Type', 120), col('Recorded', 100, 'right'), col('Cash out', 100, 'right'), col('Total', 120, 'right')],
          rows: E.byCategory.map((c) => [c.label, grp[c.group] || c.group, peso(c.recordedCents), peso(c.cashOutCents), peso(c.totalCents)]), totals: [['TOTAL', '', peso(T.recordedCents), peso(T.cashOutCents), peso(T.allCents)]] },
        { heading: 'All entries', columns: [col('Date', 70), col('Source', 140), col('Category', 150), col('Type', 60), col('Description', 230), col('Amount', 80, 'right'), col('Staff', 80)],
          rows: E.entries.map((e) => [e.date, e.source, e.label, e.type, e.description, peso(e.cents), e.staff]) },
        { heading: 'Supply stock movement', columns: [col('Date', 70), col('Supply', 160), col('Location', 110), col('Change', 70, 'right'), col('After', 70, 'right'), col('Reason', 200), col('Staff', 90)],
          rows: E.supplyMoves.map((m) => [m.date, m.item, m.location, (m.delta > 0 ? '+' : '') + m.delta, m.after ?? '', m.reason, m.staff]) },
        { heading: 'Product stock movement', columns: [col('Date', 70), col('Product', 200), col('Change', 70, 'right'), col('After', 70, 'right'), col('Reason', 260), col('Staff', 100)],
          rows: E.productMoves.map((m) => [m.date, m.item, (m.delta > 0 ? '+' : '') + m.delta, m.after ?? '', m.reason, m.staff]) },
        { heading: 'Supplies now', columns: [col('Supply', 240), col('Unit', 60), ...locs.map((l) => col(l, Math.floor(460 / Math.max(1, locs.length)), 'right'))], rows: E.supplyStock.map((x) => [x.name, x.unit, ...locs.map((l) => x.stock[l] ?? '-')]) },
      ],
    };
  },
  cups(C) {
    const LG = C.ledger.locations, endLabel = C.ledger.endIsNow ? 'End (now)' : 'End';
    const head = ['Cup', 'Start', '+ Received', '+ Moved in', '− Moved out', '− Sold (orders)', '− Used (shift reports)', '− Removed', '± Count fix', endLabel];
    const line = (r) => [r.cup + (r.reusable ? ' (reusable)' : ''), r.start, r.received, r.movedIn, r.movedOut, r.reusable ? `${r.served} served` : r.sold, r.shiftUsed, r.removed, r.countFix, r.end];
    const counts = (d) => d.reports.map((p) => `${p.staff}: ${Object.entries(p.counts).map(([k, v]) => `${k.replace('cup-', '') + (k === 'glass' ? '' : 'oz')} ${v.start ?? '?'}→${v.end ?? '?'}`).join(', ')}`).join(' · ');
    const dayRows = (l) => l.days.flatMap((d) => d.cups.map((r, i) => [i ? '' : d.date, ...line(r), i ? '' : counts(d)]));
    return {
      sheets: [
        ...LG.map((l) => ({ name: l.name.slice(0, 28), freeze: 4, widths: [12, 20, 9, 11, 11, 12, 15, 20, 10, 11, 11, 40],
          rows: [[`Cups · ${l.name} · ${C.range.label}`], ['End = Start + Received + Moved in − Moved out − Sold − Used − Removed ± Count fix. Each day\'s end is the next day\'s start. Glassware is reusable (served, not used up).'], [],
            ['', ...head], ...l.summary.map((r) => ['Whole period', ...line(r)]), [],
            ['Date', ...head, 'Counted on shift reports (start→end)'], ...dayRows(l)], bold: [0, 3, 3 + l.summary.length + 2] })),
        { name: 'Stock now', widths: [18, ...C.locations.map(() => 16), 12], rows: [['Cup', ...C.locations, 'Alert below'], ...C.stock.map((x) => [x.cup + (x.reusable ? ' (reusable)' : ''), ...C.locations.map((l) => x.byLocation[l]), x.lowAt])] },
      ],
      sections: LG.flatMap((l) => [
        { heading: `${l.name} · whole period`, columns: [col('Cup', 110), col('Start', 50, 'right'), col('+ Rec.', 50, 'right'), col('+ In', 45, 'right'), col('− Out', 45, 'right'), col('− Sold', 55, 'right'), col('− Shift', 50, 'right'), col('− Rem.', 45, 'right'), col('± Count', 55, 'right'), col(endLabel, 60, 'right')],
          rows: l.summary.map((r) => line(r)) },
        { heading: `${l.name} · day by day`, columns: [col('Date', 70), col('Cup', 90), col('Start', 45, 'right'), col('+ Rec.', 45, 'right'), col('+ In', 40, 'right'), col('− Out', 40, 'right'), col('− Sold', 50, 'right'), col('− Shift', 45, 'right'), col('− Rem.', 40, 'right'), col('± Count', 50, 'right'), col('End', 45, 'right')],
          rows: l.days.flatMap((d) => d.cups.map((r, i) => [i ? '' : d.date, ...line(r)])) },
      ]),
    };
  },
  times(S) {
    const pk = (p) => (p.peakHour == null ? '' : `${p.peakDay || ''} ${hourLabel(p.peakHour)}`.trim());
    const tops = (t) => t.map((x) => `${x.name} ×${x.qty}`).join(', ');
    return {
      sheets: [
        { name: 'Best sellers', widths: [32, 18, 10, 14, 18], rows: [[`Best and worst sellers · ${S.range.label}`], [], ['Best sellers', 'Category', 'Qty', 'Sales', 'Sells most'], ...S.best.map((p) => [p.name, p.catLabel, p.qty, num(p.salesCents), pk(p)]),
          [], ['Worst sellers', 'Category', 'Qty', 'Sales', 'Note'], ...S.worst.map((p) => [p.name, p.catLabel, p.qty, num(p.salesCents), p.unsold ? 'Not sold in this period' : pk(p)])], bold: [0, 2, S.best.length + 4] },
        { name: 'By hour', widths: [10, 10, 14, 60], rows: [['Hour', 'Orders', 'Sales', 'Top items'], ...S.byHour.map((h) => [h.label, h.orders, num(h.cents), tops(h.top)])] },
        { name: 'By weekday', widths: [12, 8, 10, 14, 12, 14, 60], rows: [['Day', 'Days', 'Orders', 'Sales', 'Avg orders', 'Avg sales', 'Top items'], ...S.byWeekday.map((d) => [d.day, d.times, d.orders, num(d.cents), d.avgOrders, num(d.avgCents), tops(d.top)])] },
        { name: 'Heat map', widths: [12, ...S.hours.map(() => 8)], rows: [['Avg orders', ...S.hours.map(hourLabel)], ...S.heat.map((r) => [r.day, ...r.cells.map((c) => c.avgOrders)])] },
      ],
      sections: [
        { heading: `Busiest and quietest times (average orders per day)`, columns: [col('Busiest', 200), col('Avg orders', 80, 'right'), col('Quietest', 200), col('Avg orders', 80, 'right')],
          rows: Array.from({ length: Math.max(S.busiest.length, S.quietest.length) }, (_, i) => [S.busiest[i]?.label || '', S.busiest[i]?.avgOrders ?? '', S.quietest[i]?.label || '', S.quietest[i]?.avgOrders ?? '']) },
        { heading: 'Best sellers', columns: [col('Item', 230), col('Category', 130), col('Qty', 50, 'right'), col('Sales', 90, 'right'), col('Sells most', 120)], rows: S.best.map((p) => [p.name, p.catLabel, p.qty, peso(p.salesCents), pk(p)]) },
        { heading: 'Worst sellers', columns: [col('Item', 230), col('Category', 130), col('Qty', 50, 'right'), col('Sales', 90, 'right'), col('Note', 120)], rows: S.worst.map((p) => [p.name, p.catLabel, p.qty, peso(p.salesCents), p.unsold ? 'Not sold' : pk(p)]) },
        { heading: 'By hour', columns: [col('Hour', 60), col('Orders', 60, 'right'), col('Sales', 90, 'right'), col('Top items', 410)], rows: S.byHour.map((h) => [h.label, h.orders, peso(h.cents), tops(h.top)]) },
        { heading: 'By weekday', columns: [col('Day', 90), col('Avg orders', 75, 'right'), col('Avg sales', 90, 'right'), col('Top items', 365)], rows: S.byWeekday.map((d) => [d.day, d.avgOrders, peso(d.avgCents), tops(d.top)]) },
      ],
    };
  },
  locations(S) {
    const L = S.locations, m = (k) => METHODS[k] || k;
    const methods = [...new Set(L.flatMap((x) => Object.keys(x.pos.byMethod)))];
    return {
      sheets: [
        { name: 'By location', widths: [20, 14, 10, 14, 12, 14, 12, 14, 14, 12, ...methods.map(() => 12)],
          rows: [[`Sales by location · ${S.range.label}`], [], ['Location', 'Total sales', 'Share %', 'POS + online', 'Orders', 'Shift reports', 'Reports', 'Collected (reports)', 'Over/short (reports)', 'Items sold', ...methods.map((k) => `${m(k)} (POS)`)],
            ...L.map((x) => [x.name, num(x.totalCents), x.sharePct, num(x.pos.salesCents), x.pos.orders, num(x.reports.salesCents), x.reports.count, num(x.reports.collectedCents), num(x.reports.overShortCents), x.items, ...methods.map((k) => num(x.pos.byMethod[k] || 0))]),
            ['TOTAL', num(S.totalCents), 100, num(L.reduce((a, x) => a + x.pos.salesCents, 0)), L.reduce((a, x) => a + x.pos.orders, 0), num(L.reduce((a, x) => a + x.reports.salesCents, 0)), L.reduce((a, x) => a + x.reports.count, 0), '', '', S.items]], bold: [0, 2, L.length + 3] },
        { name: 'By day', widths: [14, ...L.map(() => 16), 14], rows: [['Date', ...L.map((x) => x.name), 'Total'], ...S.days.map((d) => [d.date, ...L.map((x) => num(d.byLocation[x.key])), num(Object.values(d.byLocation).reduce((a, b) => a + b, 0))])] },
        { name: 'Top items', widths: [20, 30, 10, 14], rows: [['Location', 'Item', 'Qty', 'Sales'], ...L.flatMap((x) => x.top.map((t) => [x.name, t.name, t.qty, num(t.salesCents)]))] },
      ],
      sections: [
        { heading: 'By location', columns: [col('Location', 130), col('Total', 80, 'right'), col('Share', 50, 'right'), col('POS + online', 85, 'right'), col('Orders', 50, 'right'), col('Shift reports', 85, 'right'), col('Reports', 55, 'right'), col('Over/short', 70, 'right'), col('Items', 50, 'right')],
          rows: [...L.map((x) => [x.name, peso(x.totalCents), `${x.sharePct}%`, peso(x.pos.salesCents), x.pos.orders, peso(x.reports.salesCents), x.reports.count, x.reports.count ? peso(x.reports.overShortCents) : '-', x.items]),
            ['TOTAL', peso(S.totalCents), '100%', '', '', '', '', '', S.items]] },
        { heading: 'By day', columns: [col('Date', 90), ...L.map((x) => col(x.name, Math.floor(480 / Math.max(1, L.length)), 'right')), col('Total', 90, 'right')],
          rows: S.days.map((d) => [d.date, ...L.map((x) => peso(d.byLocation[x.key])), peso(Object.values(d.byLocation).reduce((a, b) => a + b, 0))]) },
        { heading: 'Top items', columns: [col('Location', 140), col('Item', 240), col('Qty', 60, 'right'), col('Sales', 100, 'right')], rows: L.flatMap((x) => x.top.map((t) => [x.name, t.name, t.qty, peso(t.salesCents)])) },
      ],
    };
  },
  inventory(I, me) {
    const money = me.can('sales'), T = I.totals;
    const stockTxt = (i) => (i.tracked ? String(i.stockLeft) : 'not tracked');
    const status = (i) => (i.soldOut ? 'Sold out' : i.tracked && i.stockLeft <= 0 ? 'Out of stock' : i.low ? 'Low' : '');
    return {
      sheets: [{ name: 'Inventory', freeze: 3, widths: [32, 18, 10, ...(money ? [13] : []), 13, 11, 13, 12],
        rows: [[`Inventory · sold ${I.range.label} · stock left now`], [], ['Product', 'Category', 'Sold', ...(money ? ['Sales'] : []), 'Stock left', 'Added', 'Adjusted', 'Status'],
          ...I.items.map((i) => [i.name, i.catLabel, i.soldQty, ...(money ? [num(i.salesCents)] : []), i.tracked ? i.stockLeft : 'not tracked', i.addedQty || '', i.adjustedQty || '', status(i)]),
          ['TOTAL', '', T.soldQty, ...(money ? [num(T.salesCents)] : [])]], bold: [0, 2, I.items.length + 3] }],
      sections: [{ heading: `Sold ${I.range.label} and stock left now (${T.products} products sold · ${T.low} low · ${T.out} out)`,
        columns: [col('Product', 250), col('Category', 150), col('Sold', 60, 'right'), ...(money ? [col('Sales', 90, 'right')] : []), col('Stock left', 80, 'right'), col('Added', 55, 'right'), col('Adjusted', 60, 'right'), col('Status', 80)],
        rows: I.items.map((i) => [i.name, i.catLabel, i.soldQty, ...(money ? [peso(i.salesCents)] : []), stockTxt(i), i.addedQty || '', i.adjustedQty || '', status(i)]),
        totals: [['TOTAL', '', T.soldQty, ...(money ? [peso(T.salesCents)] : []), '', '', '', '']] }],
    };
  },
};
function shiftSheet(rows) {
  return { name: 'Shifts', freeze: 1, widths: [12, 18, 10, 10, 13, 8, 13, 12, 11, 11, 14, 11, 11, 13, 13, 12, 30],
    rows: [['Date', 'Staff', 'Opened', 'Closed', 'Opening cash', 'Orders', 'Net sales', 'Cash', 'GCash', 'Maya', 'GCash/Maya QR', 'Cash in', 'Cash out', 'Expected cash', 'Counted cash', 'Over / short', 'Note'],
      ...rows.map((s) => [s.date, s.staffName, s.opened, s.closed || 'OPEN', num(s.openingCents), s.orders, num(s.netCents), ...M4.map((m) => num(s.byMethod[m] ?? null)), num(s.cashInCents), num(s.cashOutCents), num(s.expectedCents), num(s.countedCents), num(s.overShortCents), s.note])] };
}
function shiftSection(rows, heading = 'Shifts') {
  return { heading, columns: [col('Date', 84), col('Staff', 110), col('Opened', 56), col('Closed', 56), col('Opening', 64, 'right'), col('Net sales', 74, 'right'), col('Cash in', 58, 'right'), col('Cash out', 60, 'right'), col('Expected', 68, 'right'), col('Counted', 68, 'right'), col('Over/short', 68, 'right')],
    rows: rows.map((s) => [s.date, s.staffName, s.opened, s.closed || 'OPEN', peso(s.openingCents), peso(s.netCents), peso(s.cashInCents), peso(s.cashOutCents), peso(s.expectedCents), peso(s.countedCents), s.closedAt ? peso(s.overShortCents) : 'open']) };
}
const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'} – ${(h + 1) % 12 || 12} ${(h + 1) % 24 < 12 ? 'AM' : 'PM'}`;
/** two label/value lists side by side (PDF summary boxes) */
const pairs = (list) => { const half = Math.ceil(list.length / 2), out = []; for (let i = 0; i < half; i++) out.push([...list[i], '', ...(list[i + half] || ['', '']), '']); return out; };
/** two tables side by side */
const zip = (a, b) => { const n = Math.max(a.length, b.length), wa = a[0]?.length || 3, wb = b[0]?.length || 3, out = []; for (let i = 0; i < n; i++) out.push([...(a[i] || Array(wa).fill('')), '', ...(b[i] || Array(wb).fill(''))]); return out; };
