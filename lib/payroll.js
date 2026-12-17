// Payroll (admins only): daily-rate pay computed from the DTR.
//
// Periods: "1" = 1st–15th (paid on the 15th) · "2" = 16th–end of month (paid on the 30th; the 28th/29th in February).
// Salary rates: each employee has a rate HISTORY: "₱600 per day from Nov 1", "₱16,000 per month from Dec 1"…
// Every day is paid with the rate in force on that day (so a raise in the middle of a period is split correctly).
//   Daily rate    → each day worked earns the daily rate.
//   Weekly rate   → one day = weekly rate ÷ working days per week (set on the rate, usually 6). A full week = the weekly rate.
//   Monthly rate  → a full period (1–15 or 16–end) earns HALF the monthly rate; absences are taken off at one day's worth
//                   = monthly × 12 ÷ (52 × working days a week + 1)   (6 days → ÷ 313, 5 days → ÷ 261: the usual PH factor).
//                   Work on a day off adds one day's worth. Starting / changing rate mid-period is prorated by calendar day.
// Per employee, per period (all money in centavos, rounded to the centavo per line):
//   Days worked   = days with a time-in that don't count as absent (rest-day work counts too)
//   Basic         = from the rates above   [or your own "days worked": ± one day's worth per day]
//   Per minute    = one day's worth ÷ that day's required minutes (10 hours = 600 min)   (for late / undertime)
//   Overtime      = overtime hours × the employee's overtime rate in pesos per hour (set by you; not a % of the daily rate)
//                   [or your own hours / rate / amount for that period]
//   Late          = late minutes × per-minute rate      (if "deduct late" is on)       [or your own amount]
//   Undertime     = undertime minutes × per-minute rate (if "deduct undertime" is on)  [or your own amount]
//   Net           = basic + overtime + additions − late − undertime − deductions (SSS, PhilHealth, Pag-IBIG, cash advance…)
//                   − damages (broken / damaged items: each with its reason)
// "Finalize" freezes the numbers (a snapshot), so later changes to rates, schedules or the DTR don't change a paid payroll.
import { HttpError, clean } from './http.js';
import { addDays } from './time.js';

export const RATE_TYPES = { daily: 'day', weekly: 'week', monthly: 'month', hourly: 'hour' }; // hourly: part-timers, paid for the hours worked
export const PAY_DEFAULTS = { rates: [], deductLate: true, deductUndertime: true };
const D = /^\d{4}-\d{2}-\d{2}$/;
const pesoTxt = (c) => '₱' + (Math.round(c) / 100).toLocaleString('en-PH', { minimumFractionDigits: Math.round(c) % 100 ? 2 : 0, maximumFractionDigits: 2 });
export const rateText = (r) => (r ? `${pesoTxt(r.cents)} per ${RATE_TYPES[r.type]}${r.type === 'hourly' ? ` (OT after ${(r.otAfterMin ?? 360) / 60}h a day)` : r.type === 'daily' ? '' : ` (${r.days}-day week)`}` : 'No rate');

/** Pay settings with the rate history (oldest first). Settings saved before rate histories existed become one daily rate. */
export function payOf(u) {
  const p = u?.pay || {};
  let rates;
  if (Array.isArray(p.rates)) rates = p.rates.filter((r) => r && D.test(r.from) && RATE_TYPES[r.type] && r.cents >= 0);
  else {
    const daily = p.dailyCents || 0;
    const ot = p.otRateCents ?? (daily ? Math.round((daily / 10) * (p.otPct || 125) / 100) : 0);
    rates = daily || ot ? [{ from: '2000-01-01', type: 'daily', cents: daily, otRateCents: ot, days: 6 }] : [];
  }
  rates = rates.map((r) => ({ from: r.from, type: r.type, cents: Math.round(r.cents), otRateCents: Math.round(r.otRateCents || 0), days: Math.min(7, Math.max(1, Math.round(r.days || 6))),
    ...(r.type === 'hourly' ? { otAfterMin: Math.min(960, Math.max(60, Math.round(r.otAfterMin ?? 360))) } : {}) })) // hourly: overtime after 6 hours a day unless set
    .sort((x, y) => x.from.localeCompare(y.from));
  return { rates, deductLate: p.deductLate ?? true, deductUndertime: p.deductUndertime ?? true };
}
/** The rate in force on a date (null before the first one). */
export const rateOn = (pay, date) => { let r = null; for (const x of pay.rates || []) if (x.from <= date) r = x; return r; };
/** One day's worth of a rate, in centavos (not rounded). */
// hourly has no fixed day: 0 here, so late / undertime aren't taken off again (unworked time simply isn't paid)
export const dayWorth = (r) => (!r || r.type === 'hourly' ? 0 : r.type === 'daily' ? r.cents : r.type === 'weekly' ? r.cents / r.days : (r.cents * 12) / (52 * r.days + 1));

export function checkPay(x, cur = PAY_DEFAULTS) {
  const n = { ...PAY_DEFAULTS, ...cur, rates: [...(cur.rates || [])] };
  const err = (m) => { throw new HttpError(400, m); };
  if (Array.isArray(x.rates)) {
    if (x.rates.length > 60) err('Up to 60 rates.');
    const seen = new Set();
    n.rates = x.rates.map((r) => {
      if (!D.test(r?.from || '')) err('Each rate needs a start date.');
      if (seen.has(r.from)) err(`Two rates start on ${r.from}. Keep one.`); seen.add(r.from);
      const type = RATE_TYPES[r.type] ? r.type : err('Choose hourly, daily, weekly or monthly.');
      const cents = Math.round(Number(r.amount) * 100);
      if (!Number.isFinite(cents) || cents <= 0 || cents > 100_000_000) err(`Enter the ${type} rate in pesos (from ${r.from}).`);
      const ot = r.otRate === '' || r.otRate == null ? 0 : Math.round(Number(r.otRate) * 100);
      if (!Number.isFinite(ot) || ot < 0 || ot > 1_000_000) err('Enter the overtime rate in pesos per hour (e.g. 75).');
      const days = type === 'daily' || type === 'hourly' ? 6 : Number(r.days ?? 6);
      if (!Number.isInteger(days) || days < 1 || days > 7) err('Working days per week must be 1 to 7.');
      let otAfterMin;
      if (type === 'hourly') { const h = r.otAfter === '' || r.otAfter == null ? 6 : Number(r.otAfter); if (!Number.isFinite(h) || h < 1 || h > 16) err('Overtime starts after 1 to 16 hours a day.'); otAfterMin = Math.round(h * 60); }
      return { from: r.from, type, cents, otRateCents: ot, days, ...(otAfterMin ? { otAfterMin } : {}) };
    }).sort((a, b) => a.from.localeCompare(b.from));
  } else if (x.dailyRate !== undefined || x.otRate !== undefined) {
    // the simple form (one daily rate): changes the latest rate, or starts the history
    const last = n.rates[n.rates.length - 1] || { from: '2000-01-01', type: 'daily', cents: 0, otRateCents: 0, days: 6 };
    const next = { ...last };
    if (x.dailyRate !== undefined) {
      const v = Math.round(Number(x.dailyRate) * 100);
      if (!Number.isFinite(v) || v < 0 || v > 10_000_000) err('Enter the daily rate in pesos (e.g. 610).');
      next.type = 'daily'; next.cents = v;
    }
    if (x.otRate !== undefined) {
      const v = x.otRate === '' || x.otRate == null ? 0 : Math.round(Number(x.otRate) * 100);
      if (!Number.isFinite(v) || v < 0 || v > 1_000_000) err('Enter the overtime rate in pesos per hour (e.g. 75).');
      next.otRateCents = v;
    }
    n.rates = [...n.rates.slice(0, -1), next].filter((r) => r.cents > 0 || r.otRateCents > 0);
  }
  if (typeof x.deductLate === 'boolean') n.deductLate = x.deductLate;
  if (typeof x.deductUndertime === 'boolean') n.deductUndertime = x.deductUndertime;
  return { rates: n.rates, deductLate: n.deductLate, deductUndertime: n.deductUndertime };
}

/** '2026-11-1' → 1st–15th · '2026-11-2' → 16th–end. */
export function periodOf(id) {
  const m = /^(\d{4})-(\d{2})-([12])$/.exec(String(id || ''));
  if (!m) throw new HttpError(400, 'Choose the payroll period.');
  const [y, mo, half] = [+m[1], +m[2], m[3]];
  if (mo < 1 || mo > 12) throw new HttpError(400, 'Choose the payroll period.');
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate(), pad = (n) => String(n).padStart(2, '0');
  const from = `${y}-${pad(mo)}-${half === '1' ? '01' : '16'}`, to = `${y}-${pad(mo)}-${half === '1' ? '15' : pad(last)}`;
  const payDay = half === '1' ? 15 : Math.min(30, last);
  const monthName = new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-PH', { month: 'long', timeZone: 'UTC' });
  return { id: `${y}-${pad(mo)}-${half}`, from, to, half: +half, payDate: `${y}-${pad(mo)}-${pad(payDay)}`,
    label: `${monthName} ${half === '1' ? 1 : 16}–${half === '1' ? 15 : last}, ${y}`, short: `${half === '1' ? '15th' : '30th'} · ${monthName} ${y}` };
}
/** The period a date belongs to. */
export const periodForDate = (d) => `${d.slice(0, 7)}-${+d.slice(8, 10) <= 15 ? 1 : 2}`;
export const prevPeriod = (id) => { const p = periodOf(id); return periodForDate(addDays(p.from, -1)); };
export const nextPeriod = (id) => { const p = periodOf(id); return periodForDate(addDays(p.to, 1)); };

/** Manual changes for one employee in one period (from the payroll screen). */
export function checkItem(x) {
  const out = {};
  const money = (v, label) => { if (v === '' || v == null) return undefined; const c = Math.round(Number(v) * 100); if (!Number.isFinite(c) || c < 0 || c > 100_000_000) throw new HttpError(400, `Check the ${label}.`); return c; };
  if (x.daysWorked !== undefined && x.daysWorked !== '' && x.daysWorked !== null) { const v = Number(x.daysWorked); if (!(v >= 0 && v <= 31) || Math.round(v * 2) !== v * 2) throw new HttpError(400, 'Days worked must be 0 to 31 (halves allowed).'); out.daysWorked = v; }
  if (x.otHours !== undefined && x.otHours !== '' && x.otHours !== null) { const v = Number(x.otHours); if (!(v >= 0 && v <= 300)) throw new HttpError(400, 'Check the overtime hours.'); out.otMin = Math.round(v * 60); }
  const ot = money(x.otAmount, 'overtime amount'); if (ot !== undefined) out.otCents = ot;
  const otr = money(x.otRate, 'overtime rate'); if (otr !== undefined) out.otRateCents = otr;
  if (x.lateNote !== undefined) out.lateNote = clean(x.lateNote, 80);
  if (x.utNote !== undefined) out.utNote = clean(x.utNote, 80);
  const la = money(x.lateDeduct, 'late deduction'); if (la !== undefined) out.lateCents = la;
  const ut = money(x.undertimeDeduct, 'undertime deduction'); if (ut !== undefined) out.utCents = ut;
  if (x.lines !== undefined) {
    if (!Array.isArray(x.lines) || x.lines.length > 40) throw new HttpError(400, 'Up to 40 lines.');
    out.lines = x.lines.map((l) => {
      const kind = ['add', 'deduct', 'damage'].includes(l?.kind) ? l.kind : 'deduct';
      const label = clean(l?.label, 80);
      if (!label) throw new HttpError(400, kind === 'damage' ? 'Write what was damaged and why (e.g. "Broke 2 glass mugs").' : 'Each item needs a description (e.g. SSS, Cash advance, Allowance).');
      const cents = money(l?.amount, `amount for "${label}"`); if (!cents) throw new HttpError(400, `Enter the amount for "${label}".`);
      return { kind, label, cents };
    });
  }
  if (x.note !== undefined) out.note = clean(x.note, 200);
  return out;
}

const r2 = (n) => Math.round(n); // centavos
/**
 * One employee's pay for the period from their DTR rows (see lib/attendance.js dayRow) + manual changes.
 * ctx.periodDays = calendar days in the period (monthly rates: a day's share of the half-month); ctx.to = last day.
 */
export function computePay(pay, rows, item = {}, ctx = {}) {
  const days = rows.filter((r) => r.status !== 'future');
  // hourly (part-timers): any day with a time-in and a time-out is paid for its hours, even if the schedule calls it absent (e.g. an afternoon shift)
  const isWorked = (r) => r.timeIn && (rateOn(pay, r.date)?.type === 'hourly' ? r.workedMin != null : r.status !== 'absent');
  const worked = days.filter(isWorked);
  const otOf = (r) => { const rt = rateOn(pay, r.date); return rt?.type === 'hourly' ? Math.max(0, (r.workedMin || 0) - (rt.otAfterMin ?? 360)) : r.overtimeMin || 0; };
  const periodDays = ctx.periodDays || 15;
  const per = (r) => { const w = dayWorth(rateOn(pay, r.date)); return w && r.requiredMin ? w / r.requiredMin : 0; }; // centavos per minute that day
  // basic pay, day by day with the rate in force that day
  let basicAuto = 0, absentMonthly = 0, uncovered = 0, hourlyMin = 0;
  const used = new Map(); // rates used in this period
  for (const r of days) {
    const rt = rateOn(pay, r.date);
    if (!rt) { if (isWorked(r)) uncovered++; continue; }
    used.set(rt.from, rt);
    const w = dayWorth(rt);
    if (rt.type === 'hourly') {                           // part-timer: regular hours worked × the hourly rate (overtime is paid below)
      if (isWorked(r)) { const reg = Math.max(0, (r.workedMin || 0) - otOf(r)); hourlyMin += reg; basicAuto += (reg / 60) * rt.cents; } // first 6 h (or the set limit) at the hourly rate
    } else if (rt.type === 'monthly') {
      basicAuto += rt.cents / 2 / periodDays;              // this day's share of the half-month
      if (r.status === 'absent') { basicAuto -= w; absentMonthly++; }
      else if (r.rest && isWorked(r)) basicAuto += w;     // worked on a day off
    } else if (isWorked(r)) basicAuto += w;
  }
  basicAuto = Math.max(0, basicAuto);
  const lastDay = days.length ? days[days.length - 1].date : ctx.to || '9999-12-31';
  const latest = rateOn(pay, lastDay) || pay.rates?.[pay.rates.length - 1] || null;
  const auto = {
    daysWorked: worked.length,
    otMin: worked.reduce((a, r) => a + otOf(r), 0),
    lateMin: worked.reduce((a, r) => a + (r.lateMin || 0), 0),
    utMin: worked.reduce((a, r) => a + (r.undertimeMin || 0), 0),
    basicCents: r2(basicAuto),
  };
  const otRateOn = (rt) => (!rt ? 0 : rt.otRateCents || (rt.type === 'hourly' ? rt.cents : 0)); // hourly without an OT rate: overtime at the normal hourly rate
  auto.otCents = r2(worked.reduce((a, r) => a + (otOf(r) / 60) * otRateOn(rateOn(pay, r.date)), 0));
  auto.lateCents = pay.deductLate ? r2(worked.reduce((a, r) => a + (r.lateMin || 0) * per(r), 0)) : 0;
  auto.utCents = pay.deductUndertime ? r2(worked.reduce((a, r) => a + (r.undertimeMin || 0) * per(r), 0)) : 0;
  const daysWorked = item.daysWorked ?? auto.daysWorked;
  const dayCents = dayWorth(latest);
  const basicCents = Math.max(0, r2(basicAuto + (daysWorked - auto.daysWorked) * dayCents)); // your own "days worked": ± one day's worth each
  const otMin = item.otMin ?? auto.otMin, otRateCents = item.otRateCents ?? otRateOn(latest);
  const otCents = item.otCents ?? (item.otMin != null || item.otRateCents != null ? r2((otMin / 60) * otRateCents) : auto.otCents);
  const lateCents = item.lateCents ?? auto.lateCents, utCents = item.utCents ?? auto.utCents;
  const lines = item.lines || [];
  const addCents = lines.filter((l) => l.kind === 'add').reduce((a, l) => a + l.cents, 0);
  const sd = (ctx.sd || []).map((s) => ({ date: s.date, code: s.code, cents: s.cents, what: s.what || '' })); // salary deductions: POS purchases charged to this employee
  const sdCents = sd.reduce((a, s) => a + s.cents, 0);
  const dedCents = lines.filter((l) => l.kind === 'deduct').reduce((a, l) => a + l.cents, 0) + sdCents;
  const damageCents = lines.filter((l) => l.kind === 'damage').reduce((a, l) => a + l.cents, 0);
  const grossCents = basicCents + otCents + addCents;
  const totalDeductCents = lateCents + utCents + dedCents + damageCents;
  const lateNote = item.lateNote || (lateCents ? (item.lateCents != null ? 'Set by admin' : `${auto.lateMin} min late`) : '');
  const utNote = item.utNote || (utCents ? (item.utCents != null ? 'Set by admin' : `${auto.utMin} min short`) : '');
  // how basic pay was worked out, in words (payroll screen + payslip)
  const usedRates = [...used.values()];
  let basicNote;
  if (!latest) basicNote = 'No salary rate set';
  else if (usedRates.length > 1) basicNote = `Rate changed this period: ${usedRates.map((r) => `${rateText(r)} from ${r.from.slice(5).replace('-', '/')}`).join(' → ')}`;
  else if (latest.type === 'hourly') basicNote = `${Math.floor(hourlyMin / 60)}h ${String(Math.round(hourlyMin % 60)).padStart(2, '0')}m × ${pesoTxt(latest.cents)}/hour`;
  else if (latest.type === 'monthly') basicNote = `Half of ${pesoTxt(latest.cents)}/month${days.length < periodDays ? ` (${days.length} of ${periodDays} days)` : ''}${absentMonthly ? ` − ${absentMonthly} absent day(s) × ${pesoTxt(dayCents)}` : ''}`;
  else basicNote = `${daysWorked} day(s) × ${pesoTxt(dayCents)}${latest.type === 'weekly' ? ` (${pesoTxt(latest.cents)}/week ÷ ${latest.days} days)` : ''}`;
  if (item.daysWorked != null && item.daysWorked !== auto.daysWorked) basicNote += ` · days worked set to ${daysWorked}`;
  const flags = [];
  if (!(pay.rates || []).length) flags.push('No salary rate set');
  else if (uncovered) flags.push(`${uncovered} day(s) worked before the first rate starts (${pay.rates[0].from}), not paid`);
  if (latest?.type === 'hourly' && item.daysWorked != null) flags.push('Hourly rate: "days worked" doesn\'t change the pay. Use an addition or deduction instead.');
  if (otMin > 0 && !otRateCents && item.otCents == null) flags.push('Overtime worked but no overtime rate (₱/hour) set');
  const nto = days.filter((r) => r.status === 'no_timeout').length; if (nto) flags.push(`${nto} day(s) with no time-out (hours not counted)`);
  const outside = days.filter((r) => r.inOutside || r.outOutside).length; if (outside) flags.push(`${outside} time-in/out outside the shop area`);
  if (grossCents - totalDeductCents < 0) flags.push(`Deductions (${pesoTxt(totalDeductCents)}) are more than the pay (${pesoTxt(grossCents)}): net pay is negative. Carry part of it to the next payroll.`);
  return {
    rate: latest, rateText: rateText(latest), dailyCents: r2(dayCents), basicNote, hourlyMin,
    otRateCents, deductLate: pay.deductLate, deductUndertime: pay.deductUndertime, damageCents, lateNote, utNote,
    daysWorked, absentDays: days.filter((r) => r.status === 'absent' && !isWorked(r) && rateOn(pay, r.date)?.type !== 'hourly').length, restDays: days.filter((r) => r.status === 'rest').length, // part-timers have no fixed days
    lateDays: worked.filter((r) => r.lateMin > 0).length, lateMin: auto.lateMin, utMin: auto.utMin, otMin, workedMin: worked.reduce((a, r) => a + (r.workedMin || 0), 0),
    basicCents, otCents, lateCents, utCents, addCents, dedCents, sd, sdCents, grossCents, totalDeductCents, netCents: grossCents - totalDeductCents,
    lines, note: item.note || '', auto: { ...auto, otRateCents: latest?.otRateCents || 0 }, edited: Object.keys(item).filter((k) => !['lines', 'note', 'lateNote', 'utNote'].includes(k)), flags,
  };
}
