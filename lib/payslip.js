// A one-page payslip PDF (A4 portrait): brand header with the Demetria's logo, net pay up front,
// attendance at a glance, earnings and deductions side by side, signatures. Built with the standard
// Helvetica fonts (no font files to ship); the peso sign is drawn by hand since those fonts don't have it.

const PW = 595, PH = 842, M = 40;
const GREEN = [6 / 255, 107 / 255, 35 / 255], INK = [0.09, 0.1, 0.09], MUTED = [0.42, 0.44, 0.41], LINE = [0.86, 0.87, 0.84];
const CREAM = [1, 0.976, 0.91], MINT = [0.918, 0.953, 0.925], AMBER = [0.89, 0.6, 0.2], RED = [0.72, 0.2, 0.17], WHITE = [1, 1, 1];

// Helvetica widths (per 1000 em) for the characters we use; good enough for alignment.
const WR = { ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '?': 556, '@': 1015, _: 556,
  0: 556, 1: 556, 2: 556, 3: 556, 4: 556, 5: 556, 6: 556, 7: 556, 8: 556, 9: 556,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500 };
const WB = { ...WR, ' ': 278, i: 278, j: 278, l: 278, f: 333, t: 333, r: 389, a: 556, c: 556, k: 556, s: 556, v: 556, x: 556, y: 556, z: 500, I: 278, ':': 333, '-': 333 };
const latin = (s) => String(s ?? '').replace(/₱\s?/g, 'PHP ').replace(/[–—−]/g, '-').replace(/[·•]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/→/g, '->').replace(/×/g, 'x').replace(/[^\x20-\x7e\xa0-\xff]/g, '');
const esc = (s) => latin(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const tw = (s, size, bold, track = 0) => [...latin(s)].reduce((a, c) => a + ((bold ? WB : WR)[c] || 556) + track * 1000 / size, 0) * size / 1000;
const fit = (s, size, w, bold) => { let t = latin(s); if (tw(t, size, bold) <= w) return t; while (t && tw(t + '...', size, bold) > w) t = t.slice(0, -1); return t + '...'; };
const money = (c) => { const v = Math.abs(Math.round(c || 0)) / 100; return (c < 0 ? '-' : '') + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const hm = (m) => { m = Math.round(m || 0); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const f = (n) => Number(n).toFixed(2);

/**
 * d: { period: { label, payDate }, status ('Final' | 'Draft…'), final (bool), user: { name, username }, roleLabel?, calc (computePay result), generatedAt }
 */
export function payslipPdf(d) {
  const o = [], c = d.calc;
  const fill = (rgb) => o.push(`${rgb.map(f).join(' ')} rg`), stroke = (rgb) => o.push(`${rgb.map(f).join(' ')} RG`);
  const text = (x, y, s, size = 9, { bold = false, rgb = INK, track = 0 } = {}) => { fill(rgb); o.push(`BT /${bold ? 'F2' : 'F1'} ${f(size)} Tf ${f(track)} Tc ${f(x)} ${f(y)} Td (${esc(s)}) Tj ET`); };
  const textR = (xr, y, s, size, opt = {}) => text(xr - tw(s, size, opt.bold, opt.track || 0), y, s, size, opt);
  const rrect = (x, y, w, h, r, { fillRgb, strokeRgb, lw = 0.8 } = {}) => {
    const k = 0.5523 * r;
    const p = `${f(x + r)} ${f(y)} m ${f(x + w - r)} ${f(y)} l ${f(x + w - r + k)} ${f(y)} ${f(x + w)} ${f(y + r - k)} ${f(x + w)} ${f(y + r)} c ${f(x + w)} ${f(y + h - r)} l ${f(x + w)} ${f(y + h - r + k)} ${f(x + w - r + k)} ${f(y + h)} ${f(x + w - r)} ${f(y + h)} c ${f(x + r)} ${f(y + h)} l ${f(x + r - k)} ${f(y + h)} ${f(x)} ${f(y + h - r + k)} ${f(x)} ${f(y + h - r)} c ${f(x)} ${f(y + r)} l ${f(x)} ${f(y + r - k)} ${f(x + r - k)} ${f(y)} ${f(x + r)} ${f(y)} c h`;
    if (fillRgb) fill(fillRgb); if (strokeRgb) { stroke(strokeRgb); o.push(`${f(lw)} w`); }
    o.push(`${p} ${fillRgb && strokeRgb ? 'B' : fillRgb ? 'f' : 'S'}`);
  };
  const hline = (x1, x2, y, rgb = LINE, lw = 0.7) => { stroke(rgb); o.push(`${f(lw)} w ${f(x1)} ${f(y)} m ${f(x2)} ${f(y)} l S`); };
  const circle = (cx, cy, r) => { const k = 0.5523 * r; return `${f(cx + r)} ${f(cy)} m ${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c ${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c ${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c ${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c h`; };
  // ₱ amount, right-aligned at xr: a "P" with two bars through it, then the number
  const peso = (xr, y, cents, size, { bold = false, rgb = INK } = {}) => {
    const s = money(cents), sign = cents < 0 ? '-' : '', num = s.replace(/^-/, '');
    const wS = sign ? tw('-', size, bold) + size * 0.04 : 0, wP = tw('P', size, bold), wN = tw(num, size, bold), gap = size * 0.08, x = xr - wN - gap - wP;
    if (sign) text(x - wS, y, '-', size, { bold, rgb });
    text(x, y, 'P', size, { bold, rgb }); text(x + wP + gap, y, num, size, { bold, rgb });
    stroke(rgb); o.push(`${f(size * (bold ? 0.075 : 0.06))} w`);
    for (const h of [0.6, 0.47]) o.push(`${f(x - size * 0.07)} ${f(y + size * h)} m ${f(x + wP * 0.9)} ${f(y + size * h)} l S`);
  };
  // the logo (40×40 artwork): green circle, black cat, cream eyes
  const logo = (x, y, size) => {
    const s = size / 40, X = (v) => x + v * s, Y = (v) => y + size - v * s;
    const q = (x0, y0, cx, cy, x1, y1) => `${f(X(x0 + (2 / 3) * (cx - x0)))} ${f(Y(y0 + (2 / 3) * (cy - y0)))} ${f(X(x1 + (2 / 3) * (cx - x1)))} ${f(Y(y1 + (2 / 3) * (cy - y1)))} ${f(X(x1))} ${f(Y(y1))} c`;
    fill(GREEN); o.push(`${circle(X(20), Y(20), 19 * s)} f`);
    fill([0.067, 0.067, 0.067]);
    o.push(`${f(X(10.5))} ${f(Y(31))} m ${q(10.5, 31, 9, 21, 12.5, 16.5)} ${f(X(11.5))} ${f(Y(8))} l ${f(X(17))} ${f(Y(12.6))} l ${q(17, 12.6, 20, 11.6, 23, 12.6)} ${f(X(28.5))} ${f(Y(8))} l ${f(X(27.5))} ${f(Y(16.5))} l ${q(27.5, 16.5, 31, 21, 29.5, 31)} h f`);
    fill(CREAM); o.push(`${circle(X(16.2), Y(21.5), 2.6 * s)} f ${circle(X(23.8), Y(21.5), 2.6 * s)} f`);
  };

  // ---------------- header band
  const BH = 104;
  fill(GREEN); o.push(`0 ${PH - BH} ${PW} ${BH} re f`);
  fill(CREAM); o.push(`${circle(M + 30, PH - BH / 2, 31)} f`);
  logo(M + 3, PH - BH / 2 - 27, 54);
  text(M + 74, PH - 47, "Demetria's Diner", 21, { bold: true, rgb: WHITE });
  text(M + 75, PH - 64, 'CONFIDENTIAL', 7.5, { rgb: [0.82, 0.92, 0.84], track: 1.6 });
  textR(PW - M, PH - 46, 'PAYSLIP', 22, { bold: true, rgb: WHITE, track: 1.5 });
  textR(PW - M, PH - 64, d.period.label, 9.5, { rgb: [0.88, 0.95, 0.89] });

  // ---------------- employee + period
  let y = PH - BH - 34;
  text(M, y + 12, 'EMPLOYEE', 7, { bold: true, rgb: MUTED, track: 1.2 });
  const nameW = (PW - M - 190 - M - 24) / 1.1; let ns = 17; // bold widths run a little wide: keep a margin
  while (ns > 12 && tw(d.user.name, ns, true) > nameW) ns -= 0.5;
  text(M, y - 6, fit(d.user.name, ns, nameW, true), ns, { bold: true });
  text(M, y - 21, fit(`@${d.user.username}${d.roleLabel ? '  -  ' + d.roleLabel : ''}${c.rateText ? '  -  ' + c.rateText : ''}`, 9, 300), 9, { rgb: MUTED });
  const rx = PW - M - 190;
  text(rx, y + 12, 'PAY PERIOD', 7, { bold: true, rgb: MUTED, track: 1.2 }); text(rx, y - 2, d.period.label, 10, { bold: true });
  text(rx, y - 18, 'PAY DATE', 7, { bold: true, rgb: MUTED, track: 1.2 }); text(rx + 52, y - 18, d.period.payDate, 9.5);
  const pill = d.final ? 'FINAL' : 'DRAFT', pw = tw(pill, 7.5, true, 1) + 16;
  rrect(PW - M - pw, y - 4, pw, 15, 7.5, { fillRgb: d.final ? MINT : [0.99, 0.93, 0.84] });
  text(PW - M - pw + 8, y + 0.5, pill, 7.5, { bold: true, rgb: d.final ? GREEN : AMBER, track: 1 });

  // ---------------- net pay
  y -= 48;
  const NH = 70;
  rrect(M, y - NH, PW - 2 * M, NH, 12, { fillRgb: MINT });
  fill(GREEN); o.push(`${M} ${y - NH} 6 ${NH} re f`);
  text(M + 22, y - 26, 'NET PAY', 8, { bold: true, rgb: GREEN, track: 1.5 });
  text(M + 22, y - 44, 'Take-home pay for this period', 9.5, { rgb: MUTED });
  text(M + 22, y - 58, `Gross PHP ${money(c.grossCents)}  -  deductions PHP ${money(c.totalDeductCents)}`, 8, { rgb: MUTED });
  peso(PW - M - 22, y - 46, c.netCents, 30, { bold: true, rgb: c.netCents < 0 ? RED : GREEN });
  y -= NH + 26;

  // ---------------- attendance tiles
  text(M, y, 'ATTENDANCE', 7.5, { bold: true, rgb: MUTED, track: 1.2 });
  y -= 10;
  const hourlyTiles = c.rate?.type === 'hourly';
  const tiles = hourlyTiles ? [['Days worked', String(c.daysWorked)], ['Regular hours', hm(c.hourlyMin)], ['Overtime', c.otMin ? hm(c.otMin) : '0'], ['Hours worked', hm(c.workedMin)], ['Hourly rate', `PHP ${money(c.rate.cents)}`]]
    : [['Days worked', String(c.daysWorked)], ['Absent', String(c.absentDays)], [c.lateMin ? `Late - ${c.lateDays} day${c.lateDays === 1 ? '' : 's'}` : 'Late', c.lateMin ? hm(c.lateMin) : '0'],
    ['Undertime', c.utMin ? hm(c.utMin) : '0'], ['Overtime', c.otMin ? hm(c.otMin) : '0'], ['Hours worked', hm(c.workedMin)]];
  const gap = 8, tw6 = (PW - 2 * M - gap * (tiles.length - 1)) / tiles.length, TH = 46;
  tiles.forEach(([lab, val], i) => {
    const x = M + i * (tw6 + gap);
    rrect(x, y - TH, tw6, TH, 8, { strokeRgb: LINE });
    text(x + 10, y - 21, fit(val, 13, tw6 - 16, true), 13, { bold: true });
    text(x + 10, y - 36, lab, 7.5, { rgb: MUTED });
  });
  y -= TH + 28;

  // ---------------- earnings | deductions
  const colW = (PW - 2 * M - 24) / 2;
  const column = (x, title, rows, totalLabel, totalCents, accent) => {
    let yy = y;
    text(x, yy, title, 10.5, { bold: true });
    hline(x, x + colW, yy - 7, accent, 1.4);
    yy -= 24;
    for (const r of rows) {
      text(x, yy, fit(r.label, 9.5, colW - 95, true), 9.5, { bold: true });
      peso(x + colW, yy, r.cents, 9.5, { rgb: r.muted ? MUTED : INK });
      if (r.detail) { text(x, yy - 12, fit(r.detail, 7.5, colW - 10), 7.5, { rgb: MUTED }); yy -= 12; }
      hline(x, x + colW, yy - 8);
      yy -= 22;
    }
    yy -= 2;
    text(x, yy, totalLabel, 10, { bold: true });
    peso(x + colW, yy, totalCents, 10.5, { bold: true });
    return yy;
  };
  const hourly = c.rate?.type === 'hourly';
  const earn = [
    { label: 'Basic pay', detail: c.basicNote, cents: c.basicCents },
    { label: 'Overtime', detail: c.otMin ? `${hm(c.otMin)} x PHP ${money(c.otRateCents || 0)} per hour` : 'No overtime', cents: c.otCents, muted: !c.otCents },
    ...c.lines.filter((l) => l.kind === 'add').map((l) => ({ label: l.label || 'Addition', detail: 'Addition', cents: l.cents })),
  ];
  const ded = [
    { label: 'Late', detail: hourly ? 'Not deducted (paid by the hour)' : c.lateNote || (c.deductLate ? 'None' : 'Not deducted'), cents: c.lateCents, muted: !c.lateCents },
    { label: 'Undertime', detail: hourly ? 'Not deducted (paid by the hour)' : c.utNote || (c.deductUndertime ? 'None' : 'Not deducted'), cents: c.utCents, muted: !c.utCents },
    ...c.lines.filter((l) => l.kind === 'deduct').map((l) => ({ label: l.label || 'Deduction', detail: 'Deduction', cents: l.cents })),
    ...c.lines.filter((l) => l.kind === 'damage').map((l) => ({ label: 'Damages', detail: l.label, cents: l.cents })),
    ...(c.sd || []).map((s) => ({ label: `Salary deduction ${new Date(s.date + 'T00:00:00Z').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`, detail: `#${s.code}${s.what ? ' · ' + s.what : ''}`, cents: s.cents })),
  ];
  const y1 = column(M, 'Earnings', earn, 'Gross pay', c.grossCents, GREEN);
  const y2 = column(M + colW + 24, 'Deductions', ded, 'Total deductions', c.totalDeductCents, AMBER);
  y = Math.min(y1, y2) - 22;

  // ---------------- notes
  const notes = [...(c.flags || []), ...(c.note ? [c.note] : [])]; // warnings first
  if (notes.length) {
    const lines = notes.slice(0, Math.max(1, Math.min(5, Math.floor((y - 148) / 13)))).map((n) => fit(n, 8.5, PW - 2 * M - 30));
    const NB = 22 + lines.length * 13;
    rrect(M, y - NB, PW - 2 * M, NB, 8, { fillRgb: [0.975, 0.97, 0.95] });
    text(M + 14, y - 15, 'NOTES', 7, { bold: true, rgb: MUTED, track: 1.2 });
    lines.forEach((l, i) => text(M + 14, y - 29 - i * 13, l, 8.5));
    y -= NB + 10;
  }

  // ---------------- signatures + footer
  const sy = Math.max(y - 50, 104); // right under the content, never into the footer
  const sw = (PW - 2 * M - 40) / 2;
  for (const [i, lab] of [['Prepared by', 0], ['Received by', 1]].map(([l], i) => [i, l])) {
    const x = M + i * (sw + 40);
    hline(x, x + sw, sy, [0.55, 0.57, 0.53], 0.8);
    text(x, sy - 13, lab, 8, { bold: true, rgb: MUTED });
    if (i === 1) text(x, sy - 25, fit(d.user.name, 8, sw - 90), 8, { rgb: MUTED });
    text(x + sw - 80, sy - 13, 'Date: __________', 8, { rgb: MUTED });
  }
  hline(M, PW - M, 58);
  text(M, 42, fit(`Confidential - for ${d.user.name} only. Please keep it private.`, 7.5, 330), 7.5, { rgb: MUTED });
  textR(PW - M, 42, `Generated ${d.generatedAt}`, 7.5, { rgb: MUTED });

  // ---------------- file
  const content = o.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    `<< /Title (${esc(`Payslip - ${d.user.name} - ${d.period.label}`)}) /Producer (Demetria's Diner) >>`,
  ];
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; const offs = [];
  objs.forEach((ob, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${ob}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((x) => String(x).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
