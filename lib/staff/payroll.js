import { body, HttpError } from '../http.js';
import { sql, getSettings, audit } from '../db.js';
import { requireStaff } from '../auth.js';
import { businessDate, TZ, DAY_START_HOUR } from '../time.js';
import { scheduleFor, summarize, hm } from '../attendance.js';
import { payOf, checkPay, periodOf, periodForDate, checkItem, computePay } from '../payroll.js';
import { resolverFrom, rowsFor } from './dtr.js';
import { schedulesQuery, assignmentsQuery, overridesQuery } from '../schedules.js';
import { xlsx, pdf } from '../reportfiles.js';
import { payslipPdf } from '../payslip.js';
import { sendOne, mailReady, testSenderOnly, renderEmail } from '../mailer.js';
import { baseUrl } from '../paymongo.js';

// /api/staff/payroll   (permission: payroll: confidential, admins only by default)
//   GET  ?rates=1                                 everyone's pay settings
//   PUT  {rates: {userId, rates: [{from, type: daily|weekly|monthly, amount, otRate, days}], deductLate, deductUndertime}}
//        (the old simple form {dailyRate, otRate} still works: it changes the latest rate)
//   GET  ?list=1                                  payroll periods made so far
//   GET  ?period=YYYY-MM-1|2                      that period: every employee's breakdown (live from the DTR unless finalized)
//   GET  ?period=…&format=xlsx|pdf[&user=ID][&inline=1]   summary, or one employee's payslip (inline = open to print)
//   PUT  {period, userId, item: {daysWorked?, otHours?, otRate?, otAmount?, lateDeduct?, lateNote?, undertimeDeduct?, utNote?, lines?: [{kind: add|deduct|damage, label, amount}], note?}}
//   POST {period, action: 'finalize' | 'reopen'}
//   POST {period, action: 'email', users?: [ids]}   email each employee their own payslip PDF (finalized payrolls only)
const peso = (c) => '₱' + (c / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const people = async (cfg) => (await sql`SELECT * FROM users WHERE NOT deleted ORDER BY name`).filter((u) => (u.active && scheduleFor(cfg, u).track) || payOf(u).rates.length > 0);
const who = (u) => ({ id: u.id, name: u.name, username: u.username, role: u.role, active: u.active });

async function build(cfg, periodId) {
  const p = periodOf(periodId), today = businessDate();
  const to = p.to < today ? p.to : today;
  const periodDays = Math.round((Date.parse(p.to) - Date.parse(p.from)) / 864e5) + 1; // monthly rates: a day's share of the half-month
  // everything read at the same time (one trip to the database)
  const [[run], all, scheds, asg, ovr, recs] = await Promise.all([sql`SELECT * FROM payroll_runs WHERE period = ${p.id}`, sql`SELECT * FROM users WHERE NOT deleted ORDER BY name`,
    schedulesQuery(), assignmentsQuery(null), overridesQuery(null), p.from <= today ? sql`SELECT * FROM attendance WHERE work_date >= ${p.from} AND work_date <= ${to}` : []]);
  if (run?.status === 'final' && run.snapshot) return { ...run.snapshot, period: p, status: 'final', finalizedAt: run.finalized_at };
  const ps = all.filter((u) => (u.active && scheduleFor(cfg, u).track) || payOf(u).rates.length > 0);
  const R = await resolverFrom(cfg, scheds, asg, ovr, null);
  const items = run?.items || {};
  // salary deductions (SD) rung up on the POS in this period, by the business day they were bought
  const sdRows = await sql`SELECT code, total_cents, sd_user_id, items, ((created_at AT TIME ZONE ${TZ}) - make_interval(hours => ${DAY_START_HOUR}))::date::text AS day
    FROM orders WHERE sd_user_id IS NOT NULL AND status <> 'cancelled'
      AND ((created_at AT TIME ZONE ${TZ}) - make_interval(hours => ${DAY_START_HOUR}))::date BETWEEN ${p.from}::date AND ${p.to}::date ORDER BY created_at`;
  const sdBy = {};
  for (const r of sdRows) (sdBy[r.sd_user_id] ||= []).push({ date: r.day, code: r.code, cents: r.total_cents,
    what: (r.items || []).map((i) => `${i.qty} × ${i.name}`).join(', ').slice(0, 120) });
  const employees = ps.concat(all.filter((u) => sdBy[u.id] && !ps.includes(u))).map((u) => {
    const rows = p.from <= today ? rowsFor(u, R, recs, p.from, to, new Date()) : [];
    return { user: who(u), dtr: summarize(rows), calc: computePay(payOf(u), rows, items[u.id] || {}, { periodDays, to: p.to, sd: sdBy[u.id] || [] }) };
  }).filter((e) => e.user.active || e.calc.daysWorked > 0 || e.calc.sdCents > 0);
  const totals = employees.reduce((t, e) => {
    for (const k of ['basicCents', 'otCents', 'addCents', 'lateCents', 'utCents', 'dedCents', 'sdCents', 'damageCents', 'grossCents', 'totalDeductCents', 'netCents']) t[k] = (t[k] || 0) + (e.calc[k] || 0);
    t.daysWorked = (t.daysWorked || 0) + e.calc.daysWorked; t.otMin = (t.otMin || 0) + e.calc.otMin; return t;
  }, {});
  return { period: p, status: run?.status || 'new', complete: p.to <= today, today, employees, totals };
}

export async function payroll(req, res) {
  const [me, s] = await Promise.all([requireStaff(req, 'payroll'), getSettings()]);
  const cfg = s.attendance;
  if (req.method === 'GET') {
    if (req.query.rates) {
      const ps = await people(cfg);
      return res.status(200).json({ employees: ps.map((u) => ({ user: who(u), pay: payOf(u) })) });
    }
    if (req.query.list) {
      const runs = await sql`SELECT period, status, finalized_at, updated_at FROM payroll_runs ORDER BY period DESC LIMIT 48`;
      return res.status(200).json({ current: periodForDate(businessDate()), runs: runs.map((r) => ({ ...periodOf(r.period), status: r.status, finalizedAt: r.finalized_at, updatedAt: r.updated_at })) });
    }
    const data = await build(cfg, String(req.query.period || ''));
    if (req.query.format) {
      const one = req.query.user ? data.employees.find((e) => e.user.id === String(req.query.user)) : null;
      if (req.query.user && !one) throw new HttpError(404, 'That employee is not in this payroll.');
      await audit(me, 'payroll.export', `${data.period.id}${one ? ' · payslip ' + one.user.name : ' · summary'}`, { format: req.query.format });
      return sendFile(res, String(req.query.format), data, one, req.query.inline === '1');
    }
    return res.status(200).json(await view(data));
  }
  const b = body(req);
  if (req.method === 'PUT' && b.rates) {
    const [u] = await sql`SELECT * FROM users WHERE id = ${String(b.rates.userId || '')} AND NOT deleted`;
    if (!u) throw new HttpError(404, 'Employee not found.');
    const next = checkPay(b.rates, payOf(u));
    await sql`UPDATE users SET pay = ${JSON.stringify(next)}::jsonb WHERE id = ${u.id}`;
    await audit(me, 'payroll.rate', u.name); // amounts stay out of the Activity log (it's confidential)
    return res.status(200).json({ ok: true, pay: next });
  }
  const p = periodOf(b.period);
  const [run] = await sql`SELECT * FROM payroll_runs WHERE period = ${p.id}`;
  if (req.method === 'PUT') {
    if (run?.status === 'final') throw new HttpError(409, 'This payroll is finalized. Reopen it to make changes.');
    const [u] = await sql`SELECT id, name FROM users WHERE id = ${String(b.userId || '')}`;
    if (!u) throw new HttpError(404, 'Employee not found.');
    const item = b.clear ? null : checkItem(b.item || {});
    await sql`INSERT INTO payroll_runs (period, period_from, period_to, items, created_by) VALUES (${p.id}, ${p.from}, ${p.to}, ${JSON.stringify(item ? { [u.id]: item } : {})}::jsonb, ${me.id})
      ON CONFLICT (period) DO UPDATE SET items = CASE WHEN ${!item}::boolean THEN payroll_runs.items - ${u.id}::text ELSE payroll_runs.items || ${JSON.stringify(item ? { [u.id]: item } : {})}::jsonb END, updated_at = now()`;
    await audit(me, 'payroll.edit', `${p.id} · ${u.name}`);
    return res.status(200).json(await view(await build(cfg, p.id)));
  }
  if (b.action === 'finalize') {
    if (run?.status === 'final') throw new HttpError(409, 'Already finalized.');
    const data = await build(cfg, p.id);
    if (!data.complete) throw new HttpError(409, `This period isn't over yet (it ends ${p.to}). Finalize on or after the ${p.half === 1 ? '15th' : 'last day'}.`);
    if (!data.employees.length) throw new HttpError(409, 'There is nobody in this payroll.');
    const snap = { employees: data.employees, totals: data.totals, complete: true };
    await sql`INSERT INTO payroll_runs (period, period_from, period_to, status, snapshot, created_by, finalized_by, finalized_at) VALUES (${p.id}, ${p.from}, ${p.to}, 'final', ${JSON.stringify(snap)}::jsonb, ${me.id}, ${me.id}, now())
      ON CONFLICT (period) DO UPDATE SET status = 'final', snapshot = EXCLUDED.snapshot, finalized_by = ${me.id}, finalized_at = now(), updated_at = now()`;
    await audit(me, 'payroll.finalize', p.id, { people: data.employees.length });
    return res.status(200).json(await view(await build(cfg, p.id)));
  }
  if (b.action === 'reopen') {
    if (run?.status !== 'final') throw new HttpError(409, 'This payroll is not finalized.');
    await sql`UPDATE payroll_runs SET status = 'draft', snapshot = NULL, finalized_by = NULL, finalized_at = NULL, updated_at = now() WHERE period = ${p.id}`;
    await audit(me, 'payroll.reopen', p.id);
    return res.status(200).json(await view(await build(cfg, p.id)));
  }
  if (b.action === 'email') {
    const data = await build(cfg, p.id);
    if (data.status !== 'final') throw new HttpError(409, 'Finalize this payroll first, so everyone gets their final payslip.');
    if (!mailReady()) throw new HttpError(409, "Email isn't set up yet. Add RESEND_API_KEY in Vercel.");
    if (testSenderOnly()) throw new HttpError(409, 'Set NEWS_FROM in Vercel to your own domain first (Resend\'s test sender only reaches your own inbox).');
    const only = Array.isArray(b.users) ? new Set(b.users.map(String)) : null;
    if (only && !only.size) throw new HttpError(400, 'Pick at least one employee.');
    const list = data.employees.filter((e) => !only || only.has(e.user.id));
    const addr = new Map((await sql`SELECT id, email FROM users WHERE email IS NOT NULL`).map((u) => [u.id, u.email]));
    let sent = 0, failed = 0, lastError = '';
    const skipped = [];
    for (const e of list) { // one at a time: each person gets only their own payslip
      const to = addr.get(e.user.id);
      if (!to) { skipped.push(e.user.name); continue; }
      try {
        await sendOne({ to, ...(await slipMail(data.period, e, baseUrl(req))), attachments: [{ filename: `Payslip_${e.user.username}_${data.period.id}.pdf`, content: slipPdf(data, e) }] });
        await sql`INSERT INTO payslip_sends (period, user_id, email, sent_by) VALUES (${p.id}, ${e.user.id}, ${to}, ${me.id})
          ON CONFLICT (period, user_id) DO UPDATE SET email = EXCLUDED.email, sent_at = now(), error = NULL, sent_by = EXCLUDED.sent_by`;
        sent++;
      } catch (err) {
        failed++; lastError = err.message;
        await sql`INSERT INTO payslip_sends (period, user_id, email, error, sent_by) VALUES (${p.id}, ${e.user.id}, ${to}, ${String(err.message).slice(0, 300)}, ${me.id})
          ON CONFLICT (period, user_id) DO UPDATE SET email = EXCLUDED.email, sent_at = now(), error = EXCLUDED.error, sent_by = EXCLUDED.sent_by`;
      }
    }
    await audit(me, 'payroll.email', p.id, { sent, failed, ...(skipped.length ? { noEmail: skipped.length } : {}) });
    return res.status(200).json({ sent, failed, skipped, error: lastError, payroll: await view(data) });
  }
  throw new HttpError(400, 'Unknown payroll action.');
}

/** Who has an email address, and whose payslip for this period was emailed (shown in Payroll). */
async function view(data) {
  const [users, sends] = await Promise.all([sql`SELECT id, email FROM users WHERE NOT deleted AND email IS NOT NULL`, sql`SELECT * FROM payslip_sends WHERE period = ${data.period.id}`]);
  return { ...data, mail: { ready: mailReady() && !testSenderOnly(), emails: Object.fromEntries(users.map((u) => [u.id, u.email])),
    sent: Object.fromEntries(sends.map((r) => [r.user_id, { email: r.email, at: r.sent_at, error: r.error }])) } };
}

/** The email around a payslip (same look as the shop's other emails). No amounts in the email itself, only in the attached PDF. */
async function slipMail(P, e, base) {
  const first = e.user.name.split(/\s+/)[0];
  const blocks = [
    { type: 'title', text: 'Your payslip is here' },
    { type: 'text', text: `Hi ${first},\n\nYour payslip for ${P.label} (pay date ${P.payDate}) is attached as a PDF. Open it to see your hours, earnings and deductions.` },
    { type: 'text', text: 'If something looks wrong, please talk to the owner. This email is only for you.' },
  ];
  const html = await renderEmail({ subject: 'Your payslip', preheader: `${P.label} · attached as a PDF`, blocks }, { base, staff: true, look: { products: new Map(), promos: new Map() } });
  const text = `Hi ${first},\n\nYour payslip for ${P.label} (pay date ${P.payDate}) is attached as a PDF.\nIf something looks wrong, please talk to the owner.\n\n— Demetria's Diner`;
  return { subject: `Your payslip · ${P.label}`, html, text };
}

const ROLE_LABELS = { admin: 'Admin', manager: 'Manager', cashier: 'Cashier', barista: 'Barista', employee: 'Employee' };
/** One employee's designed payslip PDF (download and email use the same one). */
function slipPdf(data, one) {
  const status = data.status === 'final' ? 'FINALIZED' : 'DRAFT (not finalized)';
  return payslipPdf({ period: data.period, final: data.status === 'final', status, user: one.user, roleLabel: ROLE_LABELS[one.user.role] || '', calc: one.calc,
    generatedAt: new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }) });
}

// ---------------------------------------------------------------- files
function sendFile(res, format, data, one, inline) {
  const P = data.period, num = (c) => Math.round(c) / 100, hrs = (m) => Math.round((m / 60) * 100) / 100;
  const status = data.status === 'final' ? 'FINALIZED' : 'DRAFT (not finalized)';
  const name = one ? `Payslip_${one.user.username}_${P.id}` : `Payroll_${P.id}`;
  const disp = (ext) => `${inline ? 'inline' : 'attachment'}; filename="${name}.${ext}"`;
  if (format === 'xlsx') {
    const sheets = one ? [payslipSheet(P, one, status)] : [
      { name: 'Payroll summary', freeze: 4, bold: [0, 3, 4 + data.employees.length],
        widths: [24, 12, 30, 14, 10, 12, 12, 12, 12, 12, 14, 12, 14, 14, 14],
        rows: [[`Payroll · ${P.label} · pay date ${P.payDate}`], [status], [],
          ['Employee', 'Days worked', 'Rate', 'Basic pay', 'OT hours', 'OT rate / hour', 'OT pay', 'Additions', 'Late', 'Undertime', 'Deductions', 'Damages', 'Total deductions', 'Gross pay', 'NET PAY'],
          ...data.employees.map(({ user, calc: c }) => [user.name, c.daysWorked, c.rateText || '', num(c.basicCents), hrs(c.otMin), num(c.otRateCents || 0), num(c.otCents), num(c.addCents), num(c.lateCents), num(c.utCents), num(c.dedCents), num(c.damageCents || 0), num(c.totalDeductCents), num(c.grossCents), num(c.netCents)]),
          ['TOTAL', data.totals.daysWorked || 0, null, num(data.totals.basicCents || 0), hrs(data.totals.otMin || 0), null, num(data.totals.otCents || 0), num(data.totals.addCents || 0), num(data.totals.lateCents || 0), num(data.totals.utCents || 0), num(data.totals.dedCents || 0), num(data.totals.damageCents || 0), num(data.totals.totalDeductCents || 0), num(data.totals.grossCents || 0), num(data.totals.netCents || 0)]] },
      ...data.employees.map((e) => payslipSheet(P, e, status)),
    ];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', disp('xlsx'));
    return res.status(200).send(xlsx(sheets));
  }
  if (format === 'pdf' && one) { // one employee: the designed payslip (logo, net pay up front, earnings | deductions)
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', disp('pdf'));
    return res.status(200).send(slipPdf(data, one));
  }
  if (format === 'pdf') {
    const sections = one ? payslipSections(one) : [{
      heading: `Summary (${data.employees.length} employee${data.employees.length === 1 ? '' : 's'})`,
      columns: [{ label: 'Employee', w: 104 }, { label: 'Days', w: 30, align: 'right' }, { label: 'Rate', w: 70, align: 'right' }, { label: 'Basic', w: 62, align: 'right' }, { label: 'OT hrs', w: 38, align: 'right' }, { label: 'OT /hr', w: 48, align: 'right' },
        { label: 'OT pay', w: 56, align: 'right' }, { label: 'Additions', w: 56, align: 'right' }, { label: 'Late+UT', w: 54, align: 'right' }, { label: 'Deductions', w: 60, align: 'right' }, { label: 'Damages', w: 56, align: 'right' }, { label: 'NET PAY', w: 70, align: 'right' }],
      rows: data.employees.map(({ user, calc: c }) => [user.name, c.daysWorked, shortRate(c), peso(c.basicCents), hrs(c.otMin), peso(c.otRateCents || 0), peso(c.otCents), peso(c.addCents), peso(c.lateCents + c.utCents), peso(c.dedCents), peso(c.damageCents || 0), peso(c.netCents)]),
      totals: [['TOTAL', data.totals.daysWorked || 0, '', peso(data.totals.basicCents || 0), hrs(data.totals.otMin || 0), '', peso(data.totals.otCents || 0), peso(data.totals.addCents || 0), peso((data.totals.lateCents || 0) + (data.totals.utCents || 0)), peso(data.totals.dedCents || 0), peso(data.totals.damageCents || 0), peso(data.totals.netCents || 0)]],
    }];
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', disp('pdf'));
    return res.status(200).send(pdf({ title: `Demetria's Diner · ${one ? `Payslip: ${one.user.name}` : 'Payroll summary'}`, subtitle: `${P.label} · pay date ${P.payDate} · ${status}`, sections }));
  }
  throw new HttpError(400, 'Choose Excel or PDF.');
}
const shortRate = (c) => (c.rate ? `${peso(c.rate.cents)}/${{ daily: 'day', weekly: 'wk', monthly: 'mo', hourly: 'hr' }[c.rate.type]}` : '-');
function payslipSheet(P, { user, dtr, calc: c }, status) {
  const n = (x) => Math.round(x) / 100, hrs = (m) => Math.round((m / 60) * 100) / 100;
  const rows = [[`Payslip · ${user.name} (${user.username})`], [`${P.label} · pay date ${P.payDate}`], [status], [],
      ['Salary rate', c.rateText || '', ''], [], ['ATTENDANCE', '', ''], ['Days worked', c.daysWorked, ''], ['Absent', c.absentDays, ''], ['Rest days', c.restDays, ''], ['Late', `${c.lateDays} day(s)`, `${c.lateMin} min`], ['Undertime', hm(c.utMin), ''], ['Overtime', hm(c.otMin), ''], ['Hours worked', hm(c.workedMin), ''], [],
      ['EARNINGS', 'Amount', 'Details'], ['Basic pay', n(c.basicCents), c.basicNote || `${c.daysWorked} day(s) × ₱${n(c.dailyCents)}`], ['Overtime pay', n(c.otCents), `${hrs(c.otMin)} h × ₱${n(c.otRateCents || 0)}/hour`],
      ...c.lines.filter((l) => l.kind === 'add').map((l) => [l.label, n(l.cents), 'Adjustment']), ['Gross pay', n(c.grossCents), ''], [], [],
      ['DEDUCTIONS', 'Amount', 'Reason'], ['Late', n(c.lateCents), c.lateNote || (c.deductLate ? '' : 'not deducted')], ['Undertime', n(c.utCents), c.utNote || (c.deductUndertime ? '' : 'not deducted')],
      ...c.lines.filter((l) => l.kind === 'deduct').map((l) => ['Deduction', n(l.cents), l.label]),
      ...c.lines.filter((l) => l.kind === 'damage').map((l) => ['Damages', n(l.cents), l.label]), ['Total deductions', n(c.totalDeductCents), ''], [],
      ['NET PAY', n(c.netCents), c.note || ''], ...(c.flags.length ? [[], ['Notes', c.flags.join('; '), '']] : [])];
  const heads = ['ATTENDANCE', 'EARNINGS', 'DEDUCTIONS', 'NET PAY', 'Salary rate'];
  return { name: user.name.slice(0, 31), freeze: 0, widths: [34, 18, 52], rows, bold: rows.map((r, i) => (i === 0 || heads.includes(r[0]) ? i : -1)).filter((i) => i >= 0) };
}
function payslipSections({ user, calc: c }) {
  const cols = [{ label: 'Item', w: 260 }, { label: 'Details', w: 260 }, { label: 'Amount', w: 140, align: 'right' }];
  return [
    { heading: `${user.name} (@${user.username}) · ${c.rateText || 'no rate'}`, columns: [{ label: 'Days worked', w: 110, align: 'right' }, { label: 'Absent', w: 90, align: 'right' }, { label: 'Late', w: 120, align: 'right' }, { label: 'Undertime', w: 110, align: 'right' }, { label: 'Overtime', w: 110, align: 'right' }, { label: 'Hours worked', w: 120, align: 'right' }],
      rows: [[c.daysWorked, c.absentDays, `${c.lateDays} day(s) · ${c.lateMin} min`, hm(c.utMin), hm(c.otMin), hm(c.workedMin)]] },
    { heading: 'Earnings', columns: cols, rows: [['Basic pay', c.basicNote || `${c.daysWorked} day(s) × ${peso(c.dailyCents)}`, peso(c.basicCents)], ['Overtime pay', `${hm(c.otMin)} × ${peso(c.otRateCents || 0)} per hour`, peso(c.otCents)],
      ...c.lines.filter((l) => l.kind === 'add').map((l) => [l.label, 'Adjustment', peso(l.cents)])], totals: [['Gross pay', '', peso(c.grossCents)]] },
    { heading: 'Deductions', columns: [{ label: 'Item', w: 160 }, { label: 'Reason', w: 360 }, { label: 'Amount', w: 140, align: 'right' }], rows: [['Late', c.lateNote || (c.deductLate ? '' : 'not deducted'), peso(c.lateCents)], ['Undertime', c.utNote || (c.deductUndertime ? '' : 'not deducted'), peso(c.utCents)],
      ...c.lines.filter((l) => l.kind === 'deduct').map((l) => ['Deduction', l.label, peso(l.cents)]),
      ...c.lines.filter((l) => l.kind === 'damage').map((l) => ['Damages', l.label, peso(l.cents)])], totals: [['Total deductions', '', peso(c.totalDeductCents)]] },
    { heading: '', columns: cols.map((x) => ({ ...x, label: '' })), rows: [], totals: [['NET PAY', c.note || '', peso(c.netCents)]] },
    ...(c.flags.length ? [{ heading: 'Notes', columns: [{ label: '', w: 660 }], rows: c.flags.map((f) => [f]) }] : []),
    { heading: '', columns: [{ label: 'Received by: ______________________________', w: 330 }, { label: 'Date: ________________', w: 330 }], rows: [] },
  ];
}
