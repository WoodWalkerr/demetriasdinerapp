// Employee portal: sign in, choose your password, time in / time out (with location), your DTR and downloads.
// Everything shown is the signed-in employee's own records; the server decides times (not the phone's clock).
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let toastT;
  const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3800); };
  async function api(path, opts = {}) {
    const r = await fetch(path, { credentials: 'same-origin', ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok) { const e = new Error(j?.error || (r.status === 0 ? 'No connection.' : 'Something went wrong. Try again.')); e.status = r.status; throw e; }
    return j;
  }
  const show = (id) => ['#vLogin', '#vPw', '#vHome'].forEach((v) => { $(v).hidden = v !== id; });
  const TZ = 'Asia/Manila';
  const fmtTime = (t) => (t ? new Date(t).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : '—');
  const fmtDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const hm = (m) => (m == null ? '—' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);
  const t12 = (hhmm) => { const h = +hhmm.slice(0, 2), m = hhmm.slice(3); return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'AM' : 'PM'}`; };
  const dist = (m) => (m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)} km away` : `${m} m from the shop`);
  const CHIP = { rest: ['Rest day', 'rest'], pending: ['Not in yet', 'pending'], absent: ['Absent', 'bad'], present: ['On time', 'ok'], late: ['Late', 'warn'], working: ['Working', 'ok'], no_timeout: ['No time-out', 'warn'], future: ['', ''] };
  const chip = (r) => {
    const [label, cls] = r.status === 'working' && r.presence === 'late' ? ['Working · late', 'warn'] : CHIP[r.status] || [r.status, ''];
    const extra = r.completion === 'undertime' ? ' · Undertime' : r.completion === 'complete' && r.overtimeMin ? ' · Overtime' : '';
    return `<span class="att-chip ${cls}">${esc(label + extra)}</span>`;
  };

  let me = null, data = null, clockOffset = 0, tick;

  // ---------------------------------------------------------------- sign in
  async function boot() {
    try {
      const w = await api('/api/staff/login');
      if (!w.signedIn) return showLogin();
      me = w.user; afterSignIn();
    } catch { showLogin(); }
  }
  function showLogin() { $('#ptUserBar').hidden = true; show('#vLogin'); setTimeout(() => $('#lUser').focus(), 50); }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = $('#lNote'); n.textContent = ''; n.classList.remove('err');
    if (!$('#lUser').value.trim() || !$('#lPw').value) { n.textContent = 'Enter your username and password.'; n.classList.add('err'); return; }
    $('#lGo').disabled = true;
    try {
      const w = await api('/api/staff/login', { method: 'POST', body: { username: $('#lUser').value, password: $('#lPw').value, code: $('#lCode').value.trim() } });
      if (w.need2fa) { $('#lCodeBox').hidden = false; $('#lCode').focus(); n.textContent = 'Now type the 6-digit code from your authenticator app.'; }
      else { me = w.user; $('#lPw').value = ''; $('#lCode').value = ''; $('#lCodeBox').hidden = true; afterSignIn(); }
    }
    catch (err) { n.textContent = err.message; n.classList.add('err'); }
    $('#lGo').disabled = false;
  });
  if (window.DDPasskey?.supported()) {
    $('#lPk').hidden = false;
    $('#lPk').onclick = async () => {
      const n = $('#lNote'); n.textContent = ''; n.classList.remove('err'); $('#lPk').disabled = true;
      try { await DDPasskey.signIn(); const w = await api('/api/staff/login'); if (w.signedIn) { me = w.user; afterSignIn(); } }
      catch (err) { n.textContent = err.message; n.classList.add('err'); }
      $('#lPk').disabled = false;
    };
  }
  function afterSignIn() {
    $('#ptUserBar').hidden = false; $('#ptStaffLink').hidden = !(me.perms || []).length;
    if (me.mustChangePassword) return showPw(true);
    $('#acName').textContent = me.name || ''; $('#acUser').textContent = me.username ? '@' + me.username : '';
    show('#vHome'); pane(location.hash.slice(1) || 'today'); load();
  }

  // ---------------------------------------------------------------- tabs (Today · Report · Schedule · My DTR · Letter · Account)
  const PANES = ['today', 'report', 'schedule', 'dtr', 'letters', 'account'];
  let curPane = 'today', wantPane = null;
  function pane(p, user) {
    if (!PANES.includes(p)) p = 'today';
    const btn = $(`#ptNav [data-go="${p}"]`);
    if (btn.hidden) { wantPane = p; p = 'today'; } else wantPane = null; // e.g. #report before the report has loaded
    curPane = p;
    document.querySelectorAll('#vHome [data-pane]').forEach((el) => el.classList.toggle('pane-off', el.dataset.pane !== p));
    document.querySelectorAll('#ptNav [data-go]').forEach((b) => (b.dataset.go === p ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
    if (user) { history.replaceState(null, '', '#' + p); window.scrollTo(0, 0); }
    if (p === 'letters' && !lt) loadLetters();
  }
  $('#ptNav').addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) pane(b.dataset.go, true); });
  window.addEventListener('hashchange', () => { if (!$('#vHome').hidden) pane(location.hash.slice(1)); });
  // the Report tab is there only when this person does shift sales reports
  new MutationObserver(() => {
    const off = $('#srBox').hidden; $('#ptNav [data-go="report"]').hidden = off;
    if (off && curPane === 'report') pane('today'); else if (!off && wantPane === 'report') pane('report');
  }).observe($('#srBox'), { attributes: true, attributeFilter: ['hidden'] });
  $('#acGuide').onclick = () => $('#gdOpen').click();
  $('#ptLogout').onclick = async () => { try { await api('/api/staff/logout', { method: 'POST' }); } catch {} me = null; data = null; lt = null; $('#ltMine').innerHTML = ''; $('#ltForm').reset(); history.replaceState(null, '', location.pathname); clearInterval(tick); showLogin(); };

  // ---------------------------------------------------------------- passwords
  function showPw(forced) {
    show('#vPw'); $('#pwCancel').hidden = forced;
    $('#pwTitle').textContent = forced ? 'Choose your password' : 'Change password';
    $('#pwHint').hidden = !forced; setTimeout(() => $('#pwCur').focus(), 50);
  }
  async function changePw(cur, a, b, note, btn) {
    note.textContent = ''; note.classList.remove('err');
    const fail = (m) => { note.textContent = m; note.classList.add('err'); return false; };
    if (!cur) return fail('Enter your current password.');
    if ((a || '').length < 8) return fail('Your new password needs at least 8 characters.');
    if (a !== b) return fail("The two new passwords don't match.");
    if (a === cur) return fail('Choose a new password that is different from the current one.');
    btn.disabled = true;
    try { await api('/api/staff/me', { method: 'PUT', body: { currentPassword: cur, newPassword: a } }); btn.disabled = false; return true; }
    catch (err) { btn.disabled = false; return fail(err.status === 401 ? 'Your current password is wrong.' : err.message); }
  }
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await changePw($('#pwCur').value, $('#pwNew').value, $('#pwNew2').value, $('#pwNote'), $('#pwGo'))) {
      $('#pwForm').reset(); me.mustChangePassword = false; toast('Password saved. Welcome!'); afterSignIn();
    }
  });
  $('#pwCancel').onclick = () => { show('#vHome'); };
  $('#pw2Form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await changePw($('#p2Cur').value, $('#p2New').value, $('#p2New2').value, $('#p2Note'), $('#p2Go'))) { $('#pw2Form').reset(); $('#p2Note').textContent = '✓ Password changed.'; }
  });

  // ---------------------------------------------------------------- dashboard
  async function load(month) {
    try {
      data = await api('/api/staff/attendance' + (month ? `?month=${month}` : ''));
      clockOffset = new Date(data.serverTime) - Date.now();
      render();
      if (!sr) loadSR();
      if (!lt) loadLetters();
    } catch (err) {
      if (err.status === 401) return showLogin();
      if (err.status === 403 && /temporary password/.test(err.message)) return showPw(true);
      toast(err.message);
    }
  }
  const serverNow = () => new Date(Date.now() + clockOffset);
  function render() {
    const d = data, r = d.todayRow, s = d.schedule;
    $('#hName').textContent = `Hi, ${d.me.name.split(' ')[0]}!`;
    // the business day (until 4 AM, a late shift still belongs to the day it started)
    $('#hDate').textContent = new Date(d.today + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }) + (serverNow().toLocaleDateString('en-CA', { timeZone: TZ }) !== d.today ? ' (until 4 AM)' : '');
    $('#hOff').hidden = d.enabled && s.track;
    if (d.enabled && !s.track) $('#hOff').textContent = "Your account doesn't record attendance. Ask your admin if this is wrong.";
    $('#hYesterday').hidden = !d.openYesterday;
    if (d.openYesterday) $('#hYesterday').textContent = `⚠️ You timed in on ${fmtDate(d.openYesterday.date)} at ${fmtTime(d.openYesterday.timeIn)} but didn't time out. Tell your admin what time you left so they can fix it.`;
    $('#hToday').hidden = !(d.enabled && s.track);
    // today
    $('#tChip').outerHTML = chip(r).replace('class="att-chip', 'id="tChip" class="att-chip');
    $('#tSched').textContent = r.rest ? 'Rest day today. If you work, time in and out as usual.' : `Start ${t12(s.start)} (${s.graceMin} min grace) · time in by ${t12(s.deadline)} · ${s.requiredHours} hours${s.breakMin ? ` + ${s.breakMin} min break` : ''}`;
    $('#tIn').textContent = fmtTime(r.timeIn); $('#tOut').textContent = fmtTime(r.timeOut);
    $('#tInLoc').textContent = r.timeIn ? (r.inOutside ? `⚠️ ${dist(r.inDistM)}` : r.inDistM != null ? `📍 ${dist(r.inDistM)}` : '') : '';
    $('#tOutLoc').textContent = r.timeOut ? (r.outOutside ? `⚠️ ${dist(r.outDistM)}` : r.outDistM != null ? `📍 ${dist(r.outDistM)}` : '') : '';
    $('#tInLoc').classList.toggle('warn-t', r.inOutside); $('#tOutLoc').classList.toggle('warn-t', r.outOutside);
    renderHours();
    const msgs = [];
    if (r.lateMin) msgs.push(`Late by ${hm(r.lateMin)}.`);
    if (r.flags?.includes('Timed in after the deadline')) msgs.push(`Timed in after the ${t12(s.deadline)} deadline, so today counts as absent. Talk to your admin if there was a reason.`);
    if (r.earlyMin && r.status === 'working' && serverNow() < new Date(r.countFrom)) msgs.push(`You're early. Your hours start counting at ${fmtTime(r.countFrom)} (your schedule).`);
    else if (r.earlyMin && r.timeIn) msgs.push(`Timed in early; hours counted from ${fmtTime(r.countFrom)}.`);
    if (r.status === 'working' && r.expectedOut) msgs.push(`Your ${s.requiredHours} hours are done at about ${fmtTime(r.expectedOut)}.`);
    if (r.timeOut && r.completion === 'undertime') msgs.push(`${hm(r.undertimeMin)} short of ${s.requiredHours} hours.`);
    if (r.timeOut && r.overtimeMin) msgs.push(`${hm(r.overtimeMin)} overtime.`);
    if (r.status === 'pending') msgs.push(`Time in by ${t12(s.deadline)} or today counts as absent.`);
    if (r.status === 'absent' && !r.timeIn && !r.rest) msgs.push(`No time-in by ${t12(s.deadline)}, so today is marked absent. You can still time in; your admin will see it.`);
    $('#tMsg').textContent = msgs.join(' ');
    // the button
    const b = $('#punchBtn'), can = d.enabled && s.track;
    b.hidden = !can || !!r.timeOut;
    b.textContent = r.timeIn ? '⏹ Time out' : '▶ Time in';
    b.classList.toggle('out', !!r.timeIn);
    // part-timers (hourly): pause / resume while timed in
    const pb = $('#pauseBtn'), canP = can && d.rules.canPause && r.timeIn && !r.timeOut;
    pb.hidden = !canP; pb.textContent = r.paused ? '▶ Resume' : '⏸ Pause'; pb.classList.toggle('on', !!r.paused);
    if (canP && r.paused) { $('#tChip').textContent = '⏸ On break'; $('#tChip').className = 'att-chip pending'; $('#tMsg').textContent = `On break since ${fmtTime(r.pausedSince)}. Your hours are paused. Tap Resume when you're back at the shop.`; }
    renderEarly();
    $('#locHint').textContent = !can || r.timeOut ? (r.timeOut ? '✓ Done for today. See you next shift!' : '') : d.rules.canPause && r.timeIn ? `Pause and Resume only work at the shop (within ${d.rules.radiusM} m)${d.rules.pauseOutside === 'flag' ? '; pausing outside is allowed but flagged' : ''}.${r.pausedMin ? ` Breaks so far: ${hm(r.pausedMin)}.` : ''}` : d.rules.requireLocation ? `Your location is checked when you tap (must be within ${d.rules.radiusM} m of the shop${d.rules.blockOutside ? '' : '; outside is allowed but flagged'}).` : '';
    // month
    $('#mPick').value = d.month; $('#mPick').max = d.today.slice(0, 7);
    const t = d.summary;
    $('#mStats').innerHTML = [['Present', t.present], ['Late', t.late], ['Absent', t.absent], ['Hours', hm(t.workedMin)], ['Undertime', hm(t.undertimeMin)], ['Overtime', hm(t.overtimeMin)]]
      .map(([k, v]) => `<div><b>${esc(v)}</b><span>${k}</span></div>`).join('');
    const from = `${d.month}-01`, to = d.rows[0]?.date || from;
    $('#dlX').href = `/api/staff/attendance?format=xlsx&from=${from}&to=${to}`; $('#dlP').href = `/api/staff/attendance?format=pdf&from=${from}&to=${to}`;
    $('#mList').innerHTML = d.rows.filter((x) => x.status !== 'future').map((x) => `<div class="pt-day ${x.status}">
        <div class="pt-day-d"><b>${esc(fmtDate(x.date))}</b>${chip(x)}</div>
        <div class="pt-day-t"><span>${fmtTime(x.timeIn)} → ${fmtTime(x.timeOut)}</span><b>${x.workedMin != null ? hm(x.workedMin) : x.timeIn && !x.timeOut ? 'no time-out' : ''}</b></div>
        ${x.flags?.length ? `<small>${esc(x.flags.filter((f) => f !== 'No time-in').join(' · '))}</small>` : ''}</div>`).join('') || '<p class="hint">No days yet this month.</p>';
    if ($('#gdDlg')) {
      $('#gdOpen').hidden = !(d.enabled && s?.track);
      if (d.enabled && s?.track && !d.mustChangePassword && !seen(guideKey()) && !$('#ntDlg').open) openGuide();
    }
    renderSchedule();
    gpsWatch();
    clearInterval(tick); tick = setInterval(() => { renderClock(); renderEarly(); const r = data?.todayRow; if (r?.status === 'working') { renderHours(); if (r.earlyMin && !r.startedShown && serverNow() >= new Date(r.countFrom)) { r.startedShown = true; render(); } } }, 1000); renderClock();
  }
  // ---------------------------------------------------------------- my schedule + notifications
  const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let sView = 'week', ntShownFor = '';
  function renderSchedule() {
    const m = data.mySchedule; if (!m) { $('#sSched').hidden = true; return; }
    $('#sSched').hidden = false;
    const c = m.current;
    $('#sCurrent').innerHTML = `<div class="pt-shift-name"><b>${esc(c.name || 'Shop schedule')}</b>${c.location ? `<span>📍 ${esc(c.location)}</span>` : ''}</div>
      <div class="pt-times">
        <div><span>Time in</span><b>${c.start ? t12(c.start) : '—'}</b><small>late after ${c.start ? t12(addM(c.start, c.graceMin)) : '—'}</small></div>
        <div><span>Time out</span><b>${c.end ? t12(c.end) : '—'}</b><small>${c.requiredHours}h required${c.breakMin ? ` + ${c.breakMin} min break` : ''}</small></div>
        <div><span>Day off</span><b>${c.daysOffNames.length ? esc(c.daysOffNames.map(d => d.slice(0, 3)).join(', ')) : 'None'}</b><small>time in by ${t12(c.deadline)}</small></div>
      </div>`;
    $('#sUpcoming').hidden = !m.upcoming;
    if (m.upcoming) $('#sUpcoming').innerHTML = `🔔 From <b>${esc(fmtDate(m.upcoming.from))}</b>: <b>${esc(m.upcoming.name)}</b>, ${t12(m.upcoming.start)} – ${t12(m.upcoming.end)}${m.upcoming.daysOff.length ? ` · day off ${esc(m.upcoming.daysOff.join(', '))}` : ''}${m.upcoming.location ? ` · ${esc(m.upcoming.location)}` : ''}`;
    $('#sWeek').hidden = sView !== 'week'; $('#sMonth').hidden = sView !== 'month';
    $('#sWeek').innerHTML = m.week.map(d => `<div class="pt-wd ${d.off ? 'off' : ''} ${d.date === data.today ? 'today' : ''}" style="--sc:${esc(d.color || '#066B23')}"><b>${DAYN[d.dow]}<small>${fmtDate(d.date).replace(/^\w+,\s*/, '')}</small></b><span>${d.off ? 'Day off' : `${t12(d.start)} – ${t12(d.end || '')}`}</span><small>${d.changed ? '<em class="pt-chg">Changed</em> ' : ''}${d.off ? '' : esc(d.name || '')}</small></div>`).join('');
    const first = m.month[0]?.dow || 0;
    $('#sMonth').innerHTML = DAYN.map(d => `<i class="pt-cal-h">${d[0]}</i>`).join('') + Array.from({ length: first }, () => '<i></i>').join('')
      + m.month.map(d => `<div class="pt-cd ${d.off ? 'off' : ''} ${d.date === data.today ? 'today' : ''}" style="--sc:${esc(d.color || '#066B23')}" title="${d.off ? 'Day off' : esc(`${d.name}: ${t12(d.start)} – ${t12(d.end || '')}`)}"><b>${+d.date.slice(8)}</b><small>${d.off ? 'Off' : t12(d.start).replace(':00', '')}</small></div>`).join('');
    // notifications
    $('#ptBellN').hidden = !m.unread; $('#ptBellN').textContent = m.unread;
    const unread = m.notifications.filter(n => !n.read), key = unread.map(n => n.id).join(',');
    if (unread.length && key !== ntShownFor && !$('#ntDlg').open && !$('#gdDlg')?.open) { ntShownFor = key; openNotes(unread); }
  }
  // ---------------------------------------------------------------- "How attendance works" (shown the first time, and again when the rules change)
  const guideKey = () => { const d = data, s = d.schedule, r = d.rules; const raw = JSON.stringify([s.start, s.end, s.deadline, s.graceMin, s.requiredHours, s.breakMin, r.afterDeadline, r.requireLocation, r.blockOutside, r.radiusM, r.guideNotes]);
    let h = 0; for (let i = 0; i < raw.length; i++) h = (h * 31 + raw.charCodeAt(i)) | 0; return `dd_guide_${d.me.username}_${h}`; };
  const seen = (k) => { try { return localStorage.getItem(k) === '1'; } catch { return false; } };
  function openGuide() {
    const d = data, s = d.schedule, r = d.rules, cs = d.mySchedule?.current || {};
    const days = cs.daysOffNames?.length ? cs.daysOffNames.join(', ') : '';
    $('#gdSub').innerHTML = `Your schedule: <b>${esc(s.name || 'Shop schedule')}</b>, ${t12(s.start)} – ${s.end ? t12(s.end) : '…'}${s.location ? ` · 📍 ${esc(s.location)}` : ''}`;
    const items = [
      ['⏰', 'Time in when you arrive', `Open this page and tap <b>Time in</b> as soon as you get to work${s.start ? ` (your shift starts at <b>${t12(s.start)}</b>)` : ''}. The time comes from the server, not your phone.`],
      ['✅', 'Be on time', `You're on time until <b>${t12(addM(s.start, s.graceMin))}</b>${s.graceMin ? ` (${s.graceMin}-minute grace)` : ''}. After that you're marked <b>Late</b> and the late minutes are recorded on your DTR.`],
      ['❌', `Time in by ${t12(s.deadline)}`, r.afterDeadline === 'late' ? `A time-in after <b>${t12(s.deadline)}</b> still counts, but as <b>Late</b>. No time-in at all = <b>Absent</b>.` : `If you haven't timed in by <b>${t12(s.deadline)}</b>, the day counts as <b>Absent</b>, even if you come in later.`],
      ['🕖', `Work ${s.requiredHours} hours`, `Your day is <b>${s.requiredHours} hours</b>${s.breakMin ? ` plus a ${s.breakMin}-minute unpaid break` : ''}. Leaving earlier is recorded as <b>undertime</b>. Staying longer is recorded as <b>overtime</b> for your admin to check.`],
      ['🚪', 'Always time out', `Tap <b>Time out</b> before you leave. If you forget, that day's hours <b>aren't counted</b>. Tell your admin right away so they can correct it.`],
      r.requireLocation ? ['📍', 'Be at the shop', `Time in and out only while you're at the shop${r.radiusM ? ` (within ${r.radiusM} m)` : ''}. Allow <b>Location</b> for this site and turn on GPS. ${r.blockOutside ? 'It <b>won\'t work</b> outside the shop.' : 'Outside the shop it still works, but it\'s <b>flagged</b> for your admin.'}`] : null,
      ['🗓️', 'Check your schedule', `${days ? `Your day off: <b>${esc(days)}</b>. ` : ''}Schedule changes pop up here and show under <b>My schedule</b>. A day marked <b>Changed</b> is different just for that day.`],
      ['🔒', 'Your account is yours', `Don't share your password, and never time in or out for someone else. Every time in/out is saved with the time and location.`],
    ].filter(Boolean);
    $('#gdList').innerHTML = items.map(([i, t, b]) => `<li><span class="gd-ico" aria-hidden="true">${i}</span><div><b>${t}</b><p>${b}</p></div></li>`).join('');
    const notes = (r.guideNotes || '').split('\n').filter(Boolean);
    $('#gdNotes').hidden = !notes.length;
    $('#gdNotes').innerHTML = notes.length ? `<b>📌 Important from your admin</b><ul>${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
    if (!$('#gdDlg').open) $('#gdDlg').showModal();
  }
  const closeGuide = () => { if (data) { try { localStorage.setItem(guideKey(), '1'); } catch {} } $('#gdDlg').close(); if (data) renderSchedule(); };
  if ($('#gdDlg')) { // (an old portal.html without the guide still works)
    $('#gdOk').onclick = closeGuide; $('#gdClose').onclick = closeGuide;
    $('#gdDlg').addEventListener('cancel', (e) => { e.preventDefault(); closeGuide(); });
    $('#gdOpen').onclick = () => { if (data) openGuide(); };
  }
  const addM = (t, mm) => { const x = (+t.slice(0, 2) * 60 + +t.slice(3) + (mm || 0)) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  function openNotes(list) {
    $('#ntTitle').textContent = list.some(n => !n.read) ? '🗓️ Schedule update' : '🔔 Notifications';
    $('#ntList').innerHTML = list.length ? list.map(n => `<div class="nt-item ${n.read ? '' : 'new'}"><b>${esc(n.title)}</b><p>${esc(n.body)}</p><small>${new Date(n.at).toLocaleString('en-PH', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small></div>`).join('') : '<p class="hint">No notifications yet.</p>';
    $('#ntDlg').showModal();
  }
  const markRead = async () => { $('#ntDlg').close(); if (!data?.mySchedule?.unread) return; try { await api('/api/staff/attendance', { method: 'POST', body: { action: 'read' } }); data.mySchedule.unread = 0; data.mySchedule.notifications.forEach(n => { n.read = true; }); $('#ptBellN').hidden = true; } catch {} };
  $('#ntOk').onclick = markRead; $('#ntClose').onclick = markRead;
  $('#ptBell').onclick = () => { if (data?.mySchedule) openNotes(data.mySchedule.notifications); };
  document.querySelectorAll('[data-sv]').forEach(b => b.onclick = () => { sView = b.dataset.sv; document.querySelectorAll('[data-sv]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderSchedule(); });
  const shopAwake = () => { const W = data?.shop; if (!W) return true; const t = Date.now(); return W.some(w => t >= w.s - 30 * 60e3 && t < w.e + 30 * 60e3); }; // (30 min before opening / after closing)
  setInterval(() => { if (me && !document.hidden && !$('#vHome').hidden && !busy && shopAwake()) load(data?.month === data?.today?.slice(0, 7) ? undefined : data?.month); }, 180000); // new schedules show up without reloading

  function renderClock() { $('#hClock').textContent = serverNow().toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' }); }
  // Time-in opens a set number of minutes before the shift (Attendance rules); until then the button waits.
  function renderEarly() {
    const d = data, r = d?.todayRow, b = $('#punchBtn'); if (!r || r.timeIn || !d.earliestIn) { b.disabled = busy; return false; }
    const wait = serverNow() < new Date(d.earliestIn);
    b.disabled = wait || busy;
    if (wait) b.textContent = `⏳ Time in from ${fmtTime(d.earliestIn)}`;
    else if (b.textContent.startsWith('⏳')) b.textContent = '▶ Time in';
    const n = $('#punchNote'), msg = `You can time in from ${fmtTime(d.earliestIn)}. Your hours start at ${t12(d.schedule.start)}.`;
    if (wait) n.textContent = msg; else if (n.textContent === msg) n.textContent = '';
    return wait;
  }
  function renderHours() {
    const r = data.todayRow, s = data.schedule;
    let w = r.workedMin;
    if (r.status === 'working' || (r.timeIn && !r.timeOut && r.status === 'absent')) { // live while working
      const raw = Math.max(0, Math.floor((serverNow() - new Date(r.countFrom || r.timeIn)) / 60000)); // counts from the scheduled start
      w = r.paused ? r.workedMin                                        // on a break: the clock stops
        : r.closedPauseMin != null ? Math.max(0, raw - r.closedPauseMin)  // part-timer: real breaks instead of the scheduled one
        : Math.max(0, raw - (raw > s.breakMin ? s.breakMin : 0));
    }
    const req = r.rest ? 0 : Math.round(s.requiredHours * 60);
    $('#tHours').textContent = hm(w || 0); $('#tReq').textContent = req ? `of ${s.requiredHours}h` : 'rest day';
    $('#tBar').style.width = `${req ? Math.min(100, ((w || 0) / req) * 100) : 0}%`;
    $('#tBar').classList.toggle('done', !!req && (w || 0) >= req);
  }
  $('#mPick').addEventListener('change', () => { if ($('#mPick').value) load($('#mPick').value); });

  // ---------------------------------------------------------------- time in / out
  // While this page is open (and location is already allowed), keep a fresh GPS fix ready, so tapping
  // Time in / out doesn't have to wait several seconds for the GPS to start.
  let fix = null, watchId = null;
  async function gpsWatch() {
    const want = navigator.geolocation && data && data.enabled && data.schedule?.track && !data.todayRow?.timeOut && !document.hidden && !$('#vHome').hidden;
    if (!want) { if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; } return; }
    if (watchId != null) return;
    try { const p = await navigator.permissions?.query({ name: 'geolocation' }); if (p && p.state !== 'granted') return; if (!p) return; } catch { return; }
    if (watchId != null) return;
    watchId = navigator.geolocation.watchPosition((p) => { fix = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() }; }, () => {}, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
  }
  const getLocation = () => new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error("This browser can't share your location. Use Chrome or Safari."));
    if (fix && Date.now() - fix.at < 60000 && fix.accuracy <= 150) return ok({ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy }); // ready already
    navigator.geolocation.getCurrentPosition((p) => { fix = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() }; ok({ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy }); },
      (e) => no(new Error(e.code === 1 ? 'Location is blocked. Allow location for this site (browser settings → Location → Allow), then try again.'
        : e.code === 3 ? "Couldn't get your location in time. Go near a window or turn on Wi-Fi/GPS, then try again." : "Couldn't get your location. Turn on Location/GPS and try again.")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 });
  });
  let busy = false;
  $('#pauseBtn').onclick = async () => {
    if (busy || !data) return;
    const action = data.todayRow.paused ? 'resume' : 'pause', note = $('#punchNote'), b = $('#pauseBtn');
    busy = true; b.disabled = true; note.classList.remove('err'); note.textContent = '📍 Checking your location…';
    let loc = {};
    try { loc = await getLocation(); } catch (err) { if (data.rules.shopSet || data.rules.requireLocation) { note.textContent = err.message; note.classList.add('err'); busy = false; b.disabled = false; return; } }
    try {
      const r = await api('/api/staff/attendance', { method: 'POST', body: { action, ...loc } });
      note.textContent = action === 'pause' ? `⏸ Paused at ${fmtTime(new Date().toISOString())}. Enjoy your break!${r.outside ? ' ⚠️ Outside the shop area, so this was flagged for your admin.' : ''}` : `▶ Back at ${fmtTime(new Date().toISOString())}. Your hours are counting again.`;
      navigator.vibrate?.(40);
      data.todayRow = r.row; render(); load(data.month === data.today.slice(0, 7) ? undefined : data.month);
    } catch (err) { note.textContent = err.message; note.classList.add('err'); if (err.status === 409) load(); }
    busy = false; b.disabled = false;
  };
  $('#punchBtn').onclick = async () => {
    if (busy || !data) return;
    const action = data.todayRow.timeIn ? 'out' : 'in', note = $('#punchNote'), b = $('#punchBtn');
    if (action === 'out' && data.todayRow.completion === 'in_progress') {
      const r = data.todayRow, raw = Math.max(0, Math.floor((serverNow() - new Date(r.countFrom || r.timeIn)) / 60000)), req = Math.round(data.schedule.requiredHours * 60);
      if (!r.rest && raw < req && !confirm(`You've worked ${hm(raw)} of ${data.schedule.requiredHours}h. Time out now anyway? It will show as undertime.`)) return;
    }
    busy = true; b.disabled = true; note.classList.remove('err'); note.textContent = '📍 Checking your location…';
    let loc = {};
    try { loc = await getLocation(); }
    catch (err) { if (data.rules.requireLocation) { note.textContent = err.message; note.classList.add('err'); busy = false; b.disabled = false; return; } }
    note.textContent = action === 'in' ? 'Timing in…' : 'Timing out…';
    try {
      const r = await api('/api/staff/attendance', { method: 'POST', body: { action, ...loc } });
      note.textContent = `${action === 'in' ? '✅ Timed in' : '✅ Timed out'} at ${fmtTime(action === 'in' ? r.row.timeIn : r.row.timeOut)}${r.distM != null ? ` · ${dist(r.distM)}` : ''}${r.outside ? '. ⚠️ Outside the shop area, so this was flagged for your admin.' : ''}`;
      navigator.vibrate?.(60);
      data.todayRow = r.row; render(); // show the new time right away; the full refresh follows in the background
      load(data.month === data.today.slice(0, 7) ? undefined : data.month);
    } catch (err) {
      note.textContent = err.message; note.classList.add('err');
      if (err.status === 409) load();
    }
    busy = false; b.disabled = false;
  };
  // ---------------------------------------------------------------- shift sales report (pop-up store, New Road, store)
  // Start: location + opening cash + supply counts · during / end: drinks sold, cash & GCash, cash out, supplies · submit.
  let sr = null, srTimer = null, srBusy = false;
  const pesoP = (c) => (c < 0 ? '−' : '') + '₱' + (Math.abs(c || 0) / 100).toLocaleString('en-PH', { minimumFractionDigits: Math.abs(c || 0) % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const toC = (v) => (v === '' || v == null ? null : Math.round(Number(v) * 100));
  // ---------------------------------------------------------------- letters to the owner (only I see mine; only admins read them)
  let lt = null;
  const LT_ABOUT = { owner: '👤 The owner', shop: '🏪 The shop', coworkers: '🤝 Coworkers', other: '💬 Something else' };
  async function loadLetters() { try { lt = await api('/api/staff/letters'); renderLetters(); } catch {} }
  function renderLetters() {
    const L = lt?.letters || [];
    $('#ltMineBox').hidden = !L.length; $('#ltCount').textContent = L.length;
    $('#ltMine').innerHTML = L.map((l) => `<article class="lt-card"><div class="lt-meta"><span>${esc(new Date(l.createdAt).toLocaleString('en-PH', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span>
      <span class="att-chip ${l.read ? 'ok' : 'pending'}">${l.read ? 'Read by the owner' : 'Not read yet'}</span></div>
      <p class="lt-tags">${l.about.map((a) => esc(LT_ABOUT[a] || a)).join(' · ')}</p>
      ${l.likes ? `<p><b>👍 Like:</b> ${esc(l.likes)}</p>` : ''}${l.dislikes ? `<p><b>👎 Don't like:</b> ${esc(l.dislikes)}</p>` : ''}${l.ideas ? `<p><b>💡 Ideas:</b> ${esc(l.ideas)}</p>` : ''}
      ${l.read ? '' : `<button class="linkbtn" type="button" data-ltdel="${esc(l.id)}">Take it back</button>`}</article>`).join('');
  }
  $('#ltForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const about = [...document.querySelectorAll('#ltForm .lt-about input:checked')].map((i) => i.value);
    const b = { about, likes: $('#ltLikes').value, dislikes: $('#ltDislikes').value, ideas: $('#ltIdeas').value };
    $('#ltNote').textContent = ''; $('#ltSend').disabled = true;
    try {
      await api('/api/staff/letters', { method: 'POST', body: b });
      $('#ltForm').reset(); toast('Sent. Only the owner will read it.'); $('#ltNote').textContent = '✓ Sent to the owner.'; loadLetters();
    } catch (err) { $('#ltNote').textContent = err.message; }
    $('#ltSend').disabled = false;
  });
  $('#ltMine').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ltdel]'); if (!b || !confirm('Take this letter back? The owner won\'t see it.')) return;
    try { await api('/api/staff/letters', { method: 'DELETE', body: { id: b.dataset.ltdel } }); toast('Letter taken back'); loadLetters(); } catch (err) { toast(err.message); }
  });

  async function loadSR() { try { sr = await api('/api/staff/salesreport'); renderSR(); } catch (err) { if (err.status !== 401) $('#srBox').hidden = true; } }
  function renderSR() {
    $('#srBox').hidden = false;
    $('#ptRepDot').hidden = !sr.current; // a report is open: dot on the Report tab
    const c = sr.current;
    if (!c) return renderSRStart();
    const qty = Object.fromEntries((c.items || []).map(i => [i.id, i.qty]));
    const cats = [...new Set(sr.drinks.map(d => d.catLabel))];
    const sup = Object.fromEntries((c.supplies || []).map(x => [x.id, x]));
    $('#srBody').innerHTML = `
      <p class="sr-where">📍 <b>${esc(c.locationName)}</b> · started ${fmtTime(c.openedAt)} · opening cash <b>${pesoP(c.openingCents)}</b></p>
      <details class="sr-sec" open><summary><b>🥤 Drinks sold</b> <span class="hint" id="srCups"></span></summary>
        <input type="search" id="srFind" placeholder="Find a drink" class="sr-find" autocomplete="off">
        <div class="sr-drinks" id="srDrinks">${cats.map(cl => { const ds = sr.drinks.filter(d => d.catLabel === cl), n = ds.reduce((a, d) => a + (qty[d.id] || 0), 0);
          return `<details class="sr-grp" ${n ? 'open' : ''}><summary><b>${esc(cl)}</b><span class="sr-grp-n" data-grpn>${n || ''}</span></summary>` + ds.map(d => `
          <div class="sr-d" data-d="${esc(d.id)}" data-name="${esc(d.name.toLowerCase())}"><span><b>${esc(d.name)}</b><small>${d.oz ? d.oz + ' oz · ' : ''}${pesoP(d.price)}</small></span>
            <span class="sr-step"><button type="button" data-q="-1" aria-label="One less">−</button><input type="number" inputmode="numeric" min="0" step="1" value="${qty[d.id] || ''}" placeholder="0" data-qty aria-label="${esc(d.name)} sold"><button type="button" data-q="1" aria-label="One more">+</button></span></div>`).join('') + '</details>'; }).join('')}</div></details>
      <details class="sr-sec" open><summary><b>💵 Money</b></summary>
        <div class="sr-money">
          <label>GCash total (₱)<input type="number" inputmode="decimal" min="0" step="0.01" id="srGcash" value="${c.gcashCents ? c.gcashCents / 100 : ''}" placeholder="0"></label>
          <label>Maya total (₱)<input type="number" inputmode="decimal" min="0" step="0.01" id="srMaya" value="${c.mayaCents ? c.mayaCents / 100 : ''}" placeholder="0"></label>
          <label>Cash in the drawer now (₱)<input type="number" inputmode="decimal" min="0" step="0.01" id="srClosing" value="${c.closingCents != null ? c.closingCents / 100 : ''}" placeholder="count it at the end"></label>
        </div>
        <h4 class="sr-cat">Cash out <small class="hint">(money taken from the drawer: ice, supplies, personal…)</small></h4>
        <div id="srOuts">${(c.cashOuts || []).map(srOut).join('')}</div>
        <button type="button" class="linkbtn" id="srAddOut">+ Add cash out</button></details>
      <details class="sr-sec" open><summary><b>📦 Supplies</b> <span class="hint">(cups, lids, milk…)</span></summary>
        <div class="sr-sup"><span class="sr-sup-h">Item</span><span class="sr-sup-h">Start</span><span class="sr-sup-h">Received</span><span class="sr-sup-h">Left</span><span class="sr-sup-h">Used</span>
        ${sr.supplies.map(x => { const v = sup[x.id] || {}; return `<span data-sup="${esc(x.id)}"><b>${esc(x.name)}</b><small>${esc(x.unit)}</small></span>
          <input type="number" min="0" step="any" inputmode="decimal" data-sk="start" data-sid="${esc(x.id)}" value="${v.start ?? ''}" aria-label="${esc(x.name)} at the start"${v.locked ? ' readonly class="sr-locked" title="Already counted in the system. Ask an admin to change it."' : ''}>
          <input type="number" min="0" step="any" inputmode="decimal" data-sk="added" data-sid="${esc(x.id)}" value="${v.added || ''}" placeholder="0" aria-label="${esc(x.name)} received">
          ${SR_CUPS[x.id] ? `<b class="sr-auto" data-autoleft="${esc(x.id)}" title="Worked out: start + received − cups for the drinks you sold">—</b>` : `<input type="number" min="0" step="any" inputmode="decimal" data-sk="end" data-sid="${esc(x.id)}" value="${v.end ?? ''}" aria-label="${esc(x.name)} left now">`}
          <b class="sr-used" data-used="${esc(x.id)}"></b>`; }).join('')}</div>
        <p class="hint sr-sup-hint">🔒 Start counts already in the system are locked. 🥤 Cups are worked out from the drinks you sold (16 / 18 / 22 oz), so you don't need to count them.</p></details>
      <label class="sr-note">Note <small class="hint">(anything your admin should know)</small><textarea id="srNote" rows="2" maxlength="500">${esc(c.note || '')}</textarea></label>
      <div class="sr-sum" id="srSum"></div>
      <div class="sr-btns"><button class="btn ghost" type="button" id="srSave">💾 Save</button><button class="btn" type="button" id="srSubmit">✅ Submit report</button></div>
      <p class="note" id="srNoteMsg" role="status"></p>`;
    srCalc();
  }
  const srOut = (o = {}) => `<div class="sr-out"><select data-oc>${sr.cashOutCategories.map(k => `<option ${k === (o.category || 'Supplies') ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
    <input type="number" inputmode="decimal" min="0" step="0.01" data-oa value="${o.cents ? o.cents / 100 : ''}" placeholder="₱" aria-label="Amount"><input data-on maxlength="120" value="${esc(o.note || '')}" placeholder="What for?" aria-label="What for"><button type="button" class="x sm" data-orm aria-label="Remove">×</button></div>`;
  function renderSRStart() {
    const loc0 = sr.recent[0]?.location || sr.locations[0]?.key;
    $('#srBody').innerHTML = `<p class="hint">Start your report when your shift begins: count the cash in the drawer and your supplies. At the end, enter what you sold and submit.</p>
      <div class="chips sr-locs" role="radiogroup" aria-label="Where are you working?">${sr.locations.map(l => `<button type="button" data-loc="${esc(l.key)}" aria-pressed="${l.key === loc0}">${esc(l.name)}</button>`).join('')}</div>
      <label class="sr-open">Cash in the drawer now (₱)<input type="number" inputmode="decimal" min="0" step="0.01" id="srOpening" placeholder="e.g. 1000"></label>
      <div class="sr-sup sr-sup-start" id="srStartSup"></div>
      <button class="btn" type="button" id="srStart">▶ Start my shift report</button>
      <p class="note" id="srNoteMsg" role="status"></p>
      ${sr.recent.length ? `<h4 class="sr-cat">My recent reports</h4><div class="sr-recent">${sr.recent.map(r => `<div><span>${esc(fmtDate(r.date))} · ${esc(r.locationName)}</span><span>${r.totals.cups} drinks · ${pesoP(r.totals.salesCents)}</span><b class="${r.totals.overShortCents < 0 ? 'bad' : ''}">${r.status === 'reviewed' ? '✓ reviewed' : 'submitted'}${r.totals.overShortCents ? ` · ${r.totals.overShortCents > 0 ? '+' : ''}${pesoP(r.totals.overShortCents)}` : ''}</b></div>`).join('')}</div>` : ''}`;
    srStartSupplies(loc0);
  }
  function srStartSupplies(loc) {
    $('#srStartSup').dataset.loc = loc;
    $('#srStartSup').innerHTML = `<span class="sr-sup-h">Supplies now</span><span class="sr-sup-h">Count</span>` + sr.supplies.map(x => `<span><b>${esc(x.name)}</b><small>${esc(x.unit)}</small></span>
      <input type="number" min="0" step="any" inputmode="decimal" data-start="${esc(x.id)}" value="${x.stock[loc] ?? ''}" placeholder="count" aria-label="${esc(x.name)} now"${x.stock[loc] != null ? ' readonly class="sr-locked" title="Already counted in the system"' : ''}>`).join('')
      + '<p class="hint sr-sup-hint">🔒 Already counted in the system (locked). Count only the empty ones.</p>';
  }
  const SR_OZ = { 16: 'cup-16', 18: 'cup-18', 22: 'cup-22' }, SR_CUPS = { 'cup-16': 1, 'cup-18': 1, 'cup-22': 1 }; // cups by drink size
  function srForm() {
    return {
      id: sr.current.id,
      items: [...document.querySelectorAll('#srDrinks [data-d]')].map(r => ({ id: r.dataset.d, qty: +r.querySelector('[data-qty]').value || 0 })).filter(i => i.qty),
      gcash: $('#srGcash').value, maya: $('#srMaya').value, closingCash: $('#srClosing').value, note: $('#srNote').value,
      cashOuts: [...document.querySelectorAll('#srOuts .sr-out')].map(o => ({ category: o.querySelector('[data-oc]').value, amount: o.querySelector('[data-oa]').value, note: o.querySelector('[data-on]').value })).filter(o => o.amount !== ''),
      supplies: sr.supplies.map(x => { const g = (k) => { const v = document.querySelector(`[data-sk="${k}"][data-sid="${x.id}"]`).value; return v === '' ? null : +v; }; return { id: x.id, start: g('start'), added: g('added') || 0, end: SR_CUPS[x.id] ? null : g('end') }; }),
    };
  }
  function srCalc() {
    const f = srForm(), price = Object.fromEntries(sr.drinks.map(d => [d.id, d.price]));
    const sales = f.items.reduce((a, i) => a + i.qty * (price[i.id] || 0), 0), cups = f.items.reduce((a, i) => a + i.qty, 0);
    const outs = f.cashOuts.reduce((a, o) => a + (toC(o.amount) || 0), 0), ew = (toC(f.gcash) || 0) + (toC(f.maya) || 0);
    const closing = toC(f.closingCash), open = sr.current.openingCents;
    const cashSales = closing == null ? null : closing - open + outs, collected = cashSales == null ? null : cashSales + ew, diff = collected == null ? null : collected - sales;
    const expected = open + Math.max(0, sales - ew) - outs;
    $('#srCups').textContent = `· ${cups} drink${cups === 1 ? '' : 's'} · ${pesoP(sales)}`;
    document.querySelectorAll('#srDrinks .sr-grp').forEach(g => { const n = [...g.querySelectorAll('[data-qty]')].reduce((a, i) => a + (+i.value || 0), 0); g.querySelector('[data-grpn]').textContent = n || ''; });
    $('#srSum').innerHTML = `<div><span>Sales (menu prices)</span><b>${pesoP(sales)}</b></div><div><span>GCash + Maya</span><b>${pesoP(ew)}</b></div>
      <div><span>Cash out</span><b>${pesoP(outs)}</b></div><div><span>Cash expected in the drawer</span><b>${pesoP(expected)}</b></div>
      ${diff == null ? '<div class="sr-wait"><span>Count the cash in the drawer to see if it balances</span></div>' : `<div class="sr-diff ${diff < 0 ? 'short' : diff > 0 ? 'over' : 'even'}"><span>${diff < 0 ? 'Short' : diff > 0 ? 'Over' : 'Balanced ✓'}</span><b>${diff ? pesoP(Math.abs(diff)) : ''}</b></div>`}`;
    const oz = Object.fromEntries(sr.drinks.map(d => [d.id, d.oz])), cupUse = {};
    for (const i of f.items) { const c = SR_OZ[oz[i.id]]; if (c) cupUse[c] = (cupUse[c] || 0) + i.qty; }
    for (const x of f.supplies) {
      const el = document.querySelector(`[data-used="${x.id}"]`);
      if (SR_CUPS[x.id]) { const u = cupUse[x.id] || 0, left = document.querySelector(`[data-autoleft="${x.id}"]`); if (el) el.textContent = String(u); if (left) { const l = x.start == null ? null : x.start + x.added - u; left.textContent = l == null ? '—' : String(l); left.classList.toggle('bad', l != null && l < 0); } continue; }
      if (el) el.textContent = x.start != null && x.end != null ? String(Math.round((x.start + x.added - x.end) * 100) / 100) : '';
    }
  }
  async function srSave(submit = false) {
    if (srBusy) return; srBusy = true; clearTimeout(srTimer);
    const n = $('#srNoteMsg'); n.classList.remove('err');
    try {
      sr = await api('/api/staff/salesreport', { method: submit ? 'POST' : 'PUT', body: { ...srForm(), ...(submit ? { action: 'submit' } : {}) } });
      $('#srSaved').textContent = submit ? '' : `Saved ${fmtTime(new Date())}`;
      if (submit) { renderSR(); toast('✅ Shift report submitted. Thank you!'); }
    } catch (err) { if (n) { n.textContent = err.message; n.classList.add('err'); } }
    srBusy = false;
  }
  $('#srBody').addEventListener('click', async (e) => {
    const t = e.target;
    const step = t.closest('[data-q]'); if (step) { const i = step.parentElement.querySelector('[data-qty]'); i.value = Math.max(0, (+i.value || 0) + +step.dataset.q) || ''; srCalc(); srLater(); return; }
    if (t.closest('[data-loc]')) { document.querySelectorAll('[data-loc]').forEach(b => b.setAttribute('aria-pressed', String(b === t.closest('[data-loc]')))); srStartSupplies(t.closest('[data-loc]').dataset.loc); return; }
    if (t.id === 'srAddOut') { $('#srOuts').insertAdjacentHTML('beforeend', srOut()); $('#srOuts .sr-out:last-child [data-oa]').focus(); return; }
    if (t.closest('[data-orm]')) { t.closest('.sr-out').remove(); srCalc(); srLater(); return; }
    if (t.id === 'srSave') return srSave(false);
    if (t.id === 'srSubmit') { if (confirm('Submit your shift report? You can\'t change it after (your admin can reopen it).')) srSave(true); return; }
    if (t.id === 'srStart') {
      const n = $('#srNoteMsg'); n.classList.remove('err');
      const loc = document.querySelector('[data-loc][aria-pressed="true"]')?.dataset.loc;
      try {
        sr = await api('/api/staff/salesreport', { method: 'POST', body: { action: 'open', location: loc, openingCash: $('#srOpening').value,
          supplies: [...document.querySelectorAll('[data-start]')].map(i => ({ id: i.dataset.start, start: i.value === '' ? null : +i.value })) } });
        renderSR(); toast('Shift report started');
      } catch (err) { n.textContent = err.message; n.classList.add('err'); }
    }
  });
  const srLater = () => { if (!sr?.current) return; clearTimeout(srTimer); $('#srSaved').textContent = 'Saving…'; srTimer = setTimeout(() => srSave(false), 1500); }; // drafts save by themselves
  $('#srBody').addEventListener('input', (e) => {
    if (e.target.id === 'srFind') { const q = e.target.value.trim().toLowerCase(); document.querySelectorAll('#srDrinks .sr-grp').forEach(g => { let any = false; g.querySelectorAll('[data-d]').forEach(r => { r.hidden = !!q && !r.dataset.name.includes(q); if (!r.hidden) any = true; }); g.hidden = !any; if (q) g.open = any; }); return; }
    if (sr?.current && !e.target.closest('.sr-open')) { srCalc(); srLater(); }
  });

  // back to the app after a while → refresh (times and statuses change)
  document.addEventListener('visibilitychange', () => { if (!document.hidden && me && !$('#vHome').hidden) load(); else gpsWatch(); });
  boot();
})();
