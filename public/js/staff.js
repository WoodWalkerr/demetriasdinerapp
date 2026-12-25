// Demetria's Diner staff admin: board, POS, orders, shift, products, sales, settings, users.
(() => {
  // ===================================================================== helpers
  const $ = (q, el = document) => el.querySelector(q);
  const $$ = (q, el = document) => [...el.querySelectorAll(q)];
  const money = (c) => (c < 0 ? '−' : '') + '₱' + (Math.abs(c || 0) / 100).toLocaleString('en-PH', { minimumFractionDigits: Math.abs(c || 0) % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const toCents = (v) => { const n = Math.round(parseFloat(String(v).replace(/,/g, '')) * 100); return Number.isFinite(n) ? n : null; };
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (v) => new Date(v).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const fmtDT = (v) => (v ? new Date(v).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
  const rel = (v) => { const m = Math.round((new Date(v) - Date.now()) / 60000); return m > 0 ? `in ${m} min` : m === 0 ? 'now' : `${-m} min late`; };
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
  const PAY = { sd: 'Salary deduction', cash: 'Cash', gcash: 'GCash', paymaya: 'Maya', card: 'Card', counter: 'Counter', qrph: 'GCash/Maya QR', split: 'Split' };
  const PAYST = { paid: 'Paid', pending: 'Waiting', unpaid: 'Unpaid', refunded: 'Refunded', expired: 'Expired', failed: 'Failed', voided: 'Voided', awaiting_proof: 'Not paid yet', submitted: 'Check ref', rejected: 'Not received' };
  const STATUS = { new: 'New', making: 'Making', ready: 'Ready', delivering: 'Out for delivery', done: 'Done', cancelled: 'Cancelled' };
  let CAT = {}; // category names come from the server (lib/menu.js)
  const FOOD_CATS = ['silog', 'snacks', 'food', 'pastries'];
  const kindOf = (cat) => window.__catKinds?.[cat] || (FOOD_CATS.includes(cat) ? 'food' : cat === 'others' ? 'plain' : 'drink'); // your categories' types come from the server
  const groupsFor = (cat) => ({ food: ['food', 'packaging'], drink: ['drink', 'packaging'], plain: [] })[kindOf(cat)];
  const pct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`);
  // Happy hour: same rules as the server (lib/time.js). The server always re-checks the price.
  const cafeClock = (d, tz) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz || 'Asia/Manila', hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(x => [x.type, x.value])); return { dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), min: +p.hour * 60 + +p.minute }; };
  const hm = (s) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
  const promoOn = (p, t, tz) => { const { dow, min } = cafeClock(t, tz), f = hm(p.from), to = hm(p.to); return f < to ? p.days.includes(dow) && min >= f && min < to : (p.days.includes(dow) && min >= f) || (p.days.includes((dow + 6) % 7) && min < to); };
  const promoFor = (item, promos, t = new Date(), tz) => {
    if (!item || item.price == null) return null;
    let best = null;
    for (const p of promos || []) {
      if (p.cats?.length && !p.cats.includes(item.cat)) continue;
      if (p.icedOnly && !(kindOf(item.cat) === 'drink' && !item.hot)) continue;
      if (!promoOn(p, t, tz)) continue;
      const off = Math.min(item.price, Math.round((item.price * p.pct) / 10000) * 100);
      if (off > 0 && (!best || off > best.off)) best = { promo: p, off };
    }
    return best;
  };
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  // Buy 1 Take 1: same rules as the server (lib/deals.js). The server always re-checks.
  const dealOn = (d, t = new Date()) => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: catalog.tz || 'Asia/Manila' }).format(new Date(t - 4 * 3600e3)); // business date
    return !(d.startsOn && day < d.startsOn) && !(d.endsOn && day > d.endsOn) && !(d.days?.length && !d.days.includes(cafeClock(t, catalog.tz).dow));
  };
  function applyDeals(lines, deals) {
    const used = new Map(), applied = [], waiting = [], lineOff = new Map(), lineDeal = new Map(); let total = 0;
    for (const d of deals || []) {
      const units = [];
      lines.forEach((l, i) => { if (!d.productIds.includes(l.id)) return; const base = l.unitCents - (l.addons || []).reduce((a, x) => a + (x.cents || 0), 0); for (let k = used.get(i) || 0; k < l.qty; k++) units.push({ i, base }); });
      units.sort((a, b) => b.base - a.base);
      let pairs = Math.floor(units.length / 2); if (d.maxPairs) pairs = Math.min(pairs, d.maxPairs);
      let off = 0;
      for (let p = 0; p < pairs; p++) {
        const a = units[2 * p], b = units[2 * p + 1], save = a.base + b.base - (d.pairCents != null ? Math.min(d.pairCents, a.base + b.base) : a.base);
        off += save; used.set(a.i, (used.get(a.i) || 0) + 1); used.set(b.i, (used.get(b.i) || 0) + 1);
        // Show the saving on the cart line: on the cheaper item first (that's the "take 1"), any rest on the other one.
        const onB = Math.min(save, b.base), onA = save - onB;
        lineOff.set(b.i, (lineOff.get(b.i) || 0) + onB); if (onA) lineOff.set(a.i, (lineOff.get(a.i) || 0) + onA);
        lineDeal.set(b.i, d); lineDeal.set(a.i, d);
      }
      if (pairs && off > 0) { applied.push({ id: d.id, title: d.title, pairs, offCents: off }); total += off; }
      if (units.length % 2 === 1 && (!d.maxPairs || pairs < d.maxPairs)) waiting.push(d);
    }
    return { offCents: total, applied, waiting, used, lineOff, lineDeal };
  }
  const fmtWhen = (v) => { const d = new Date(v), t = new Date(); const same = d.toDateString() === t.toDateString(); const tm = new Date(t); tm.setDate(t.getDate() + 1);
    return `${same ? 'Today' : d.toDateString() === tm.toDateString() ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${fmtTime(v)}`; };

  const api = async (path, opts = {}) => {
    const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && !path.endsWith('/login')) { showLogin(); throw Object.assign(new Error(data.error || 'Signed out'), { status: 401 }); }
    if (!r.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: r.status });
    return data;
  };
  let toastT;
  const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3800); };
  const fail = (e) => { if (e.status !== 401) toast(e.message); };
  let ac;
  const chime = (high) => {
    if (!$('#soundToggle').checked) return;
    try {
      ac ||= new (window.AudioContext || window.webkitAudioContext)();
      (high ? [1320, 1760] : [880, 1320]).forEach((f, i) => {
        const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.18;
        o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.4);
      });
    } catch {}
  };
  // ---- New order alert: says "New order! New order!" out loud (browser's built-in voice) and/or a chime.
  //      Settings are saved on this device: Board → Sound / alert style / Repeat until started.
  const alertPrefs = () => ({ style: 'both', repeat: false, ...ls.get('dd-alert', {}) });
  let voice = null;
  const pickVoice = () => {
    try {
      const vs = speechSynthesis.getVoices();
      voice = vs.find(v => v.lang === 'en-PH') || vs.find(v => /^en-US/.test(v.lang) && /samantha|google us|female|zira|aria/i.test(v.name)) || vs.find(v => /^en/.test(v.lang)) || null;
    } catch {}
  };
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.addEventListener?.('voiceschanged', pickVoice); }
  const speak = (text) => {
    if (!('speechSynthesis' in window)) return false;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (voice) u.voice = voice;
      u.lang = voice?.lang || 'en-US'; u.rate = 1; u.pitch = 1.05; u.volume = 1;
      speechSynthesis.speak(u); return true;
    } catch { return false; }
  };
  // Phones and tablets only allow sound after a tap, so the first tap anywhere "unlocks" the voice.
  let voiceReady = false;
  document.addEventListener('pointerdown', () => {
    if (voiceReady) return; voiceReady = true;
    try { ac ||= new (window.AudioContext || window.webkitAudioContext)(); ac.resume?.(); } catch {}
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch {}
  }, { capture: true });
  // A cat "meow", made with the browser's sound engine (no audio file): the pitch rises then falls
  // ("mee-ow") and a sweeping filter shapes the "ee → ow". New order = two meows, message = one short one.
  const meow = (short) => {
    try {
      ac ||= new (window.AudioContext || window.webkitAudioContext)(); ac.resume?.();
      for (const [t0, d, base] of short ? [[0, 0.42, 640]] : [[0, 0.62, 560], [0.72, 0.7, 520]]) {
        const t = ac.currentTime + t0;
        const o = ac.createOscillator(); o.type = 'sawtooth';
        o.frequency.setValueAtTime(base, t);
        o.frequency.linearRampToValueAtTime(base * 1.55, t + d * 0.32);
        o.frequency.exponentialRampToValueAtTime(base * 0.78, t + d);
        const vib = ac.createOscillator(), vg = ac.createGain(); vib.frequency.value = 7; vg.gain.value = base * 0.025;
        vib.connect(vg).connect(o.frequency);
        const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3.5;
        f.frequency.setValueAtTime(700, t); f.frequency.linearRampToValueAtTime(1900, t + d * 0.35); f.frequency.linearRampToValueAtTime(950, t + d);
        const soft = ac.createBiquadFilter(); soft.type = 'lowpass'; soft.frequency.value = 3200;
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1.0, t + 0.07);
        g.gain.setValueAtTime(0.9, t + d * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(f).connect(soft).connect(g).connect(ac.destination);
        o.start(t); o.stop(t + d + 0.05); vib.start(t); vib.stop(t + d + 0.05);
      }
    } catch {}
  };
  const announce = (text, high) => {
    if (!$('#soundToggle').checked) return;
    const st = alertPrefs().style, cat = st === 'meow' || st === 'meowonly';
    if (cat) meow(high); else if (st !== 'voice') chime(high);
    if (st === 'both' || st === 'voice' || st === 'meow') setTimeout(() => speak(text), st === 'voice' ? 0 : cat ? (high ? 550 : 1500) : 450);
  };
  const payBadge = (o) => {
    const parts = o.paymentMethod === 'sd' ? `SD · ${o.payments?.[0]?.ref || 'employee'}` : o.source === 'pos' && o.paymentMethod === 'counter' && o.paymentStatus !== 'paid' ? 'Pay later' : (o.payments || []).length > 1 ? o.payments.map(p => PAY[p.method] || p.method).join(' + ') : o.paymentMethod === 'qrph' && o.qrWallet ? `${o.qrWallet === 'maya' ? 'Maya' : 'GCash'} QR` : PAY[o.paymentMethod] || o.paymentMethod;
    return `<span class="pay-badge">${o.source === 'pos' ? 'POS · ' : ''}${esc(parts)} <span class="pill ${o.paymentStatus}">${PAYST[o.paymentStatus] || o.paymentStatus}</span></span>`;
  };
  const promoTag = (i) => (i.promo ? `<small class="promo-t">${esc(i.promo.name)} −${money(i.promo.offCents)}${i.qty > 1 ? ' each' : ''}</small>` : '');
  const CUPN = { glass: 'Glassware', 'cup-16': '16 oz cup', 'cup-18': '18 oz cup', 'cup-22': '22 oz cup', none: 'No cup' };
  const cupTag = (i) => (i.oz ? `<small class="sz">${i.oz} oz${i.cup ? ` · ${i.cup === 'glass' ? '🥛' : '🥤'} ${CUPN[i.cup] || i.cup}` : i.serve ? ` · ${i.serve === 'glass' ? 'Glass' : 'Cup'}` : ''}</small>` : '');
  const autoCupOf = (cat, type) => { const z = catalog?.sizes?.[cat]; if (!z?.oz) return null; return type === 'dine-in' && z.serve === 'glass' ? 'glass' : z.oz <= 16 ? 'cup-16' : z.oz <= 18 ? 'cup-18' : 'cup-22'; };
  const itemLine = (i) => `${i.qty} × ${esc(i.name)}${cupTag(i)}${i.opts ? `<small>${esc(i.opts)}</small>` : ''}${promoTag(i)}${(i.addons || []).length ? `<small class="adds">+ ${i.addons.map(a => esc(a.name)).join(', ')}</small>` : ''}${i.note ? `<small class="item-note">📝 ${esc(i.note)}</small>` : ''}`;
  const itemsText = (o) => o.items.map(i => `${i.qty}× ${esc(i.name)}${(i.addons || []).length ? ' +' + i.addons.length : ''}`).join(', ');

  // ===================================================================== state
  let me = null, perms = new Set(), settings = null, catalog = { products: [], addons: [] };
  let board = null, seen = null, seenMsgs = null, timer = null, lastTouch = Date.now(), lastChange = Date.now(), resting = false;
  // Closed hours: while the shop is closed (plus 20 minutes before opening / after closing) and nobody is using the
  // screen, the app stops asking the server, so the database can sleep (saves its monthly compute hours).
  // Any tap, or coming back to the tab, checks again right away.
  const PREP = 20 * 60e3;
  const shopAwake = () => { const W = board?.shop; if (W === undefined || W === null) return true; const t = Date.now(); return W.some(w => t >= w.s - PREP && t < w.e + PREP); };
  const nextOpening = () => (board?.shop || []).map(w => w.s - PREP).find(x => x > Date.now());
  ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { lastTouch = Date.now(); if (resting) wakeBoard(); }, { passive: true }));
  const busy = new Set();
  const cache = new Map();
  const remember = (list) => list.forEach(o => cache.set(o.id, o));
  const can = (p) => perms.has(p);
  let roPerms = new Set();
  const canEdit = (p) => can(p) && !roPerms.has(p); // view-only areas (Admin role): see, don't change

  // ===================================================================== auth
  function showLogin() {
    clearTimeout(timer); timer = null; me = null;
    $('#app').hidden = true; $('#loginView').hidden = false; setTimeout(() => $('#uname').focus(), 50);
  }
  function setMe(d) {
    me = d; perms = new Set(d.user.perms); roPerms = new Set(d.user.viewOnly || []);
    applyTheme(d.user.theme || 'auto');
    $('#userName').textContent = d.user.name;
    $('#userRole').textContent = `${d.roles[d.user.role]?.label || d.user.role} · @${d.user.username}`;
    $$('.tabs a').forEach(a => { a.hidden = !!a.dataset.perm && !can(a.dataset.perm); });
    $$('[data-admin]').forEach(el => { el.hidden = d.user.role !== 'admin'; }); // letters + locations: admins only
    if (d.user.role === 'admin') loadLetters(true);
    alSince = null; pollAlerts(); clearInterval(alPoll); alPoll = setInterval(() => { if (!document.hidden) pollAlerts(); }, 5000);
    if (can('sales')) { checkSRPending(true); clearInterval(srPoll); srPoll = setInterval(() => { if (!document.hidden) checkSRPending(); }, 60000); }
    $$('[data-perm-box]').forEach(el => { el.hidden = !can(el.dataset.permBox) || (el.hasAttribute('data-edit') && !canEdit(el.dataset.permBox)); });
    markViewOnly();
    $$('#sideNav .side-g').forEach(g => { g.hidden = !g.querySelector('a:not([hidden])'); }); // no empty headings
    $$('[data-perm-opt]').forEach(o => { o.hidden = o.disabled = !canEdit(o.dataset.permOpt); });
    updateShiftUi(); pushRefresh();
  }
  // a view-only area: a banner at the top, and its edit buttons hidden (the server refuses changes anyway)
  function markViewOnly() {
    $$('.tabs a[data-tab][data-perm]').forEach(a => {
      const v = $('#view-' + a.dataset.tab); if (!v) return;
      const ro = can(a.dataset.perm) && roPerms.has(a.dataset.perm);
      v.classList.toggle('is-ro', ro);
      let bn = v.querySelector(':scope > .wrap > .ro-banner, :scope > .ro-banner');
      if (ro && !bn) { bn = document.createElement('p'); bn.className = 'ro-banner'; bn.setAttribute('role', 'note'); bn.innerHTML = '👁 <span><b>View only.</b> You can look at everything here, but you can\'t change it. Ask the super admin if you need edit access.</span>'; (v.querySelector(':scope > .wrap') || v).prepend(bn); }
      if (!ro && bn) bn.remove();
    });
  }
  function updateShiftUi() {
    const s = me?.shift;
    $('#shiftPill').classList.toggle('on', !!s);
    $('#shiftPillT').textContent = s ? `Shift since ${fmtTime(s.openedAt)}` : 'No shift open';
    $('#shiftBanner').hidden = !!s;
    $('#posShiftBanner').hidden = !!s;
    renderTicket();
  }
  async function showApp(d) {
    if (!d.user.perms.length) { location.replace('/portal'); return; } // employees (time in / out only) use the portal
    setMe(d);
    $('#loginView').hidden = true; $('#app').hidden = false;
    try { ac ||= new (window.AudioContext || window.webkitAudioContext)(); } catch {}
    firstBuild = d.build; dataV = d.v;
    await Promise.all([loadCatalog(), loadSettings()]);
    route();
    await refreshBoard();
    // every 4 s while people are using it or orders are moving; every 15 s after 5 quiet minutes (nights, slow hours)
    clearTimeout(timer);
    timer = setTimeout(boardTick, 4000);
    checkMilestones();
  }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#loginBtn'), note = $('#loginNote');
    btn.disabled = true; note.textContent = ''; note.classList.remove('err');
    try {
      const d = await api('/api/staff/login', { method: 'POST', body: { username: $('#uname').value, password: $('#pw').value } });
      $('#pw').value = ''; seen = null; seenMsgs = null; await showApp(d);
    } catch (err) { note.textContent = err.message; note.classList.add('err'); }
    btn.disabled = false;
  });
  $('#userBtn').onclick = (e) => { e.stopPropagation(); const p = $('#userPop'); p.hidden = !p.hidden; $('#userBtn').setAttribute('aria-expanded', String(!p.hidden)); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.user-menu')) $('#userPop').hidden = true; });
  $('#logoutBtn').onclick = async () => { await fetch('/api/staff/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {}); showLogin(); };
  $('#pwBtn').onclick = () => { $('#userPop').hidden = true; $('#pwForm').reset(); $('#pwNote').textContent = ''; $('#pwDlg').showModal(); };
  $('#pwClose').onclick = () => $('#pwDlg').close();
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/staff/me', { method: 'PUT', body: { currentPassword: $('#pwOld').value, newPassword: $('#pwNew').value } }); $('#pwDlg').close(); toast('Password changed'); }
    catch (err) { $('#pwNote').textContent = err.message; $('#pwNote').classList.add('err'); }
  });

  // ===================================================================== theme (light / dark), saved on the account
  const prefersDark = () => window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  function applyTheme(t) {
    const root = document.documentElement;
    if (t === 'dark' || t === 'light') root.setAttribute('data-theme', t); else root.removeAttribute('data-theme');
    try { localStorage.setItem('dd-theme', t); } catch {}
    const dark = t === 'dark' || (t !== 'light' && prefersDark());
    $('#themeBtn').textContent = dark ? '☀' : '🌙';
    $('#themeBtn').setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    $$('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === t)));
    if (dash && !$('#view-sales').hidden) drawChart();
  }
  async function setTheme(t) {
    applyTheme(t);
    if (me) { me.user.theme = t; try { await api('/api/staff/me', { method: 'PUT', body: { theme: t } }); } catch {} }
  }
  $('#themeBtn').onclick = () => { const cur = document.documentElement.getAttribute('data-theme') || (prefersDark() ? 'dark' : 'light'); setTheme(cur === 'dark' ? 'light' : 'dark'); };
  $$('[data-theme-set]').forEach(b => b.onclick = () => setTheme(b.dataset.themeSet));

  // ===================================================================== tabs
  const TABS = ['board', 'pos', 'orders', 'shift', 'products', 'sales', 'finance', 'settings', 'users', 'activity', 'attendance', 'schedules', 'payroll', 'letters', 'reports', 'emails'];
  function route() {
    if (location.hash === '#low') { history.replaceState(null, '', location.pathname); openLow(); } // opened from a low stock notification
    let tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'board';
    const link = $(`.tabs a[data-tab="${tab}"]`);
    if (link?.hidden) tab = $$('.tabs a').find(a => !a.hidden)?.dataset.tab || 'board'; // first tab this person may use
    TABS.forEach(t => { $('#view-' + t).hidden = t !== tab; });
    $$('.tabs a').forEach(a => a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
    const cur = $(`.tabs a[data-tab="${tab}"]`); $('#sideCur').textContent = cur ? cur.childNodes[1]?.textContent.trim() || '' : ''; sideMenu(false);
    ({ orders: loadHistory, shift: () => { loadShift(); loadCashSum(); loadClosing(); }, reports: () => { loadSRS(); checkSRPending(); }, sales: () => { loadDashboard(); loadReport(); loadRep(); loadLocSales(); loadTimes(); }, finance: () => { loadFinance(); loadExr(); }, products: (...a) => { pushRefresh(); return renderProducts(...a); }, users: loadUsers, settings: () => { renderSettings(); loadCodes(); loadDeals(); }, pos: renderPosMenu, activity: loadActivity, letters: () => loadLetters(), emails: () => loadEmails(true), attendance: loadAttendance, schedules: () => loadSchedules(), payroll: () => { loadPayroll(pyPeriod); loadPyHist(); } }[tab] || (() => {}))();
  }
  window.addEventListener('hashchange', route);
  // ---- sidebar: always there on wide screens; on phones and tablets ☰ slides it in
  function sideMenu(open) {
    document.body.classList.toggle('side-open', open);
    $('#sideScrim').hidden = !open; $('#sideBtn').setAttribute('aria-expanded', String(open));
  }
  $('#sideBtn').onclick = () => sideMenu(!document.body.classList.contains('side-open'));
  $('#sideScrim').onclick = () => sideMenu(false);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('side-open')) sideMenu(false); });

  // ===================================================================== ALERTS from the admin: spoken and/or flashed green for 2 s
  let alPoll = null, alSince = null, flashQ = Promise.resolve();
  async function pollAlerts() {
    if (!me) return;
    try {
      const r = await api(`/api/staff/alerts${alSince == null ? '' : `?since=${alSince}`}`);
      if (alSince != null) for (const a of r.alerts) showAlert(a);
      alSince = Math.max(alSince ?? 0, r.latest);
    } catch {}
  }
  const showAlert = (a) => { flashQ = flashQ.then(() => new Promise(done => {   // one after another if several arrive together
    toast(`📣 ${a.from}: ${a.text}`);
    if (a.speak) speak(a.text);
    if (!a.flash) return setTimeout(done, a.speak ? 1500 : 0);
    $('#flashText').textContent = a.text; $('#flashFrom').textContent = `📣 ${a.from}`;
    const f = $('#flashAlert'); f.hidden = false; f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
    navigator.vibrate?.([120, 80, 120]);
    setTimeout(() => { f.hidden = true; f.classList.remove('go'); done(); }, 2000);
  })); };
  // the admin's window
  async function loadAlertWin() {
    try {
      const d = await api('/api/staff/alerts?history=1');
      $('#alPeople').innerHTML = d.people.map(p => `<label><input type="checkbox" value="${esc(p.id)}"> ${esc(p.name)}</label>`).join('') || '<p class="hint">No other accounts yet.</p>';
      $('#alHist').innerHTML = d.history.map(h => `<div class="al-h"><span>${h.flash ? '⚡' : ''}${h.speak ? '🔊' : ''} ${esc(h.text)}</span><small class="hint">${esc(new Date(h.at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))} · to ${esc(Array.isArray(h.to) ? h.to.join(', ') : h.to)}</small></div>`).join('') || '<p class="hint">Nothing sent yet.</p>';
    } catch (err) { $('#alNote').textContent = err.message; }
  }
  $('#alBtn').onclick = () => { $('#alNote').textContent = ''; $('#alNote').classList.remove('err'); $('#alDlg').showModal(); loadAlertWin(); setTimeout(() => $('#alText').focus(), 50); };
  $('#alClose').onclick = () => $('#alDlg').close();
  $('#alForm').addEventListener('change', e => { if (e.target.name === 'alTo') $('#alPeople').hidden = e.target.value !== 'some'; });
  $('#alTry').onclick = () => { const t = $('#alText').value.trim(); if (!t) return; $('#alDlg').close(); showAlert({ text: t, speak: $('#alSpeak').checked, flash: $('#alFlash').checked, from: 'Preview' }); setTimeout(() => $('#alDlg').showModal(), 2300); };
  $('#alForm').addEventListener('submit', async e => {
    e.preventDefault();
    const some = document.querySelector('input[name="alTo"]:checked').value === 'some';
    const to = some ? $$('#alPeople input:checked').map(i => i.value) : 'all';
    try {
      await api('/api/staff/alerts', { method: 'POST', body: { text: $('#alText').value, speak: $('#alSpeak').checked, flash: $('#alFlash').checked, to } });
      toast(`📣 Sent${some ? ` to ${to.length}` : ' to everyone'}. It shows on their screens within about 5 seconds.`); $('#alText').value = ''; $('#alDlg').close();
    } catch (err) { $('#alNote').textContent = err.message; $('#alNote').classList.add('err'); }
  });

  // ===================================================================== SHIFT REPORTS: badge + pop-up for new submissions
  let srPoll = null, srSeen = null;
  async function checkSRPending(first) {
    if (!me || !can('sales')) return;
    try {
      const p = await api('/api/staff/salesreport?pending=1');
      $('#srBadge').hidden = !p.pending; $('#srBadge').textContent = p.pending;
      const ids = new Set(p.latest.map(x => x.id));
      if (srSeen && !first) { const fresh = p.latest.filter(x => !srSeen.has(x.id)); if (fresh.length) {
        const x = fresh[0]; toast(`🧾 New shift report: ${x.staff} · ${x.location}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ''}. See the Reports tab.`);
        if (!$('#view-reports').hidden) loadSRS(); } }
      srSeen = ids;
    } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSRPending(); });

  // ===================================================================== LETTERS (admin only)
  // Employees write them in /portal; coworkers and managers never see them. Nothing here goes into the Activity log.
  let ltData = null, ltFilter = 'all';
  const LT_ABOUT = { owner: '👤 Owner', shop: '🏪 Shop', coworkers: '🤝 Coworkers', other: '💬 Other' };
  async function loadLetters(badgeOnly) {
    if (me?.user?.role !== 'admin') return;
    try { ltData = await api('/api/staff/letters?all=1'); } catch (err) { if (!badgeOnly) fail(err); return; }
    $('#ltBadge').hidden = !ltData.unread; $('#ltBadge').textContent = ltData.unread;
    if (!badgeOnly || !$('#view-letters').hidden) renderLetters();
  }
  function renderLetters() {
    const L = (ltData?.letters || []).filter(l => ltFilter === 'all' || !l.read);
    $('#ltList').innerHTML = L.length ? L.map(l => `<article class="box lt-card ${l.read ? '' : 'unread'}">
      <div class="lt-meta"><b>${esc(l.writer)}</b>${l.writerRole ? ` <small class="hint">${esc(me.roles?.[l.writerRole]?.label || l.writerRole)}</small>` : ''}<span class="hint">${esc(new Date(l.createdAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span>${l.read ? '' : '<span class="att-chip warn">New</span>'}</div>
      <p class="lt-tags">${l.about.map(a => `<span class="loc-chip">${esc(LT_ABOUT[a] || a)}</span>`).join(' ')}</p>
      ${l.likes ? `<div class="lt-part"><h4>👍 Likes</h4><p>${esc(l.likes)}</p></div>` : ''}${l.dislikes ? `<div class="lt-part"><h4>👎 Doesn't like</h4><p>${esc(l.dislikes)}</p></div>` : ''}${l.ideas ? `<div class="lt-part"><h4>💡 Ideas</h4><p>${esc(l.ideas)}</p></div>` : ''}
      <div class="row-btns"><button class="btn ghost sm" type="button" data-ltread="${esc(l.id)}" data-v="${l.read ? '0' : '1'}">${l.read ? 'Mark unread' : '✓ Mark read'}</button><button class="btn ghost sm danger" type="button" data-ltdel="${esc(l.id)}">Delete</button></div></article>`).join('')
      : `<p class="empty">${ltFilter === 'unread' ? 'No unread letters.' : 'No letters yet. Employees write them from their portal (💌 Letter to the owner).'}</p>`;
  }
  $$('[data-ltf]').forEach(b => b.onclick = () => { ltFilter = b.dataset.ltf; $$('[data-ltf]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); renderLetters(); });
  $('#ltList').addEventListener('click', async e => {
    const r = e.target.closest('[data-ltread]'), d = e.target.closest('[data-ltdel]');
    try {
      if (r) { await api('/api/staff/letters', { method: 'PUT', body: { id: r.dataset.ltread, read: r.dataset.v === '1' } }); await loadLetters(); }
      if (d && confirm('Delete this letter for good?')) { await api('/api/staff/letters', { method: 'DELETE', body: { id: d.dataset.ltdel } }); toast('Letter deleted'); await loadLetters(); }
    } catch (err) { fail(err); }
  });


  // ===================================================================== ATTENDANCE (DTR)
  // Admin view of everyone's time in / out. Employees use /portal. Permission: attendance.
  let att = null, attRange = null;
  const aTime = (t) => (t ? new Date(t).toLocaleTimeString('en-PH', { timeZone: catalog?.tz || 'Asia/Manila', hour: 'numeric', minute: '2-digit' }) : '—');
  const aHm = (m) => (m == null ? '—' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);
  const aT12 = (hhmm) => { const h = +hhmm.slice(0, 2), m = hhmm.slice(3); return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'AM' : 'PM'}`; };
  // ---- date ranges for reports (business days: 4 AM → 4 AM café time)
  const bizToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(Date.now() - 4 * 3600e3));
  const addD = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const RANGES = {
    today: () => [bizToday(), bizToday()], yesterday: () => { const y = addD(bizToday(), -1); return [y, y]; },
    week: () => { const t = bizToday(), back = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7; return [addD(t, -back), t]; },
    month: () => { const t = bizToday(); return [t.slice(0, 8) + '01', t]; },
    lastweek: () => { const t = bizToday(), back = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7, mon = addD(t, -back - 7); return [mon, addD(mon, 6)]; },
    lastmonth: () => { const e = addD(bizToday().slice(0, 8) + '01', -1); return [e.slice(0, 8) + '01', e]; },
  };
  /** A "Today / This week / … + From–To" picker. onChange runs when the user picks; start = the first choice (no reload). */
  function rangeBox(root, onChange, start = 'today') {
    const from = root.querySelector('[data-rf="from"]'), to = root.querySelector('[data-rf="to"]');
    const mark = (k) => root.querySelectorAll('[data-rq]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.rq === k)));
    const put = (k) => { const [a, b] = RANGES[k](); from.value = a; to.value = b; mark(k); };
    put(start);
    root.addEventListener('click', e => { const b = e.target.closest('[data-rq]'); if (b) { put(b.dataset.rq); onChange(); } });
    [from, to].forEach(i => i.addEventListener('change', () => { if (!to.value || (from.value && from.value > to.value)) to.value = from.value; if (!from.value) from.value = to.value; mark(''); onChange(); }));
    return { qs: () => `from=${from.value}&to=${to.value || from.value}`, get: () => ({ from: from.value, to: to.value || from.value }),
      label: () => { const v = { from: from.value, to: to.value || from.value }; return v.from === v.to ? (v.from === bizToday() ? 'today' : aDate(v.from)) : `${aDate(v.from)} – ${aDate(v.to)}`; } };
  }
  const aDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const A_CHIP = { rest: ['Rest day', 'rest'], pending: ['Not in yet', 'pending'], absent: ['Absent', 'bad'], present: ['On time', 'ok'], late: ['Late', 'warn'], working: ['Working', 'ok'], no_timeout: ['No time-out', 'warn'], future: ['', ''] };
  const aChip = (r) => { const [l, c] = r.paused ? ['⏸ On break', 'pending'] : r.status === 'working' && r.presence === 'late' ? ['Working · late', 'warn'] : A_CHIP[r.status] || [r.status, ''];
    return `<span class="att-chip ${c}">${esc(l + (r.completion === 'undertime' ? ' · Undertime' : r.completion === 'complete' && r.overtimeMin ? ' · Overtime' : ''))}</span>`; };
  const aLoc = (r, k) => { const d = r[k + 'DistM'], out = r[k + 'Outside']; return d == null ? '' : ` <small class="${out ? 'warn-t' : 'hint'}" title="Distance from the shop">${out ? '⚠️ ' : '📍'}${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : d + ' m'}</small>`; };
  const aNotes = (r) => esc([...(r.flags || []).filter(f => !/outside the shop area/.test(f)), r.editReason ? `“${r.editReason}”` : ''].filter(Boolean).join(' · '));
  async function loadAttendance() {
    try { att = await api('/api/staff/dtr?view=today'); renderAttToday(); renderAttSettings(); if (!attRange) attQuick('month'); }
    catch (err) { fail(err); }
  }
  function renderAttToday() {
    const o = att.overview, set = att.settings;
    $('#attOffNote').hidden = !!set.enabled; if (!set.enabled) $('#attSetBox').open = true;
    $('#attToday').textContent = `· ${aDate(att.today)}`;
    $('#attKpis').innerHTML = [['Present', o.present, 'ok'], ['On time', o.onTime, 'ok'], ['Late', o.late, o.late ? 'warn' : ''], ['Absent', o.absent, o.absent ? 'bad' : ''], ['Not in yet', o.pending, ''],
      ['Working now', o.working, ''], ['Undertime', o.undertime, o.undertime ? 'warn' : ''], ['Outside area', o.outside, o.outside ? 'warn' : ''], ['No time-out yesterday', o.missedTimeOut, o.missedTimeOut ? 'warn' : '']]
      .map(([k, v, c]) => `<div class="att-kpi ${c}"><b>${v}</b><span>${k}</span></div>`).join('');
    $('#attTodayRows').innerHTML = att.list.map(({ user, row: r, openYesterday }) => `<tr>
      <td><b>${esc(user.name)}</b><small class="hint"> @${esc(user.username)}</small></td><td>${aChip(r)}${r.lateMin ? ` <small class="warn-t">${r.lateMin}m late</small>` : ''}</td>
      <td>${aTime(r.timeIn)}${aLoc(r, 'in')}</td><td>${aTime(r.timeOut)}${aLoc(r, 'out')}</td>
      <td class="num">${r.workedMin != null ? aHm(r.workedMin) : '—'}</td>
      <td><small>${aNotes(r)}${openYesterday ? `${r.flags?.length ? ' · ' : ''}<b class="warn-t">No time-out yesterday</b>` : ''}</small></td>
      <td><button class="linkbtn" type="button" data-afix="${esc(user.id)}" data-adate="${att.today}">Fix</button>${openYesterday ? ` <button class="linkbtn" type="button" data-afix="${esc(user.id)}" data-adate="${addDaysStr(att.today, -1)}">Fix yesterday</button>` : ''}</td></tr>`).join('')
      || '<tr><td colspan="7" class="hint">No employees yet. Add them in Users (role: Employee).</td></tr>';
    const sel = $('#arUser'), cur = sel.value;
    sel.innerHTML = '<option value="">Everyone</option>' + att.schedules.filter(s => s.track).map(s => `<option value="${esc(s.user.id)}">${esc(s.user.name)}</option>`).join('');
    sel.value = att.schedules.some(s => s.user.id === cur) ? cur : '';
  }
  const addDaysStr = (s, n) => { const t = new Date(s + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  function attQuick(k) {
    const today = att?.today || new Date().toISOString().slice(0, 10), [y, m] = today.split('-').map(Number), pad = (n) => String(n).padStart(2, '0');
    const end = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
    let from, to = today;
    if (k === 'week') { const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7; from = addDaysStr(today, -dow); }
    else if (k === 'half1') { from = `${y}-${pad(m)}-01`; to = `${y}-${pad(m)}-15`; }
    else if (k === 'half2') { from = `${y}-${pad(m)}-16`; to = end(y, m); }
    else if (k === 'last') { const ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1; from = `${ly}-${pad(lm)}-01`; to = end(ly, lm); }
    else from = `${y}-${pad(m)}-01`;
    $('#arFrom').value = from; $('#arTo').value = to; loadAttRange();
  }
  $$('[data-arq]').forEach(b => b.onclick = () => attQuick(b.dataset.arq));
  function attLinks() {
    const q = `from=${$('#arFrom').value}&to=${$('#arTo').value}${$('#arUser').value ? `&user=${$('#arUser').value}` : ''}`;
    $('#arXlsx').href = `/api/staff/dtr?format=xlsx&${q}`; $('#arPdf').href = `/api/staff/dtr?format=pdf&${q}`;
    return q;
  }
  async function loadAttRange() {
    if (!$('#arFrom').value || !$('#arTo').value) return toast('Choose the dates.');
    const q = attLinks();
    try { attRange = await api(`/api/staff/dtr?${q}`); } catch (err) { return fail(err); }
    const S = attRange.employees;
    $('#arSummary').innerHTML = S.map(({ user, summary: t }) => `<tr><td><button class="linkbtn" type="button" data-arone="${esc(user.id)}"><b>${esc(user.name)}</b></button></td>
      <td class="num">${t.present}</td><td class="num ${t.late ? 'warn-t' : ''}">${t.late}</td><td class="num ${t.absent ? 'bad' : ''}">${t.absent}</td><td class="num">${t.rest}</td><td class="num ${t.incomplete ? 'warn-t' : ''}">${t.incomplete}</td>
      <td class="num"><b>${aHm(t.workedMin)}</b></td><td class="num">${aHm(t.undertimeMin)}</td><td class="num">${aHm(t.overtimeMin)}</td><td class="num ${t.outside ? 'warn-t' : ''}">${t.outside}</td></tr>`).join('')
      || '<tr><td colspan="10" class="hint">No employees.</td></tr>';
    // daily records: one block per employee (newest first)
    $('#arDetail').innerHTML = S.map(({ user, rows, summary: t }) => `<details class="att-emp" data-emp="${esc(user.id)}" ${S.length === 1 ? 'open' : ''}><summary><b>${esc(user.name)}</b>
        <span class="hint">${t.present} present · ${t.late} late · ${t.absent} absent · ${aHm(t.workedMin)} worked${t.incomplete ? ` · <b class="warn-t">${t.incomplete} no time-out</b>` : ''}</span></summary>
      <div class="table-wrap"><table class="otable att-table"><thead><tr><th>Date</th><th>Status</th><th>Time in</th><th>Time out</th><th class="num">Hours</th><th class="num">Late</th><th class="num">Under</th><th class="num">Over</th><th>Notes</th><th></th></tr></thead><tbody>
      ${rows.filter(r => r.status !== 'future').slice().reverse().map(r => `<tr class="${r.status}"><td>${aDate(r.date)}</td><td>${aChip(r)}</td><td>${aTime(r.timeIn)}${aLoc(r, 'in')}</td><td>${aTime(r.timeOut)}${aLoc(r, 'out')}</td>
        <td class="num">${r.workedMin != null ? aHm(r.workedMin) : '—'}</td><td class="num">${r.lateMin ? r.lateMin + 'm' : ''}</td><td class="num">${r.undertimeMin ? aHm(r.undertimeMin) : ''}</td><td class="num">${r.overtimeMin ? aHm(r.overtimeMin) : ''}</td>
        <td><small>${aNotes(r)}</small></td><td><button class="linkbtn" type="button" data-afix="${esc(user.id)}" data-adate="${r.date}">${r.timeIn ? 'Fix' : 'Add'}</button></td></tr>`).join('')}
      </tbody></table></div></details>`).join('');
  }
  $('#arLoad').onclick = loadAttRange;
  $('#arOpenAll').onclick = () => $$('#arDetail details').forEach(d => { d.open = true; });
  $('#arCloseAll').onclick = () => $$('#arDetail details').forEach(d => { d.open = false; });
  $('#attRefresh').addEventListener('click', e => e.preventDefault()); // inside <summary>: refresh, don't fold
  ['#arFrom', '#arTo', '#arUser'].forEach(s => $(s).addEventListener('change', attLinks));
  $('#arUser').addEventListener('change', loadAttRange);
  $('#attRefresh').onclick = loadAttendance;
  $('#arSummary').addEventListener('click', e => { const b = e.target.closest('[data-arone]'); if (b) { $('#arUser').value = b.dataset.arone; loadAttRange(); } });
  // ---- fix a day (corrections need a reason; they're in the Activity log)
  let afWho = null;
  const findRow = (uid, date) => att?.list.find(x => x.user.id === uid && date === att.today)?.row || attRange?.employees.find(x => x.user.id === uid)?.rows.find(r => r.date === date);
  const hhmmOf = (t) => (t ? new Date(t).toLocaleTimeString('en-GB', { timeZone: catalog?.tz || 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-afix]'); if (!b || !$('#view-attendance').contains(b)) return;
    const uid = b.dataset.afix, date = b.dataset.adate, r = findRow(uid, date);
    afWho = uid;
    $('#afWho').textContent = att.schedules.find(s => s.user.id === uid)?.user.name || 'Employee';
    $('#afDate').value = date; $('#afDate').max = att.today; $('#afIn').value = hhmmOf(r?.timeIn) || r?.start || ''; $('#afOut').value = hhmmOf(r?.timeOut);
    $('#afBreak').value = ''; $('#afBreak').placeholder = r?.pausedMin != null ? `${r.pausedMin} min recorded (${r.pauses || 0} break${r.pauses === 1 ? '' : 's'})` : 'none';
    $('#afWhy').value = ''; $('#afNote').textContent = ''; $('#afDel').hidden = !r?.timeIn;
    $('#attFixDlg').showModal(); setTimeout(() => $('#afWhy').focus(), 50);
  });
  $('#afClose').onclick = () => $('#attFixDlg').close();
  const afterFix = async (msg) => { $('#attFixDlg').close(); toast(msg); await loadAttendance(); if (attRange) loadAttRange(); };
  $('#attFixForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/staff/dtr', { method: 'PUT', body: { userId: afWho, date: $('#afDate').value, timeIn: $('#afIn').value, timeOut: $('#afOut').value, breakMin: $('#afBreak').value, reason: $('#afWhy').value } }); afterFix('Attendance saved'); }
    catch (err) { $('#afNote').textContent = err.message; $('#afNote').classList.add('err'); }
  });
  $('#afDel').onclick = async () => {
    if (!$('#afWhy').value.trim()) { $('#afNote').textContent = 'Write the reason first.'; $('#afNote').classList.add('err'); return $('#afWhy').focus(); }
    if (!confirm('Delete this day\'s time in / out? The day will count as absent (unless it\'s a rest day).')) return;
    try { await api('/api/staff/dtr', { method: 'DELETE', body: { userId: afWho, date: $('#afDate').value, reason: $('#afWhy').value } }); afterFix('Record deleted'); }
    catch (err) { $('#afNote').textContent = err.message; $('#afNote').classList.add('err'); }
  };
  // ---- rules + shop location + schedules
  function renderAttSettings() {
    const s = att.settings;
    if (!document.activeElement?.closest?.('#attSetBox')) {
      $('#asOn').checked = s.enabled; $('#asAfter').value = s.afterDeadline;
      $('#asLoc').checked = s.requireLocation; $('#asRadius').value = s.radiusM; $('#asEarly').value = s.earlyInMin ?? 30; $('#asBlock').checked = s.blockOutside; $('#asPause').value = s.pauseOutside || 'block'; if ($('#asNotes')) $('#asNotes').value = s.guideNotes || '';
    }
    const sh = att.shop;
    $('#asShop').innerHTML = sh ? `Shop location: <b>${sh.lat.toFixed(5)}, ${sh.lng.toFixed(5)}</b> ${sh.from === 'delivery' ? '(the store pin from Delivery settings)' : '(set here)'} · <a href="https://www.google.com/maps?q=${sh.lat},${sh.lng}" target="_blank" rel="noopener">check on the map</a>`
      : '<b class="warn-t">No shop location yet.</b> Stand inside the shop and tap the button below (or set the store pin in Settings → Delivery). Until then, distances can\'t be checked.';
    $('#asSched').innerHTML = att.schedules.map(x => `<tr data-asu="${esc(x.user.id)}"><td><b>${esc(x.user.name)}</b> <small class="hint">@${esc(x.user.username)}</small></td><td><small>${esc(x.user.role)}</small></td>
      <td><label class="switchrow sm"><input type="checkbox" class="toggle" data-ast ${x.track ? 'checked' : ''}> ${x.track ? 'Yes' : 'No'}</label></td></tr>`).join('');
  }
  const saveAttSettings = async (extra = {}) => {
    try {
      const r = await api('/api/staff/dtr', { method: 'PUT', body: { settings: { enabled: $('#asOn').checked, afterDeadline: $('#asAfter').value,
        requireLocation: $('#asLoc').checked, radiusM: $('#asRadius').value, earlyInMin: $('#asEarly').value, blockOutside: $('#asBlock').checked, pauseOutside: $('#asPause').value, ...($('#asNotes') ? { guideNotes: $('#asNotes').value } : {}), ...extra } } });
      Object.assign(att, r); document.activeElement?.blur?.(); renderAttSettings(); renderAttToday(); toast('Attendance rules saved'); loadAttendance();
    } catch (err) { fail(err); }
  };
  $('#asSave').onclick = () => saveAttSettings();
  $('#asOn').onchange = () => saveAttSettings();
  $('#asHere').onclick = () => {
    if (!navigator.geolocation) return toast("This browser can't share its location.");
    toast('📍 Getting this device\'s location…');
    navigator.geolocation.getCurrentPosition(p => {
      if (p.coords.accuracy > 100 && !confirm(`Your location is only accurate to about ${Math.round(p.coords.accuracy)} m. Use it anyway? (Going near a window or turning on Wi-Fi helps.)`)) return;
      saveAttSettings({ lat: p.coords.latitude, lng: p.coords.longitude });
    }, e => toast(e.code === 1 ? 'Location is blocked for this site. Allow it in the browser settings.' : "Couldn't get the location. Try again."), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  };
  $('#asUseStore').onclick = () => saveAttSettings({ lat: null });
  $('#asSched').addEventListener('change', async e => {
    const t = e.target.closest('[data-ast]'); if (!t) return;
    try { const r2 = await api('/api/staff/dtr', { method: 'PUT', body: { schedule: { userId: t.closest('tr').dataset.asu, track: t.checked } } }); Object.assign(att, r2); toast(t.checked ? 'Now records attendance' : 'No longer records attendance'); loadAttendance(); }
    catch (err) { fail(err); t.checked = !t.checked; }
  });


  // ===================================================================== SCHEDULES (permission: attendance)
  let sc = null, scWeek = '', scMode = 'week', scSel = new Set(), scEdit = null, scPin;
  const DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const scLine = (x) => `${aT12(x.start)} – ${aT12(x.end)}`;
  async function loadSchedules(week) {
    try { const w = week || scWeek; sc = await api(`/api/staff/schedules?mode=${scMode}${w ? `&week=${w}` : ''}`); scWeek = sc.weekStart; renderSchedules(); }
    catch (err) { fail(err); }
  }
  function renderSchedules() {
    $('#scCards').innerHTML = sc.schedules.map(x => `<div class="sc-card" style="--sc:${esc(x.color)}">
        <div class="sc-card-top"><b>${esc(x.name)}</b>${x.isDefault ? '<span class="att-chip ok">Default</span>' : ''}</div>
        <div class="sc-time">${aT12(x.start)} – ${aT12(x.end)}</div>
        <small>${x.requiredHours}h${x.breakMin ? ` + ${x.breakMin} min break` : ''} · grace ${x.graceMin} min · time in by ${aT12(x.deadline)}</small>
        <small>${x.daysOff.length ? 'Day off: ' + x.daysOff.map(d => DAY3[d]).join(', ') : 'No fixed day off'}${x.location ? ' · 📍 ' + esc(x.location) : ''}</small>
        <div class="sc-card-foot"><span class="hint">${x.people} on it today</span><span><button class="linkbtn" type="button" data-scedit="${esc(x.id)}">Edit</button>${x.isDefault ? '' : ` <button class="linkbtn" type="button" data-scdef="${esc(x.id)}">Make default</button> <button class="linkbtn bad" type="button" data-scdel="${esc(x.id)}">Delete</button>`}</span></div></div>`).join('');
    // assign bar
    const cur = $('#scAssignSched').value;
    $('#scAssignSched').innerHTML = sc.schedules.map(x => `<option value="${esc(x.id)}">${esc(x.name)} (${scLine(x)})</option>`).join('');
    if (sc.schedules.some(x => x.id === cur)) $('#scAssignSched').value = cur;
    if (!$('#scAssignFrom').value) $('#scAssignFrom').value = sc.today;
    $('#scAssignFrom').min = sc.lockedUntil ? addDaysStr(sc.lockedUntil, 1) : '';
    scSel = new Set([...scSel].filter(id => sc.employees.some(e => e.user.id === id)));
    $('#scSelCount').textContent = scSel.size; $('#scAssignGo').disabled = !scSel.size;
    // day / week grid: tap a day (today or later) to change just that day
    $$('[data-scmode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.scmode === scMode));
    const last = sc.days[sc.days.length - 1].date;
    $('#scRange').textContent = scMode === 'day' ? new Date(sc.days[0].date + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }) : `${aDate(sc.days[0].date)} – ${aDate(last)}`;
    $('.sc-grid').classList.toggle('day-mode', scMode === 'day');
    $('#scGridHead').innerHTML = `<tr><th><input type="checkbox" id="scAll" aria-label="Select everyone" ${scSel.size && scSel.size === sc.employees.length ? 'checked' : ''}></th><th>Employee</th>${sc.days.map(d => `<th class="${d.date === sc.today ? 'is-today' : ''}">${d.day}<br><small>${+d.date.slice(8)}</small></th>`).join('')}</tr>`;
    $('#scGrid').innerHTML = sc.employees.map(e => `<tr><td><input type="checkbox" data-scpick="${esc(e.user.id)}" ${scSel.has(e.user.id) ? 'checked' : ''} aria-label="Select ${esc(e.user.name)}"></td>
      <td><b>${esc(e.user.name)}</b><br><small class="hint">${esc(e.current.name)}${e.current.isDefault ? ' (default)' : ''}${e.upcoming ? ` → <b>${esc(e.upcoming.name)}</b> from ${aDate(e.upcoming.from)}` : ''}</small></td>
      ${e.week.map(c => `<td class="${c.date === sc.today ? 'is-today' : ''}">${scCell(e, c)}</td>`).join('')}</tr>`).join('')
      || `<tr><td colspan="9" class="hint">No employees record attendance yet. Add them in Users (role: Employee).</td></tr>`;
  }
  $('#scGrid').addEventListener('change', e => { const c = e.target.closest('[data-scpick]'); if (!c) return; c.checked ? scSel.add(c.dataset.scpick) : scSel.delete(c.dataset.scpick); $('#scSelCount').textContent = scSel.size; $('#scAssignGo').disabled = !scSel.size; $('#scAll').checked = scSel.size === sc.employees.length; });
  $('#scGridHead').addEventListener('change', e => { if (e.target.id !== 'scAll') return; scSel = e.target.checked ? new Set(sc.employees.map(x => x.user.id)) : new Set(); renderSchedules(); });
  const scCell = (e, c) => {
    const inner = c.off ? `<span class="sc-off">Day off${c.override ? ' <i title="Changed for this day only">•</i>' : ''}</span>`
      : `<span class="sc-cell" style="--sc:${esc(c.color)}">${esc(c.name)}${c.override ? ' <i title="Changed for this day only">•</i>' : ''}<small>${aT12(c.start)}–${aT12(c.end)}${scMode === 'day' ? ` · ${c.hours}h${c.location ? ' · ' + esc(c.location) : ''}` : ''}</small></span>`;
    return c.editable && canEdit('attendance') ? `<button type="button" class="sc-pick" data-scday="${esc(e.user.id)}|${c.date}" aria-label="Change ${esc(e.user.name)}'s schedule on ${aDate(c.date)}">${inner}</button>` : `<span class="sc-past" title="${canEdit('attendance') ? 'Locked: too far back, or in a finalized payroll' : 'View only'}">${inner}</span>`;
  };
  $('#scPrev').onclick = () => loadSchedules(addDaysStr(scWeek, scMode === 'day' ? -1 : -7));
  $('#scNext').onclick = () => loadSchedules(addDaysStr(scWeek, scMode === 'day' ? 1 : 7));
  $('#scThis').onclick = () => loadSchedules(sc?.today || '');
  $$('[data-scmode]').forEach(b => b.onclick = () => { scMode = b.dataset.scmode; loadSchedules(scMode === 'day' ? (scWeek < sc.today && addDaysStr(scWeek, 6) >= sc.today ? sc.today : scWeek) : scWeek); });
  // ---- change one day
  let sdCtx = null;
  $('#scGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-scday]'); if (!b) return;
    const [uid, date] = b.dataset.scday.split('|'), emp = sc.employees.find(x => x.user.id === uid), c = emp.week.find(x => x.date === date);
    sdCtx = { uid, date, c };
    $('#sdWho').textContent = emp.user.name;
    $('#sdyTitle').textContent = new Date(date + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' });
    $('#sdNow').innerHTML = c.override ? `Changed for this day only. Usually <b>${esc(c.usualName)}</b>.` : `Usual schedule: <b>${esc(c.name)}</b>${c.off ? ' (day off)' : ''}. Pick one to change <b>only this day</b>.`;
    const cur = c.override === 'off' || (!c.override && c.off) ? 'off' : c.id;
    $('#sdOpts').innerHTML = sc.schedules.map(x => `<button type="button" class="sd-opt ${cur === x.id ? 'on' : ''}" data-sdpick="${esc(x.id)}" role="option" aria-selected="${cur === x.id}" style="--sc:${esc(x.color)}">
        <i></i><span><b>${esc(x.name)}</b><small>${aT12(x.start)} – ${aT12(x.end)} · ${x.requiredHours}h${x.location ? ' · ' + esc(x.location) : ''}</small></span>${cur === x.id ? '<em>✓</em>' : ''}</button>`).join('')
      + `<button type="button" class="sd-opt off ${cur === 'off' ? 'on' : ''}" data-sdpick="off" role="option" aria-selected="${cur === 'off'}"><i></i><span><b>Day off</b><small>No work this day</small></span>${cur === 'off' ? '<em>✓</em>' : ''}</button>`
      + (c.override ? `<button type="button" class="linkbtn sd-reset" data-sdpick="">↺ Back to the usual (${esc(c.usualName)})</button>` : '');
    $('#sdNote').textContent = c.past ? '⏪ This day already happened. Changing it re-checks their attendance that day (late, hours) against the new shift. No notification is sent.' : ''; $('#sdNote').classList.remove('err'); $('#scDayDlg').showModal();
  });
  $('#sdOpts').addEventListener('click', async e => {
    const b = e.target.closest('[data-sdpick]'); if (!b || !sdCtx) return;
    const pick = b.dataset.sdpick;
    $$('#sdOpts button').forEach(x => { x.disabled = true; });
    try {
      sc = await api('/api/staff/schedules', { method: 'POST', body: { day: { userId: sdCtx.uid, date: sdCtx.date, scheduleId: pick || null }, week: scWeek, mode: scMode } });
      $('#scDayDlg').close(); renderSchedules();
      const past = sdCtx.c.past;
      toast(pick === 'off' ? `Day off set for that day.${past ? '' : ' They\'ve been notified.'}` : pick ? `Shift changed for that day.${past ? ' Attendance re-checked.' : ' They\'ve been notified.'}` : 'Back to the usual schedule');
    } catch (err) { $('#sdNote').textContent = err.message; $('#sdNote').classList.add('err'); $$('#sdOpts button').forEach(x => { x.disabled = false; }); }
  });
  $('#sdyClose').onclick = () => $('#scDayDlg').close();
  $('#scDayDlg').addEventListener('click', e => { if (e.target === $('#scDayDlg')) $('#scDayDlg').close(); });
  $('#scAssignGo').onclick = async () => {
    const x = sc.schedules.find(s2 => s2.id === $('#scAssignSched').value), n = scSel.size, from = $('#scAssignFrom').value;
    if (!x || !n) return;
    if (!confirm(`Assign "${x.name}" (${scLine(x)}) to ${n} employee${n === 1 ? '' : 's'} starting ${aDate(from)}?\nIt replaces their schedule from that day on, and they'll get a notification.`)) return;
    $('#scAssignGo').disabled = true;
    try { sc = await api('/api/staff/schedules', { method: 'POST', body: { assign: { scheduleId: x.id, userIds: [...scSel], from }, week: scWeek } }); scSel.clear(); renderSchedules(); toast(`✓ ${x.name} assigned to ${n} employee${n === 1 ? '' : 's'}. They've been notified.`); $('#scAssignNote').textContent = ''; }
    catch (err) { $('#scAssignNote').textContent = err.message; $('#scAssignNote').classList.add('err'); }
    $('#scAssignGo').disabled = !scSel.size;
  };
  // create / edit dialog
  function openSchedule(x) {
    scEdit = x || null; scPin = x && x.lat != null ? { lat: x.lat, lng: x.lng } : null;
    $('#scTitle').textContent = x ? `Edit: ${x.name}` : 'New schedule';
    $('#sfName').value = x?.name || ''; $('#sfColor').value = x?.color || '#066B23';
    $('#sfStart').value = x?.start || '09:00'; $('#sfEnd').value = x?.end || '19:00'; $('#sfHours').value = x?.requiredHours ?? 10; $('#sfBreak').value = x?.breakMin ?? 0;
    $('#sfGrace').value = x?.graceMin ?? 15; $('#sfDeadline').value = x?.deadline || '11:00'; $('#sfLoc').value = x?.location ?? 'Main shop';
    $$('#sfDays [data-sdo]').forEach(b => b.setAttribute('aria-pressed', !!x?.daysOff.includes(+b.dataset.sdo)));
    $('#sfNote').textContent = ''; sfSummary(); $('#scDlg').showModal(); setTimeout(() => $('#sfName').focus(), 50);
  }
  function sfSummary() {
    const st = $('#sfStart').value, en = $('#sfEnd').value; if (!st || !en) return;
    const span = ((+en.slice(0, 2) * 60 + +en.slice(3)) - (+st.slice(0, 2) * 60 + +st.slice(3)) + 1440) % 1440 || 1440;
    const need = Math.round(+$('#sfHours').value * 60) + (+$('#sfBreak').value || 0);
    $('#sfPin').textContent = scPin ? `📍 Own pin: ${scPin.lat.toFixed(5)}, ${scPin.lng.toFixed(5)}` : "Location check uses the shop's pin";
    $('#sfSummary').innerHTML = `<span>⏱ ${aT12(st)} → ${aT12(en)} (${Math.floor(span / 60)}h${span % 60 ? ` ${span % 60}m` : ''})</span><span>Late after ${aT12(addMin(st, +$('#sfGrace').value || 0))}</span><span>Absent if not in by ${aT12($('#sfDeadline').value || st)}</span>${need > span ? `<b class="warn-t">${$('#sfHours').value}h${+$('#sfBreak').value ? ' + break' : ''} doesn't fit, so change the time out.</b>` : ''}`;
  }
  const addMin = (t, m) => { const x = (+t.slice(0, 2) * 60 + +t.slice(3) + m) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  ['#sfStart', '#sfEnd', '#sfHours', '#sfBreak', '#sfGrace', '#sfDeadline'].forEach(id => $(id).addEventListener('input', sfSummary));
  $('#sfDays').addEventListener('click', e => { const b = e.target.closest('[data-sdo]'); if (b) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); });
  $('#sfHere').onclick = () => navigator.geolocation?.getCurrentPosition(p => { scPin = { lat: p.coords.latitude, lng: p.coords.longitude }; sfSummary(); }, () => toast("Couldn't get this device's location."), { enableHighAccuracy: true, timeout: 15000 });
  $('#sfPinClear').onclick = () => { scPin = null; sfSummary(); };
  $('#scNew').onclick = () => openSchedule(null);
  $('#scClose').onclick = $('#scCancel').onclick = () => $('#scDlg').close();
  $('#scForm').addEventListener('submit', async e => {
    e.preventDefault();
    const schedule = { name: $('#sfName').value, start: $('#sfStart').value, end: $('#sfEnd').value, requiredHours: $('#sfHours').value, breakMin: $('#sfBreak').value, graceMin: $('#sfGrace').value,
      deadline: $('#sfDeadline').value, daysOff: $$('#sfDays [data-sdo]').filter(b => b.getAttribute('aria-pressed') === 'true').map(b => +b.dataset.sdo),
      location: $('#sfLoc').value, lat: scPin ? scPin.lat : null, lng: scPin ? scPin.lng : null, color: $('#sfColor').value };
    $('#sfSave').disabled = true;
    try {
      sc = await api('/api/staff/schedules', { method: scEdit ? 'PUT' : 'POST', body: { ...(scEdit ? { id: scEdit.id } : {}), schedule, week: scWeek } });
      $('#scDlg').close(); renderSchedules(); toast(scEdit ? `Saved. Everyone on ${schedule.name} has been notified.` : `${schedule.name} created. Now assign it below.`);
    } catch (err) { $('#sfNote').textContent = err.message; $('#sfNote').classList.add('err'); }
    $('#sfSave').disabled = false;
  });
  $('#scCards').addEventListener('click', async e => {
    const ed = e.target.closest('[data-scedit]'), df = e.target.closest('[data-scdef]'), dl = e.target.closest('[data-scdel]');
    if (ed) return openSchedule(sc.schedules.find(x => x.id === ed.dataset.scedit));
    const x = sc.schedules.find(y => y.id === (df || dl)?.dataset[df ? 'scdef' : 'scdel']); if (!x) return;
    if (df && !confirm(`Make "${x.name}" the default? Everyone without their own schedule will follow it (and be notified).`)) return;
    if (dl && !confirm(`Delete "${x.name}"?`)) return;
    try { sc = await api('/api/staff/schedules', { method: df ? 'PUT' : 'DELETE', body: { id: x.id, ...(df ? { makeDefault: true } : {}), week: scWeek } }); renderSchedules(); toast(df ? `${x.name} is now the default` : `${x.name} deleted`); }
    catch (err) { fail(err); }
  });

  // ===================================================================== PAYROLL (permission: payroll, confidential)
  let py = null, pyPeriod = '', pyOpen = new Set();
  const peso = (c) => '₱' + ((c || 0) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  async function loadPayroll(period) {
    try {
      if (!pyPeriod && !period) { const l = await api('/api/staff/payroll?list=1'); pyPeriod = l.current; renderPyHist(l); }
      if (period) pyPeriod = period;
      py = await api(`/api/staff/payroll?period=${pyPeriod}`); renderPayroll();
    } catch (err) { fail(err); }
  }
  const pyShift = (id, n) => { const [y, m, h] = id.split('-').map(Number); let k = (y * 12 + (m - 1)) * 2 + (h - 1) + n; const hh = k % 2 + 1; k = Math.floor(k / 2); return `${Math.floor(k / 12)}-${String(k % 12 + 1).padStart(2, '0')}-${hh}`; };
  function renderPayroll() {
    const P = py.period, fin = py.status === 'final';
    $('#pyLabel').textContent = P.label; $('#pyPay').textContent = ` · pay date ${aDate(P.payDate)} (${P.short})`;
    $('#pyStatus').className = `att-chip ${fin ? 'ok' : 'warn'}`; $('#pyStatus').textContent = fin ? `🔒 Finalized ${py.finalizedAt ? new Date(py.finalizedAt).toLocaleDateString('en-PH') : ''}` : py.complete ? 'Draft: ready to finalize' : 'Draft: period not over yet';
    $('#pyFinal').hidden = fin; $('#pyReopen').hidden = !fin; $('#pyFinal').disabled = !py.complete;
    $('#pyMail').hidden = !fin || !py.employees.length;
    const q = `/api/staff/payroll?period=${P.id}`;
    $('#pyXlsx').href = `${q}&format=xlsx`; $('#pyPdf').href = `${q}&format=pdf`; $('#pyPrint').href = `${q}&format=pdf&inline=1`;
    const flagged = py.employees.filter(e => e.calc.flags.length);
    $('#pyWarn').hidden = !flagged.length && py.complete;
    $('#pyWarn').innerHTML = [!py.complete ? `⏳ This period ends ${aDate(P.to)}. Numbers will change as days are recorded.` : '', ...flagged.map(e => `⚠️ <b>${esc(e.user.name)}</b>: ${esc(e.calc.flags.join('; '))}`)].filter(Boolean).join('<br>');
    const T = py.totals || {};
    $('#pyKpis').innerHTML = [['Employees', py.employees.length, ''], ['Basic', peso(T.basicCents), ''], ['Overtime', peso(T.otCents), ''], ['Deductions', peso((T.totalDeductCents || 0) - (T.damageCents || 0)), ''], ['Damages', peso(T.damageCents || 0), ''], ['Net payroll', peso(T.netCents), 'ok']]
      .map(([k, v, c]) => `<div class="att-kpi ${c}"><b>${v}</b><span>${k}</span></div>`).join('');
    $('#pyRows').innerHTML = py.employees.map(({ user, calc: c, dtr }) => `<tr class="py-row ${pyOpen.has(user.id) ? 'open' : ''}" data-pyu="${esc(user.id)}">
        <td><button class="linkbtn py-name" type="button" data-pytoggle>${pyOpen.has(user.id) ? '▾' : '▸'} <b>${esc(user.name)}</b></button>${c.edited.length || c.lines.length ? ' <small class="att-chip">edited</small>' : ''}${c.flags.length ? ' <small class="warn-t">⚠️</small>' : ''}</td>
        <td class="num">${c.daysWorked}</td><td class="num"><small>${esc(pyRateShort(c.rate))}</small></td><td class="num">${peso(c.basicCents)}</td>
        <td class="num">${peso(c.otCents)}<br><small class="hint">${pyHrs(c.otMin)}h × ${peso(c.otRateCents)}</small></td><td class="num">${peso(c.addCents)}</td><td class="num">−${peso(c.totalDeductCents - (c.damageCents || 0))}</td><td class="num">${c.damageCents ? '−' + peso(c.damageCents) : '—'}</td>
        <td class="num"><b>${peso(c.netCents)}</b></td>
        <td><a class="linkbtn" href="/api/staff/payroll?period=${P.id}&format=pdf&user=${esc(user.id)}&inline=1" target="_blank" rel="noopener">Payslip</a>${pyMailed(user.id)}</td></tr>
      ${pyOpen.has(user.id) ? `<tr class="py-detail"><td colspan="10">${pyDetail(user, c, dtr, fin)}</td></tr>` : ''}`).join('') || '<tr><td colspan="10" class="hint">Nobody to pay in this period. Set daily rates below, and make sure employees record attendance.</td></tr>';
    $('#pyFoot').innerHTML = py.employees.length ? `<tr><td><b>Total</b></td><td class="num">${T.daysWorked || 0}</td><td></td><td class="num">${peso(T.basicCents)}</td><td class="num">${peso(T.otCents)}<br><small class="hint">${pyHrs(T.otMin || 0)}h</small></td><td class="num">${peso(T.addCents)}</td><td class="num">−${peso((T.totalDeductCents || 0) - (T.damageCents || 0))}</td><td class="num">${T.damageCents ? '−' + peso(T.damageCents) : '—'}</td><td class="num"><b>${peso(T.netCents)}</b></td><td></td></tr>` : '';
  }
  const pyMailed = (id) => { const s = py.mail?.sent?.[id]; if (!s) return ''; return s.error ? '<br><small class="bad-t" title="' + esc(s.error) + '">✉️ not sent</small>' : `<br><small class="muted">✉️ emailed ${new Date(s.at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })}</small>`; };
  // ---- email payslips: pick who, each gets only their own PDF
  let pmPick = new Set();
  function pmDraw() {
    const M = py.mail || { emails: {}, sent: {} };
    $('#pmList').innerHTML = py.employees.map(({ user }) => {
      const to = M.emails[user.id], s = M.sent[user.id];
      const note = !to ? '<small class="bad-t">No email. Add it in Users → Edit.</small>' : s && !s.error ? `<small class="em-got">✓ sent ${new Date(s.at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })}</small>` : s?.error ? `<small class="bad-t">Last try failed</small>` : '';
      return `<li${to ? '' : ' class="got"'}><label><input type="checkbox" data-pm="${esc(user.id)}"${!to ? ' disabled' : pmPick.has(user.id) ? ' checked' : ''}>
        <span><b>${esc(user.name)}</b>${to ? ` <small class="muted">${esc(to)}</small>` : ''}</span>${note}</label></li>`;
    }).join('');
    const n = pmPick.size;
    $('#pmSend').textContent = n ? `Email ${n} payslip${n === 1 ? '' : 's'}` : 'Pick who gets it'; $('#pmSend').disabled = !n || !M.ready;
    $('#pmHint').innerHTML = !M.ready ? "⚠️ Email isn't set up yet: add <code>RESEND_API_KEY</code> and <code>NEWS_FROM</code> (your own domain) in Vercel." : `${esc(py.period.label)} · pay date ${esc(aDate(py.period.payDate))}. Already sent? Tick them again to resend.`;
  }
  $('#pyMail').onclick = () => {
    const M = py.mail || { emails: {}, sent: {} };
    pmPick = new Set(py.employees.map(e => e.user.id).filter(id => M.emails[id] && !(M.sent[id] && !M.sent[id].error)));
    pmDraw(); $('#pmDlg').showModal();
  };
  $('#pmList').addEventListener('change', e => { const c = e.target.closest('[data-pm]'); if (!c) return; c.checked ? pmPick.add(c.dataset.pm) : pmPick.delete(c.dataset.pm); pmDraw(); });
  $('#pmAll').onclick = () => { py.employees.forEach(e => { if (py.mail?.emails[e.user.id]) pmPick.add(e.user.id); }); pmDraw(); };
  $('#pmNone').onclick = () => { pmPick.clear(); pmDraw(); };
  $('#pmClose').onclick = $('#pmCancel').onclick = () => $('#pmDlg').close();
  $('#pmSend').onclick = async () => {
    const users = [...pmPick]; if (!users.length) return;
    if (!confirm(`Email ${users.length} payslip${users.length === 1 ? '' : 's'} for ${py.period.label}?\nEach person gets only their own.`)) return;
    $('#pmSend').disabled = true; $('#pmSend').textContent = 'Sending…';
    try {
      const r = await api('/api/staff/payroll', { method: 'POST', body: { period: py.period.id, action: 'email', users } });
      py = r.payroll; renderPayroll(); $('#pmDlg').close();
      toast(r.failed ? `Sent ${r.sent}. ${r.failed} didn't go out: ${r.error}` : `✅ Emailed ${r.sent} payslip${r.sent === 1 ? '' : 's'}${r.skipped.length ? ` · no email: ${r.skipped.join(', ')}` : ''}`);
    } catch (err) { fail(err); pmDraw(); }
  };
  const pyOwn = (note, autoNote) => (note && note !== autoNote && note !== 'Set by admin' ? note : '');
  const pyHrs = (m) => Math.round((m || 0) / 60 * 100) / 100;
  const PY_KINDS = { add: ['+ Addition', 'e.g. Allowance, Holiday pay'], deduct: ['− Deduction', 'e.g. SSS, Cash advance'], damage: ['Damage', 'e.g. Broke 2 glass mugs'] };
  const pyLine = (kind, l = {}, dis = '') => `<div class="py-line" data-kind="${kind}"><input data-pll maxlength="80" value="${esc(l.label || '')}" placeholder="${PY_KINDS[kind][1]}" aria-label="Description / reason" ${dis}><span class="py-amt">₱<input data-pla type="number" min="0" step="0.01" value="${l.cents ? l.cents / 100 : ''}" placeholder="0.00" aria-label="Amount" ${dis}></span>${dis ? '' : '<button class="x sm" type="button" data-pyrm aria-label="Remove">×</button>'}</div>`;
  function pyDetail(user, c, dtr, fin) {
    const dis = fin ? 'disabled' : '';
    const auto = c.auto, ed = new Set(c.edited);
    const list = (kind) => c.lines.filter(l => l.kind === kind).map(l => pyLine(kind, l, dis)).join('');
    const sum = (kind) => c.lines.filter(l => l.kind === kind).reduce((a, l) => a + l.cents, 0);
    const box = (kind, title, hint) => `<div class="py-box" data-pybox="${kind}"><div class="py-box-h"><h4>${title}</h4><b data-pysum>${kind === 'add' ? '' : '−'}${peso(sum(kind))}</b></div>
        <p class="hint">${hint}</p><div class="py-lines">${list(kind)}</div>
        ${fin ? '' : `<button class="linkbtn" type="button" data-pyadd="${kind}">+ Add ${kind === 'damage' ? 'a damage' : kind === 'add' ? 'an addition' : 'a deduction'}</button>`}</div>`;
    return `<div class="py-panel">
      <p class="hint py-sumline">📋 <b>${c.daysWorked}</b> day(s) worked${ed.has('daysWorked') ? ` (DTR: ${auto.daysWorked})` : ''} · ${c.absentDays} absent · ${c.restDays} rest · late ${c.lateDays} day(s) / ${c.lateMin} min · undertime ${aHm(c.utMin)} · hours ${aHm(c.workedMin)} · rate ${esc(c.rateText || 'not set')}</p>
      <div class="py-boxes">
        <div class="py-box"><div class="py-box-h"><h4>Basic pay</h4><b>${peso(c.basicCents)}</b></div>
          <div class="py-calc"><label>Days<input data-pyf="daysWorked" type="number" min="0" max="31" step="0.5" value="${ed.has('daysWorked') ? c.daysWorked : ''}" placeholder="${auto.daysWorked}" ${dis}></label><span>× ${peso(c.dailyCents)} a day</span></div>
          <p class="hint">${esc(c.basicNote || '')}</p></div>
        <div class="py-box"><div class="py-box-h"><h4>Overtime</h4><b>${peso(c.otCents)}</b></div>
          <div class="py-calc"><label>Hours<input data-pyf="otHours" type="number" min="0" step="0.25" value="${ed.has('otMin') ? pyHrs(c.otMin) : ''}" placeholder="${pyHrs(auto.otMin)}" ${dis}></label><span>×</span>
            <label>₱ per hour<input data-pyf="otRate" type="number" min="0" step="0.01" value="${ed.has('otRateCents') ? c.otRateCents / 100 : ''}" placeholder="${(auto.otRateCents / 100).toFixed(2)}" ${dis}></label><span>=</span>
            <label>Total ₱<input data-pyf="otAmount" type="number" min="0" step="0.01" value="${ed.has('otCents') ? c.otCents / 100 : ''}" placeholder="${(pyHrs(c.otMin) * c.otRateCents / 100).toFixed(2)}" ${dis}></label></div>
          <p class="hint">${pyHrs(c.otMin)} h × ${peso(c.otRateCents)}/hour = <b>${peso(c.otCents)}</b>. DTR overtime: ${aHm(auto.otMin)}. A fixed peso amount per hour, not a % of the daily rate.</p></div>
        <div class="py-box"><div class="py-box-h"><h4>Late &amp; undertime</h4><b>−${peso(c.lateCents + c.utCents)}</b></div>
          <div class="py-line"><input data-pyf="lateNote" maxlength="80" value="${esc(pyOwn(c.lateNote, `${c.lateMin} min late`))}" placeholder="Late reason (${esc(c.lateNote || 'none')})" aria-label="Late reason" ${dis}><span class="py-amt">₱<input data-pyf="lateDeduct" type="number" min="0" step="0.01" value="${ed.has('lateCents') ? c.lateCents / 100 : ''}" placeholder="${(auto.lateCents / 100).toFixed(2)}" aria-label="Late deduction" ${dis}></span></div>
          <div class="py-line"><input data-pyf="utNote" maxlength="80" value="${esc(pyOwn(c.utNote, `${c.utMin} min short`))}" placeholder="Undertime reason (${esc(c.utNote || 'none')})" aria-label="Undertime reason" ${dis}><span class="py-amt">₱<input data-pyf="undertimeDeduct" type="number" min="0" step="0.01" value="${ed.has('utCents') ? c.utCents / 100 : ''}" placeholder="${(auto.utCents / 100).toFixed(2)}" aria-label="Undertime deduction" ${dis}></span></div>
          <p class="hint">Empty = automatic from the DTR (late ${c.deductLate ? 'deducted' : 'not deducted'}, undertime ${c.deductUndertime ? 'deducted' : 'not deducted'}).</p></div>
        ${box('add', 'Additions', 'Allowance, bonus, holiday pay… each with a description.')}
        ${box('deduct', 'Deductions', 'SSS, PhilHealth, Pag-IBIG, cash advance… each with a description.')}
        ${box('damage', 'Damages', 'Broken or damaged items: write what happened and the amount.')}
        ${(c.sd || []).length ? `<div class="py-box py-sd"><div class="py-box-h"><h4>🧾 Salary deductions (SD)</h4><b>−${peso(c.sdCents)}</b></div><p class="hint">Their own orders charged on the POS this period. Added automatically; void the sale to remove one.</p><ul class="py-sd-list">${c.sd.map(s => `<li><span><b>${esc(new Date(s.date + 'T00:00:00').toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' }))}</b> · #${esc(s.code)}<small class="muted">${esc(s.what)}</small></span><b>−${peso(s.cents)}</b></li>`).join('')}</ul></div>` : ''}
      </div>
      <div class="field"><label>Note (shows on the payslip)</label><input data-pyf="note" maxlength="200" value="${esc(c.note)}" ${dis}></div>
      <div class="py-net"><span>Gross ${peso(c.grossCents)} − deductions ${peso(c.totalDeductCents)} =</span> <b>Net ${peso(c.netCents)}</b></div>
      ${fin ? '<p class="hint">🔒 Finalized. Reopen the payroll to change it.</p>' : `<div class="row-btns"><button class="btn" type="button" data-pysave>Save ${esc(user.name.split(' ')[0])}'s pay</button><button class="linkbtn" type="button" data-pyreset>Back to automatic</button></div>`}
      <p class="note" data-pynote role="status"></p>
    </div>`;
  }
  $('#pyRows').addEventListener('click', async e => {
    const tr = e.target.closest('[data-pyu]') || e.target.closest('.py-detail')?.previousElementSibling; if (!tr) return;
    const uid = tr.dataset.pyu, det = tr.nextElementSibling?.classList.contains('py-detail') ? tr.nextElementSibling : null;
    if (e.target.closest('[data-pytoggle]')) { pyOpen.has(uid) ? pyOpen.delete(uid) : pyOpen.add(uid); return renderPayroll(); }
    if (!det) return;
    const add = e.target.closest('[data-pyadd]');
    if (add) { const box = add.closest('.py-box').querySelector('.py-lines');
      box.insertAdjacentHTML('beforeend', pyLine(add.dataset.pyadd));
      box.lastElementChild.querySelector('[data-pll]').focus(); return; }
    if (e.target.closest('[data-pyrm]')) { e.target.closest('.py-line').remove(); return; }
    const save = e.target.closest('[data-pysave]'), reset = e.target.closest('[data-pyreset]'); if (!save && !reset) return;
    const f = (k) => det.querySelector(`[data-pyf="${k}"]`).value;
    const lines = [...det.querySelectorAll('.py-line[data-kind]')].map(l => ({ kind: l.dataset.kind, label: l.querySelector('[data-pll]').value.trim(), amount: l.querySelector('[data-pla]').value })).filter(l => l.label || l.amount);
    const miss = !reset && lines.find(l => !l.label || !(+l.amount > 0));
    if (miss) { const n = det.querySelector('[data-pynote]'); n.textContent = miss.label ? `Enter the amount for "${miss.label}".` : 'Every deduction, addition and damage needs a description / reason.'; n.classList.add('err'); return; }
    try {
      py = await api('/api/staff/payroll', { method: 'PUT', body: reset ? { period: py.period.id, userId: uid, clear: true }
        : { period: py.period.id, userId: uid, item: { daysWorked: f('daysWorked'), otHours: f('otHours'), otRate: f('otRate'), otAmount: f('otAmount'), lateDeduct: f('lateDeduct'), lateNote: f('lateNote'), undertimeDeduct: f('undertimeDeduct'), utNote: f('utNote'), lines, note: f('note') } } });
      renderPayroll(); toast(reset ? 'Back to the automatic amounts' : 'Pay saved');
    } catch (err) { const n = det.querySelector('[data-pynote]'); n.textContent = err.message; n.classList.add('err'); }
  });
  $('#pyRows').addEventListener('input', e => {
    const det = e.target.closest('.py-detail'); if (!det) return;
    if (e.target.matches('[data-pyf="otHours"],[data-pyf="otRate"]')) {
      const g = (k) => { const i = det.querySelector(`[data-pyf="${k}"]`); return +(i.value || i.placeholder) || 0; };
      det.querySelector('[data-pyf="otAmount"]').placeholder = (g('otHours') * g('otRate')).toFixed(2);
    }
    const bx = e.target.closest('[data-pybox]');
    if (bx) bx.querySelector('[data-pysum]').textContent = (bx.dataset.pybox === 'add' ? '' : '−') + peso(Math.round([...bx.querySelectorAll('[data-pla]')].reduce((a, i) => a + (+i.value || 0), 0) * 100));
  });
  $('#pyPrev').onclick = () => loadPayroll(pyShift(pyPeriod, -1));
  $('#pyNext').onclick = () => loadPayroll(pyShift(pyPeriod, 1));
  $('#pyFinal').onclick = async () => {
    if (!confirm(`Finalize the payroll for ${py.period.label}?\nThe numbers are frozen (later DTR, rate or schedule changes won't change them), and schedules for these days are locked.`)) return;
    try { py = await api('/api/staff/payroll', { method: 'POST', body: { period: py.period.id, action: 'finalize' } }); renderPayroll(); toast('Payroll finalized'); loadPyHist(); } catch (err) { fail(err); }
  };
  $('#pyReopen').onclick = async () => {
    if (!confirm('Reopen this payroll? It goes back to draft and is recalculated from the current DTR and rates.')) return;
    try { py = await api('/api/staff/payroll', { method: 'POST', body: { period: py.period.id, action: 'reopen' } }); renderPayroll(); toast('Payroll reopened'); loadPyHist(); } catch (err) { fail(err); }
  };
  async function loadPyHist() { try { renderPyHist(await api('/api/staff/payroll?list=1')); } catch {} }
  function renderPyHist(l) {
    $('#pyHist').innerHTML = l.runs.length ? `<table class="otable"><thead><tr><th>Period</th><th>Pay date</th><th>Status</th><th></th></tr></thead><tbody>${l.runs.map(r => `<tr><td>${esc(r.label)}</td><td>${aDate(r.payDate)}</td><td>${r.status === 'final' ? '<span class="att-chip ok">Finalized</span>' : '<span class="att-chip warn">Draft</span>'}</td><td><button class="linkbtn" type="button" data-pygo="${esc(r.id)}">Open</button></td></tr>`).join('')}</tbody></table>` : '<p class="hint">No payrolls saved yet.</p>';
  }
  $('#pyHist').addEventListener('click', e => { const b = e.target.closest('[data-pygo]'); if (b) { loadPayroll(b.dataset.pygo); window.scrollTo({ top: 0, behavior: 'smooth' }); } });
  // rates
  let pyRates = null;
  async function loadPyRates() { try { pyRates = await api('/api/staff/payroll?rates=1'); renderPyRates(); } catch (err) { fail(err); } }
  const RT_UNIT = { daily: 'day', weekly: 'week', monthly: 'month', hourly: 'hour' }; // hourly: part-timers
  const pyRateShort = (r) => (r ? `${peso(r.cents)}/${{ daily: 'day', weekly: 'wk', monthly: 'mo', hourly: 'hr' }[r.type]}` : '—');
  const rtDay = (type, cents, days) => (!cents || type === 'hourly' ? 0 : type === 'daily' ? cents : type === 'weekly' ? cents / days : cents * 12 / (52 * days + 1));
  const cafeToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(Date.now() - 4 * 3600e3));
  function renderPyRates() {
    const today = cafeToday();
    $('#pyRates').innerHTML = pyRates.employees.map(({ user, pay }) => {
      const now = [...pay.rates].reverse().find(r => r.from <= today) || null, next = pay.rates.find(r => r.from > today);
      return `<tr data-pru="${esc(user.id)}"><td><b>${esc(user.name)}</b> <small class="hint">${esc(user.role)}${user.active ? '' : ' · inactive'}</small></td>
      <td>${now ? `<b>${peso(now.cents)}</b> per ${RT_UNIT[now.type]}${now.type === 'hourly' ? ' <small class="hint">(part-time · OT after ${(now.otAfterMin ?? 360) / 60} h a day)</small>' : now.type !== 'daily' ? ` <small class="hint">(${now.days}-day week)</small>` : ''}<br><small class="hint">since ${now.from === '2000-01-01' ? 'the start' : aDate(now.from)}${pay.rates.length > 1 ? ` · ${pay.rates.length} rates in history` : ''}</small>` : '<span class="warn-t">No rate yet</span>'}
        ${next ? `<br><small class="pr-next">🔜 ${peso(next.cents)} per ${RT_UNIT[next.type]} from ${aDate(next.from)}</small>` : ''}</td>
      <td class="num">${now && now.type !== 'hourly' ? peso(Math.round(rtDay(now.type, now.cents, now.days))) : '—'}</td>
      <td class="num">${now?.otRateCents ? peso(now.otRateCents) : '—'}</td>
      <td><input type="checkbox" class="toggle" data-prf="deductLate" ${pay.deductLate ? 'checked' : ''} aria-label="Deduct late"></td>
      <td><input type="checkbox" class="toggle" data-prf="deductUndertime" ${pay.deductUndertime ? 'checked' : ''} aria-label="Deduct undertime"></td>
      <td><button class="btn sm" type="button" data-predit>${pay.rates.length ? 'Edit rates' : 'Set rate'}</button></td></tr>`; }).join('') || '<tr><td colspan="7" class="hint">No employees yet.</td></tr>';
  }
  $('#pyRates').addEventListener('change', async e => { // the deduct switches save right away
    const t = e.target.closest('[data-prf]'); if (!t) return; const tr = t.closest('tr');
    try { await api('/api/staff/payroll', { method: 'PUT', body: { rates: { userId: tr.dataset.pru, [t.dataset.prf]: t.checked } } }); toast('Saved'); loadPyRates(); if (py) loadPayroll(pyPeriod); } catch (err) { fail(err); }
  });
  // ---- the rate history window
  let rtUser = null;
  const rtRow = (r = {}) => `<div class="rt-row" data-rt>
      <label>Starts${r.from === '2000-01-01' ? '<span class="rt-start">From the start <button type="button" class="linkbtn" data-rtdate>change</button></span>' : ''}<input type="date" data-rk="from" value="${esc(r.from === '2000-01-01' ? '' : r.from || cafeToday())}" data-orig="${esc(r.from || '')}" ${r.from === '2000-01-01' ? 'hidden' : ''}></label>
      <label>Type<select data-rk="type">${Object.keys(RT_UNIT).map(k => `<option value="${k}" ${k === (r.type || 'daily') ? 'selected' : ''}>${k[0].toUpperCase() + k.slice(1)}</option>`).join('')}</select></label>
      <label>Amount ₱<input type="number" min="0" step="0.01" data-rk="amount" value="${r.cents ? r.cents / 100 : ''}" placeholder="0.00"></label>
      <label class="rt-days">Days / week<input type="number" min="1" max="7" step="1" data-rk="days" value="${r.days || 6}"></label>
      <label>OT ₱/hour<input type="number" min="0" step="0.01" data-rk="otRate" value="${r.otRateCents ? r.otRateCents / 100 : ''}" placeholder="0.00"></label>
      <label class="rt-otafter">OT after (h/day)<input type="number" min="1" max="16" step="0.5" data-rk="otAfter" value="${r.otAfterMin ? r.otAfterMin / 60 : 6}"></label>
      <button class="x sm" type="button" data-rtrm aria-label="Remove this rate">×</button>
      <small class="rt-day" data-rtday></small></div>`;
  function rtRefresh() {
    $$('#rtRows [data-rt]').forEach(row => {
      const v = (k) => row.querySelector(`[data-rk="${k}"]`).value, type = v('type'), cents = Math.round(+v('amount') * 100), days = +v('days') || 6;
      row.querySelector('.rt-days').hidden = type === 'daily' || type === 'hourly';
      row.querySelector('.rt-otafter').hidden = type !== 'hourly';
      row.querySelector('[data-rtday]').textContent = cents && type === 'hourly' ? `First ${+v('otAfter') || 6} h a day at ${peso(cents)}/h (${+v('otAfter') || 6} h = ${peso(Math.round(cents * (+v('otAfter') || 6)))}); hours past that are overtime at the OT rate (or this rate if blank) · no late / undertime deductions` : cents ? `One day = ${peso(Math.round(rtDay(type, cents, days)))}${type === 'monthly' ? ` · a pay period = ${peso(Math.round(cents / 2))}` : type === 'weekly' ? ` · a full week = ${peso(cents)}` : ''}` : '';
    });
  }
  $('#pyRates').addEventListener('click', e => {
    const b = e.target.closest('[data-predit]'); if (!b) return;
    const id = b.closest('tr').dataset.pru, E = pyRates.employees.find(x => x.user.id === id);
    rtUser = E; $('#rtTitle').textContent = E.user.name;
    $('#rtRows').innerHTML = (E.pay.rates.length ? E.pay.rates : [{ from: '2000-01-01' }]).map(rtRow).join(''); // the first rate covers everything before it
    $('#rtNote').textContent = ''; $('#rtNote').classList.remove('err'); rtRefresh(); $('#rtDlg').showModal();
  });
  $('#rtRows').addEventListener('input', rtRefresh);
  $('#rtRows').addEventListener('click', e => { const d = e.target.closest('[data-rtdate]'); if (d) { const l = d.closest('label'); l.querySelector('.rt-start').remove(); const i = l.querySelector('input'); i.hidden = false; i.dataset.orig = ''; i.focus(); return; }
    const x = e.target.closest('[data-rtrm]'); if (x) { x.closest('[data-rt]').remove(); rtRefresh(); } });
  $('#rtAdd').onclick = () => { const last = $$('#rtRows [data-rt]').pop(), v = (k) => last?.querySelector(`[data-rk="${k}"]`).value;
    $('#rtRows').insertAdjacentHTML('beforeend', rtRow(last ? { type: v('type'), days: +v('days'), otRateCents: Math.round(+v('otRate') * 100) } : {})); rtRefresh(); $('#rtRows [data-rt]:last-child [data-rk="amount"]').focus(); };
  $('#rtClose').onclick = $('#rtCancel').onclick = () => $('#rtDlg').close();
  $('#rtForm').addEventListener('submit', async e => {
    e.preventDefault();
    const rates = $$('#rtRows [data-rt]').map(row => { const v = (k) => row.querySelector(`[data-rk="${k}"]`).value, f = row.querySelector('[data-rk="from"]');
      return { from: f.value || (f.dataset.orig === '2000-01-01' ? '2000-01-01' : ''), type: v('type'), amount: v('amount'), days: +v('days') || 6, otRate: v('otRate'), ...(v('type') === 'hourly' ? { otAfter: v('otAfter') } : {}) }; });
    try {
      await api('/api/staff/payroll', { method: 'PUT', body: { rates: { userId: rtUser.user.id, rates } } });
      $('#rtDlg').close(); toast(`${rtUser.user.name}'s rates saved`); loadPyRates(); if (py) loadPayroll(pyPeriod);
    } catch (err) { $('#rtNote').textContent = err.message; $('#rtNote').classList.add('err'); }
  });
  $('#pyRatesBox').addEventListener('toggle', () => { if ($('#pyRatesBox').open && !pyRates) loadPyRates(); });

  // ===================================================================== catalog + settings
  async function loadCatalog() {
    try { catalog = await api('/api/staff/products'); CAT = catalog.categories || CAT; window.__catKinds = catalog.categoryKinds || {}; document.body.classList.toggle('sees-cost', !!catalog.seesCost); renderPosMenu(); if (!$('#view-products').hidden) { invKey = ''; renderProducts(); } } catch (e) { fail(e); }
  }
  async function loadSettings() {
    try { settings = await api('/api/staff/settings'); renderPosLoc(); if (!$('#view-settings').hidden) renderSettings(); } catch (e) { fail(e); }
  }

  // ===================================================================== BOARD
  async function boardTick() {
    if (!me) return;
    const quiet = Date.now() - Math.max(lastTouch, lastChange) > 5 * 60e3;
    if (quiet && !shopAwake()) { // closed and nobody around: rest until shortly before opening
      const nx = nextOpening(), wait = nx ? Math.max(60e3, nx - Date.now()) : 60 * 60e3;
      resting = true;
      $('#syncNote').classList.remove('err');
      $('#syncNote').textContent = `😴 Closed. Resting until ${nx ? fmtTime(nx) : 'opening'} to save data. Tap anywhere to check now.`;
      clearTimeout(timer); timer = setTimeout(() => { resting = false; boardTick(); }, Math.min(wait, 2 ** 31 - 1));
      return;
    }
    resting = false;
    if (!document.hidden) await refreshBoard();
    clearTimeout(timer); timer = setTimeout(boardTick, quiet ? 15000 : 4000);
  }
  function wakeBoard() { resting = false; clearTimeout(timer); boardTick(); }
  async function refreshBoard() {
    try {
      // send the last fingerprint: when nothing changed, the server answers "same" (tiny) instead of the whole board
      const r = await api('/api/staff/orders' + (board?.stamp ? `?since=${encodeURIComponent(board.stamp)}` : ''));
      if (r.same && board) Object.assign(board, { shiftOpen: r.shiftOpen, serverTime: r.serverTime, build: r.build }); else { board = r; lastChange = Date.now(); }
      remember(board.open); remember(board.finished);
      const fresh = seen ? board.open.filter(o => !seen.has(o.id) && o.status === 'new') : [];
      // Don't announce a POS sale on the screen of the cashier who rang it up.
      const loud = fresh.filter(o => !(o.source === 'pos' && o.staffName === me?.user?.name));
      if (fresh.length) toast(`New order #${fresh[0].code} from ${fresh[0].name}`);
      if (loud.length) announce(loud.length > 1 ? `${loud.length} new orders! New orders!` : 'New order! New order!');
      if (P && P.settings.autoNew !== 'off') for (const o of loud) autoPrint(o, P.settings.autoNew);
      seen = new Set([...(seen || []), ...board.open.map(o => o.id)]);
      const unread = board.threads.reduce((a, t) => a + t.unread, 0);
      const msgKey = board.threads.map(t => t.id + ':' + t.lastAt).join('|');
      if (seenMsgs !== null && unread > 0 && msgKey !== seenMsgs) { const t = board.threads.find(x => x.unread); if (t) { toast(`💬 #${t.code} ${t.name}: ${t.lastMessage}`); announce('New message', true); } }
      seenMsgs = msgKey;
      if (!!me.shift !== board.shiftOpen) { await refreshMe(); }
      $('#syncNote').textContent = `Updated ${fmtTime(Date.now())} · live`;
      $('#syncNote').classList.remove('err');
      renderBoard(); renderThreads();
      if (detailId) renderDetail();
      checkUpdates(board);
    } catch (e) {
      if (e.status !== 401) { $('#syncNote').textContent = `Can't reach the server. Retrying… (${e.message})`; $('#syncNote').classList.add('err'); }
    }
  }
  // "Repeat until started": every 30 s, remind while an order is still waiting in New
  // (order-ahead orders only once they're due within 30 minutes).
  setInterval(() => {
    if (!board || !alertPrefs().repeat || !$('#soundToggle').checked) return;
    const waiting = board.open.filter(o => o.status === 'new' && !(o.source === 'pos' && o.staffName === me?.user?.name)
      && (!o.scheduledFor || new Date(o.scheduledFor) - Date.now() < 30 * 60e3));
    if (waiting.length) announce(waiting.length > 1 ? `${waiting.length} orders waiting! New order!` : 'New order! New order!');
  }, 30000);
  {
    const p = alertPrefs();
    $('#alertStyle').value = p.style; $('#alertRepeat').checked = !!p.repeat;
    const save = () => ls.set('dd-alert', { style: $('#alertStyle').value, repeat: $('#alertRepeat').checked });
    $('#alertStyle').addEventListener('change', save);
    $('#alertRepeat').addEventListener('change', save);
    $('#alertTest').addEventListener('click', () => {
      if (!$('#soundToggle').checked) { $('#soundToggle').checked = true; }
      const st = $('#alertStyle').value;
      if (['both', 'voice', 'meow'].includes(st) && !('speechSynthesis' in window)) toast("This browser can't speak. Try Chrome or Safari; the chime still works.");
      announce('New order! New order!');
    });
  }
  async function refreshMe() { try { const d = await api('/api/staff/login'); if (d.signedIn) setMe(d); } catch {} }

  const NEXT = (o) => {
    if (o.status === 'new') return ['making', 'Start making'];
    if (o.status === 'making') return ['ready', 'Mark ready'];
    if (o.status === 'ready') return o.orderType === 'delivery' ? ['delivering', 'Out for delivery'] : ['done', 'Picked up'];
    if (o.status === 'delivering') return ['done', 'Delivered'];
    return null;
  };
  const needsCheck = (o) => o.paymentMethod === 'qrph' && o.paymentStatus === 'submitted';
  const needsPay = (o, next) => next === 'done' && o.paymentMethod === 'counter' && o.paymentStatus !== 'paid';
  // payment lock: one switch per order, for orders still waiting to be paid (counter / cash on delivery, GCash / Maya QR)
  const lockable = (o) => o.status !== 'cancelled' && o.paymentStatus !== 'paid' && ['counter', 'qrph'].includes(o.paymentMethod);
  const lockSwitch = (o) => lockable(o) ? `<button type="button" class="o-lock ${o.payLocked ? 'on' : ''}" data-lock="${esc(o.id)}" role="switch" aria-checked="${o.payLocked ? 'true' : 'false'}" title="${o.payLocked ? 'Payment locked. Tap to unlock' : 'Lock payment for this order'}" ${busy.has(o.id) ? 'disabled' : ''}><span aria-hidden="true">${o.payLocked ? '🔒' : '🔓'}</span><span class="ol-t">${o.payLocked ? 'Locked' : 'Lock'}</span><i aria-hidden="true"></i></button>` : '';
  function renderBoard() {
    if (!board) return;
    const n = board.open.length, t = board.today;
    $('#badge').hidden = !n; $('#badge').textContent = n;
    document.title = (n ? `(${n}) ` : '') + "Demetria's · Staff";
    const aw = board.awaitingPayment;
    $('#awaitBanner').hidden = !aw;
    $('#awaitBanner').textContent = `${aw} online order${aw === 1 ? ' is' : 's are'} waiting for the customer to pay. They'll appear here once paid (or once a GCash reference is sent).`;
    $('#stats').innerHTML = [[n, 'Open orders'], [t.orders, 'Paid orders today'], [money(t.sales_cents), 'Sales today'], [t.items, 'Items today']]
      .map(([v, k]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');
    const cols = [['new', 'New'], ['making', 'Making'], ['ready', 'Ready'], ['delivering', 'Out for delivery']];
    $('#cols').innerHTML = cols.map(([k, title]) => {
      const list = board.open.filter(o => o.status === k);
      return `<div class="col"><h3>${title}<span>${list.length}</span></h3>${list.length ? list.map(ticket).join('') : '<div class="empty">No orders</div>'}</div>`;
    }).join('');
    $('#doneList').innerHTML = board.finished.length
      ? board.finished.map(o => `<div data-open="${esc(o.id)}" class="clickable"><b>#${esc(o.code)} · ${esc(o.name)}</b><span>${o.status === 'done' ? money(o.totalCents) : PAYST[o.paymentStatus] || 'Cancelled'}${o.staffName ? ' · ' + esc(o.staffName) : ''}</span></div>`).join('')
      : '<p class="hint">Finished orders show up here.</p>';
  }
  const ticket = (o) => {
    const nx = NEXT(o), late = o.source !== 'pos' && o.status !== 'ready' && o.status !== 'delivering' && new Date(o.pickupAt) < Date.now();
    const d = o.delivery;
    const ahead = o.scheduledFor ? (new Date(o.scheduledFor) - Date.now()) / 60000 : null; // minutes until an order-ahead is due
    const later = ahead != null && ahead > 45 && o.status === 'new';
    return `
    <div class="ticket ${o.status} ${late ? 'late' : ''} ${later ? 'later' : ''}">
      <div class="t-top"><b>#${esc(o.code)}</b><span>${esc(o.name)}<br>${o.source === 'pos' ? esc(o.pickupLabel) : `${o.scheduledFor ? fmtWhen(o.pickupAt) : fmtTime(o.pickupAt)} · ${rel(o.pickupAt)}`}</span></div>
      ${o.scheduledFor ? `<div class="sched-tag ${ahead != null && ahead <= 30 && ahead > -60 ? 'due' : ''}">⏰ Order ahead · ${o.orderType === 'delivery' ? 'deliver' : 'pickup'} ${fmtWhen(o.scheduledFor)}${later ? '<br><small>Start about 15 minutes before</small>' : ahead != null && ahead <= 30 && ahead > 0 ? '<br><small>Start making it now</small>' : ''}</div>` : ''}
      ${o.orderType === 'delivery' ? `<div class="deliv-tag">🛵 Delivery · ${d?.km ?? '?'} km<br><small>${esc(d?.address || '')}${d?.landmark ? ' · ' + esc(d.landmark) : ''}</small><br><a href="https://www.google.com/maps?q=${d?.lat},${d?.lng}" target="_blank" rel="noopener">Map</a> · <span class="mono">${esc(d?.phone || '')}</span></div>` : ''}
      <ul>${o.items.map(i => `<li>${itemLine(i)}</li>`).join('')}</ul>
      ${o.note ? `<div class="nt">“${esc(o.note)}”</div>` : ''}
      ${o.unread || o.lastMessage ? `<button type="button" class="msg-chip ${o.unread ? 'new' : ''}" data-chat="${esc(o.id)}">💬 ${o.unread ? `${o.unread} new · ` : ''}${esc(o.lastMessage || '')}</button>` : ''}
      <div class="t-top"><span>${payBadge(o)}</span><span>${money(o.totalCents)}</span></div>
      ${lockSwitch(o) ? `<div class="o-lock-row">${lockSwitch(o)}${o.payLocked ? '<small>Payment can\'t be taken until unlocked</small>' : ''}</div>` : ''}
      ${needsCheck(o) ? `<div class="ref-box">Check your GCash for <b>${money(o.totalCents)}</b>, ref <b>${esc(o.reference)}</b></div>` : ''}
      <div class="t-actions">
        ${needsCheck(o)
          ? (o.payLocked ? '<button class="add locked" type="button" disabled>🔒 Payment locked</button>'
            : `<button class="add" type="button" data-pay="verify" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>Payment received</button>
             <button class="add ghost" type="button" data-pay="reject" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>Not received</button>`)
          : nx ? (needsPay(o, nx[0]) && o.payLocked ? `<button class="add locked" type="button" disabled>🔒 Collect ${money(o.totalCents)} locked</button>`
            : `<button class="add" type="button" data-st="${nx[0]}" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>${needsPay(o, nx[0]) ? `${nx[1]} · collect ${money(o.totalCents)}` : nx[1]}</button>`) : ''}
        <button class="add ghost" type="button" data-open="${esc(o.id)}">Details</button>
      </div>
    </div>`;
  };
  document.addEventListener('click', (e) => {
    const l = e.target.closest('[data-lock]'); if (l) return togglePayLock(l.dataset.lock);
    const p = e.target.closest('[data-pay]'); if (p && p.dataset.id) return payAction(p.dataset.id, p.dataset.pay);
    const s = e.target.closest('[data-st]'); if (s) return setStatus(s.dataset.id, s.dataset.st);
    const c = e.target.closest('[data-chat]'); if (c) return openChat(c.dataset.chat);
    const d = e.target.closest('[data-open]'); if (d) return openDetail(d.dataset.open);
  });

  async function togglePayLock(id) {
    const o = cache.get(id); if (!o || busy.has(id)) return;
    const lock = !o.payLocked;
    if (!lock && !confirm(`Unlock payment for #${o.code}?\nStaff will be able to collect ${money(o.totalCents)} or mark it as received.`)) return;
    busy.add(id); renderBoard(); renderDetail();
    try { const x = await api('/api/staff/orders', { method: 'PATCH', body: { id, payLock: lock } }); cache.set(x.id, x); toast(lock ? `🔒 #${x.code}: payment locked` : `🔓 #${x.code}: payment unlocked`); }
    catch (err) { fail(err); }
    busy.delete(id); renderBoard(); renderDetail(); refreshBoard();
  }
  async function setStatus(id, status, reason) {
    const o = cache.get(id);
    if (o && needsPay(o, status)) return openPay(o);
    busy.add(id); renderBoard(); renderDetail();
    try {
      const x = await api('/api/staff/orders', { method: 'PATCH', body: { id, status, reason } });
      cache.set(x.id, x);
      if (status === 'cancelled') toast(x.paymentStatus === 'refunded' ? `#${x.code} cancelled and ${money(x.totalCents)} refunded` : x.paymentStatus === 'voided' ? `#${x.code} cancelled. Give back ${money(x.totalCents)}${x.paymentMethod === 'qrph' ? ' by GCash' : ''}.` : `#${x.code} cancelled`);
    } catch (err) { fail(err); }
    busy.delete(id); await refreshBoard(); renderDetail();
    if (!$('#view-orders').hidden) loadHistory(true);
  }
  async function payAction(id, action) {
    if (action !== 'check' && cache.get(id)?.payLocked) return toast('🔒 This payment is locked. Unlock it on the order first.');
    busy.add(id); renderBoard(); renderDetail();
    try {
      const o = await api('/api/staff/payment', { method: 'POST', body: { id, action } });
      cache.set(o.id, o);
      toast({ check: o.paymentStatus === 'paid' ? 'Payment confirmed' : 'Not paid yet', verify: `#${o.code} paid. Start making it!`, reject: `#${o.code}: payment not received` }[action]);
    } catch (err) { fail(err); }
    busy.delete(id); renderDetail(); refreshBoard();
  }

  // ---------- split payment panel (POS + collecting a counter order) ----------
  function payPanel(root, getTotal, onChange) {
    let lines = [{ method: 'cash', cents: null }];
    let tendered = '';
    const total = () => getTotal();
    const filled = () => lines.reduce((a, l) => a + (l.cents ?? 0), 0);
    function draw() {
      const t = total();
      if (lines.length === 1) lines[0].cents = t;
      const cashSum = lines.filter(l => l.method === 'cash').reduce((a, l) => a + (l.cents || 0), 0);
      const tc = tendered === '' ? null : toCents(tendered);
      const rem = t - filled();
      root.innerHTML = `
        <fieldset class="pay-lines"><legend>Payment${lines.length > 1 ? ' · split' : ''}</legend>
          ${lines.map((l, i) => `<div class="pay-line">
            <select data-pl-m="${i}" aria-label="Method">${['cash', 'gcash', 'paymaya'].map(m => `<option value="${m}" ${l.method === m ? 'selected' : ''}>${PAY[m]}</option>`).join('')}</select>
            <input data-pl-c="${i}" type="number" inputmode="decimal" step="0.01" min="0" value="${l.cents == null ? '' : (l.cents / 100).toFixed(2).replace(/\.00$/, '')}" ${lines.length === 1 ? 'readonly' : ''} aria-label="Amount">
            ${l.method !== 'cash' ? `<input data-pl-r="${i}" maxlength="60" value="${esc(l.ref || '')}" placeholder="Ref no." aria-label="Reference number">` : '<span></span>'}
            ${lines.length > 1 ? `<button type="button" class="x sm" data-pl-x="${i}" aria-label="Remove">×</button>` : ''}
          </div>`).join('')}
          <div class="pay-tools">
            <button type="button" class="linkbtn" data-pl-add>+ Split payment</button>
            ${lines.length > 1 ? `<button type="button" class="linkbtn" data-pl-fill>Fill remaining (${money(Math.max(0, rem))})</button><span class="${rem === 0 ? 'ok' : 'bad'}">${rem === 0 ? 'Adds up ✓' : rem > 0 ? `${money(rem)} left` : `${money(-rem)} too much`}</span>` : ''}
          </div>
        </fieldset>
        ${cashSum > 0 ? `<div class="field"><label>Cash received (cash part ${money(cashSum)})</label><input data-pl-t type="number" inputmode="decimal" min="0" step="1" value="${esc(tendered)}" placeholder="Exact amount"></div>
          <div class="quick">${[...new Set([cashSum, Math.ceil(cashSum / 10000) * 10000, 20000, 50000, 100000].filter(v => v >= cashSum && cashSum > 0))].sort((a, b) => a - b).slice(0, 5).map(v => `<button type="button" data-pl-q="${v}">${v === cashSum ? 'Exact' : money(v)}</button>`).join('')}</div>
          <p class="change ${tc != null && tc < cashSum ? 'short' : ''}">${tc == null ? `Change: <b>${money(0)}</b> (exact)` : tc < cashSum ? `Short by <b>${money(cashSum - tc)}</b>` : `Change: <b>${money(tc - cashSum)}</b>`}</p>` : ''}
        ${lines.some(l => ['gcash', 'paymaya'].includes(l.method)) && settings?.qr?.image ? '<button class="btn ghost" type="button" data-pl-qr>Show our QR to the customer</button>' : ''}`;
      onChange && onChange();
    }
    root.addEventListener('change', (e) => {
      const m = e.target.dataset.plM; if (m != null) { lines[+m].method = e.target.value; draw(); }
    });
    root.addEventListener('input', (e) => {
      const c = e.target.dataset.plC; if (c != null) { lines[+c].cents = toCents(e.target.value); onChange && onChange(); const span = root.querySelector('.pay-tools span'); if (span) { const rem = total() - filled(); span.className = rem === 0 ? 'ok' : 'bad'; span.textContent = rem === 0 ? 'Adds up ✓' : rem > 0 ? `${money(rem)} left` : `${money(-rem)} too much`; } return; }
      const r = e.target.dataset.plR; if (r != null) { lines[+r].ref = e.target.value; return; }
      if (e.target.dataset.plT != null) { tendered = e.target.value; onChange && onChange(); const cashSum = lines.filter(l => l.method === 'cash').reduce((a, l) => a + (l.cents || 0), 0); const tc = tendered === '' ? null : toCents(tendered); const p = root.querySelector('.change'); if (p) { p.className = 'change' + (tc != null && tc < cashSum ? ' short' : ''); p.innerHTML = tc == null ? `Change: <b>${money(0)}</b> (exact)` : tc < cashSum ? `Short by <b>${money(cashSum - tc)}</b>` : `Change: <b>${money(tc - cashSum)}</b>`; } }
    });
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-pl-add]')) { const rem = total() - filled(); if (lines.length === 1) lines[0].cents = total(); lines.push({ method: lines.some(l => l.method === 'gcash') ? 'paymaya' : 'gcash', cents: lines.length === 1 ? 0 : Math.max(0, rem) }); if (lines.length === 2) { lines[0].cents = null; lines[1].cents = null; } draw(); return; }
      const x = e.target.closest('[data-pl-x]'); if (x) { lines.splice(+x.dataset.plX, 1); draw(); return; }
      if (e.target.closest('[data-pl-fill]')) { const rem = total() - filled(); const empty = lines.find(l => !l.cents) || lines[lines.length - 1]; empty.cents = (empty.cents || 0) + rem; draw(); return; }
      const q = e.target.closest('[data-pl-q]'); if (q) { tendered = String(+q.dataset.plQ / 100); draw(); return; }
      if (e.target.closest('[data-pl-qr]')) { $('#posQrAmt').textContent = money(lines.filter(l => ['gcash', 'paymaya'].includes(l.method)).reduce((a, l) => a + (l.cents || 0), 0)); const useM = (lines.some(l => l.method === 'paymaya') && settings.qr.maya?.image) || !settings.qr.image, Q = useM ? settings.qr.maya : settings.qr; $('#posQrImg').src = Q.image; $('#posQrName').textContent = `${useM ? 'Maya' : 'GCash'} · ${Q.name || ''}`; $('#posQrDlg').showModal(); }
    });
    draw();
    return {
      reset() { lines = [{ method: 'cash', cents: null }]; tendered = ''; draw(); },
      redraw: draw,
      value() {
        const t = total();
        if (lines.length === 1) lines[0].cents = t;
        const sum = filled(), cashSum = lines.filter(l => l.method === 'cash').reduce((a, l) => a + (l.cents || 0), 0);
        const tc = tendered === '' ? null : toCents(tendered);
        let error = '';
        if (lines.some(l => !l.cents || l.cents <= 0)) error = 'Enter an amount for each payment part.';
        else if (sum !== t) error = sum < t ? `Payments are ${money(t - sum)} short.` : `Payments are ${money(sum - t)} too much.`;
        else if (cashSum > 0 && tc != null && tc < cashSum) error = 'Cash received is less than the cash part.';
        return { error, payments: lines.map(l => ({ method: l.method, cents: l.cents, ref: l.ref })), tenderedCents: cashSum > 0 ? (tc ?? cashSum) : undefined, method: lines.length > 1 ? 'split' : lines[0].method };
      },
    };
  }
  $('#posQrClose').onclick = () => $('#posQrDlg').close();

  // ---------- collect payment for a pay-at-counter / cash-on-delivery order ----------
  let payOrder = null;
  const payBox = payPanel($('#payPanel'), () => payOrder?.totalCents || 0, () => {});
  function openPay(o) {
    if (o.payLocked) return toast('🔒 This payment is locked. Unlock it on the order first.');
    if (!me.shift) { toast('Open your shift first (Shift tab).'); location.hash = '#shift'; return; }
    payOrder = o; payBox.reset();
    $('#payCode').textContent = `#${o.code} · ${o.name}`; $('#payTotal').textContent = money(o.totalCents);
    $('#paySubmit').textContent = o.orderType === 'delivery' ? 'Paid · mark as delivered' : 'Paid · mark as picked up';
    $('#payNote').textContent = ''; $('#payDlg').showModal();
  }
  $('#payClose').onclick = () => $('#payDlg').close();
  $('#payForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = payBox.value();
    if (v.error) { $('#payNote').textContent = v.error; $('#payNote').classList.add('err'); return; }
    $('#paySubmit').disabled = true;
    try {
      const x = await api('/api/staff/orders', { method: 'PATCH', body: { id: payOrder.id, status: 'done', payments: v.payments, tenderedCents: v.tenderedCents } });
      cache.set(x.id, x); $('#payDlg').close();
      toast(`#${x.code} paid${x.changeCents ? ` · change ${money(x.changeCents)}` : ''}`);
      refreshBoard(); renderDetail();
    } catch (err) { $('#payNote').textContent = err.message; $('#payNote').classList.add('err'); }
    $('#paySubmit').disabled = false;
  });

  // ===================================================================== DETAIL PANEL
  let detailId = null, armed = null;
  const drawer = $('#detail'), scrim = $('#scrim');
  function openDetail(id) { closeChat(); detailId = id; armed = null; renderDetail(); drawer.classList.add('open'); drawer.inert = false; scrim.classList.add('on'); setTimeout(() => $('#dClose').focus(), 50); }
  function closeDetail() { detailId = null; drawer.classList.remove('open'); drawer.inert = true; if (!chatId) scrim.classList.remove('on'); }
  $('#dClose').onclick = closeDetail;
  scrim.onclick = () => { closeDetail(); closeChat(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { closeDetail(); closeChat(); } });
  // ---------- "Add stamp": put one of TODAY's orders on a customer's stamp card (they forgot to give their number)
  const canStamp = (o) => { const c = catalog?.loyalty || {};
    return !!(c.enabled && can('pos') && !o.loyaltyPhone && o.status !== 'cancelled' && cafeDate(new Date(o.createdAt), 4) === cafeDate(new Date(), 4) && loyEarn(c, o.items) > 0); };
  const stampBox = (o) => canStamp(o) ? `<form class="stamp-add" data-stamp-add="${esc(o.id)}">
      <label>🎟️ Customer forgot their stamp? Add it here <small>(today's orders only · ${catalog.loyalty.perDay ? `${catalog.loyalty.perDay} per day per number` : 'no daily limit'})</small></label>
      <div class="row"><input inputmode="tel" maxlength="16" placeholder="Mobile number, e.g. 0917 123 4567" aria-label="Customer mobile number"><button class="btn" type="submit">Add stamp</button></div>
      <p class="note" data-stamp-msg></p></form>` : '';
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('[data-stamp-add]'); if (!f) return;
    e.preventDefault();
    const btn = f.querySelector('button'), msg = f.querySelector('[data-stamp-msg]'); btn.disabled = true; msg.textContent = 'Adding…';
    try {
      const r = await api('/api/staff/loyalty', { method: 'POST', body: { orderId: f.dataset.stampAdd, phone: f.querySelector('input').value } });
      cache.set(r.order.id, r.order);
      const c = r.card, need = c.needed;
      toast(r.paid ? `🎟️ Stamp added: ${c.stamps} of ${need}${c.ready ? ' · free item ready!' : ''}` : `🎟️ Stamp saved: it counts once the order is paid`);
      if (detailId === r.order.id) renderDetail();
      if ($('#rcptDlg').open) showReceipt(r.order);
    } catch (err) { msg.textContent = err.message; msg.classList.add('err'); btn.disabled = false; }
  });
  document.addEventListener('change', async e => {
    const sel = e.target.closest('#detail [data-cupline]'); if (!sel || !detailId) return;
    try { await api('/api/staff/orders', { method: 'PATCH', body: { id: detailId, index: +sel.dataset.cupline, cup: sel.value } }); toast(`Cup changed: ${CUPN[sel.value]}`); await refreshBoard(); }
    catch (err) { fail(err); await refreshBoard(); }
  });
  function renderDetail() {
    const o = cache.get(detailId); if (!o) return;
    const qr = o.paymentMethod === 'qrph', online = o.source !== 'pos' && ['gcash', 'paymaya', 'card'].includes(o.paymentMethod), b = busy.has(o.id);
    const d = o.delivery;
    $('#dTitle').innerHTML = `#${esc(o.code)} <span class="pill ${o.status}" style="vertical-align:middle">${STATUS[o.status]}</span>`;
    $('#dBody').innerHTML = `
      <dl class="dl">
        <dt>Customer</dt><dd>${esc(o.name)}</dd>
        <dt>Ordered</dt><dd>${fmtDT(o.createdAt)}</dd>
        ${o.scheduledFor ? `<dt>Order ahead</dt><dd><b>${fmtWhen(o.scheduledFor)}</b></dd>` : ''}
        <dt>${o.source === 'pos' ? 'Type' : o.orderType === 'delivery' ? 'Delivery' : 'Pickup'}</dt><dd>${o.source === 'pos' ? `POS · ${esc(o.pickupLabel)}` : esc(o.pickupLabel)}${o.source !== 'pos' ? ` (${fmtTime(o.pickupAt)})` : ''}</dd>
        ${d ? `<dt>Address</dt><dd>${esc(d.address)}${d.landmark ? `<br><small>${esc(d.landmark)}</small>` : ''}<br><a href="https://www.google.com/maps?q=${d.lat},${d.lng}" target="_blank" rel="noopener">Open in Google Maps</a></dd><dt>Phone</dt><dd class="mono">${esc(d.phone)}</dd>` : ''}
        <dt>Payment</dt><dd>${payBadge(o)}</dd>
        ${(o.payments || []).length > 1 ? `<dt>Paid with</dt><dd>${o.payments.map(p => `${PAY[p.method]} ${money(p.cents)}${p.ref ? ` <small>(${esc(p.ref)})</small>` : ''}`).join('<br>')}</dd>` : ''}
        ${o.staffName ? `<dt>Staff</dt><dd>${esc(o.staffName)}</dd>` : ''}
        ${o.paidAt ? `<dt>Paid at</dt><dd>${fmtDT(o.paidAt)}</dd>` : ''}
        ${o.loyaltyPhone ? `<dt>Stamp card</dt><dd>🎟️ <span class="mono">${esc(o.loyaltyPhone)}</span>${o.loyaltyEarn ? ` · +${o.loyaltyEarn} stamp${o.loyaltyEarn === 1 ? '' : 's'}` : ''}${o.loyaltyUsed ? ' · free item used' : ''}</dd>` : ''}
        ${o.discountCents ? `<dt>Discount</dt><dd>${esc(o.discountType)} · −${money(o.discountCents)}</dd>` : ''}
        ${o.tenderedCents != null ? `<dt>Cash</dt><dd>${money(o.tenderedCents)} received · ${money(o.changeCents)} change</dd>` : ''}
        ${o.reference ? `<dt>${qr ? (o.qrWallet === 'maya' ? 'Maya ref' : o.qrWallet === 'gcash' ? 'GCash ref' : 'Customer ref') : 'Reference'}</dt><dd class="mono">${esc(o.reference)}</dd>` : ''}
        ${o.paymentId ? `<dt>PayMongo ID</dt><dd class="mono">${esc(o.paymentId)}</dd>` : ''}
        ${o.refundId ? `<dt>Refund ID</dt><dd class="mono">${esc(o.refundId)}</dd>` : ''}
      </dl>
      <div class="d-items">${o.items.map((i, n) => `<div><b>${i.qty} × ${esc(i.name)}</b><span>${money(i.unitCents * i.qty)}</span>${i.oz ? `<small class="sz">${i.oz} oz</small>${o.status !== 'cancelled' ? `<label class="cup-pick">Cup <select data-cupline="${n}">${Object.entries(CUPN).map(([k, v]) => `<option value="${k}" ${(i.cup || 'none') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` : ''}` : ''}${i.opts ? `<small>${esc(i.opts)}</small>` : ''}${promoTag(i)}${(i.addons || []).map(a => `<small>+ ${esc(a.name)} (${money(a.cents)} each)</small>`).join('')}${i.note ? `<small class="item-note">📝 ${esc(i.note)}</small>` : ''}</div>`).join('')}</div>
      ${o.note ? `<div class="nt" style="background:var(--surface);padding:10px 12px;border-radius:10px">“${esc(o.note)}”</div>` : ''}
      ${o.deliveryFeeCents ? `<div class="r2"><span>Delivery fee</span><span>${money(o.deliveryFeeCents)}</span></div>` : ''}
      <div class="total">Total <span>${money(o.totalCents)}</span></div>
      <div class="row-btns"><button class="btn ghost" type="button" data-chat="${esc(o.id)}">💬 Messages${o.unread ? ` (${o.unread})` : ''}</button>${o.paymentStatus === 'paid' ? `<button class="btn ghost" type="button" id="dReceipt">Receipt</button>` : ''}<button class="btn ghost" type="button" id="dTicket">🧾 Ticket</button></div>
      ${stampBox(o)}`;
    const rb = $('#dReceipt'); if (rb) rb.onclick = () => showReceipt(o);
    $('#dTicket').onclick = () => btPrint(o, 'ticket');
    const acts = [], nx = NEXT(o);
    const onBoard = qr ? o.paymentStatus === 'paid' : !online || ['paid', 'refunded'].includes(o.paymentStatus);
    if (lockable(o)) acts.push(lockSwitch(o));
    if (qr && o.paymentStatus === 'submitted' && o.status !== 'cancelled' && o.payLocked) acts.push('<button class="btn locked" type="button" disabled>🔒 Payment locked</button>');
    else if (qr && o.paymentStatus === 'submitted' && o.status !== 'cancelled') {
      acts.push(`<button class="btn" type="button" data-act="pay:verify" ${b ? 'disabled' : ''}>Payment received</button>`);
      acts.push(`<button class="btn danger" type="button" data-act="pay:reject" ${b ? 'disabled' : ''}>Not received</button>`);
    }
    if (nx && onBoard && needsPay(o, nx[0]) && o.payLocked) acts.push('<button class="btn locked" type="button" disabled>🔒 Collecting payment is locked</button>');
    else if (nx && onBoard) acts.push(`<button class="btn" type="button" data-act="st:${nx[0]}" ${b ? 'disabled' : ''}>${needsPay(o, nx[0]) ? `${nx[1]} · collect payment` : nx[1]}</button>`);
    if (online && ['pending', 'expired', 'failed'].includes(o.paymentStatus)) acts.push(`<button class="btn ghost" type="button" data-act="pay:check" ${b ? 'disabled' : ''}>Check payment with PayMongo</button>`);
    const finishedVoid = o.status === 'done' && o.paymentStatus === 'paid' && can('void'); // void / refund after the sale
    if (finishedVoid || (['new', 'making', 'ready', 'delivering'].includes(o.status) && (o.paymentStatus !== 'paid' || can('void')))) {
      const refundable = online && o.paymentStatus === 'paid';
      const back = o.paymentStatus === 'paid' && !refundable;
      const label = armed === o.id ? (refundable ? `Confirm: cancel & refund ${money(o.totalCents)}` : back ? `Confirm: cancel, return ${money(o.totalCents)}` : 'Confirm cancel')
        : (refundable ? 'Cancel & refund' : o.source === 'pos' ? 'Void sale' : back ? 'Cancel (return money)' : 'Cancel order');
      acts.push(`<button class="btn danger ${armed === o.id ? 'armed' : ''}" type="button" data-act="cancel" ${b ? 'disabled' : ''}>${label}</button>`);
    }
    $('#dFoot').innerHTML = acts.length ? `<div class="row">${acts.join('')}</div>` : '<p class="note">No actions for this order.</p>';
  }
  $('#dFoot').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || !detailId) return;
    const [kind, arg] = b.dataset.act.split(':');
    if (kind === 'st') setStatus(detailId, arg);
    else if (kind === 'pay') payAction(detailId, arg);
    else if (kind === 'cancel') {
      if (armed !== detailId) { armed = detailId; renderDetail(); setTimeout(() => { if (armed === detailId) { armed = null; renderDetail(); } }, 5000); }
      else {
        armed = null;
        const o = cache.get(detailId);
        if (o?.status === 'done') {
          const why = prompt(`Why are you voiding #${o.code} (${money(o.totalCents)})?\nFor example: rung up twice, wrong item, customer returned it.`);
          if (!why || why.trim().length < 3) { toast('Not voided: a reason is needed.'); return renderDetail(); }
          return setStatus(detailId, 'cancelled', why.trim());
        }
        setStatus(detailId, 'cancelled');
      }
    }
  });

  // ===================================================================== MESSAGES
  let chatId = null, chatTimer = null;
  const msgPanel = $('#msgPanel');
  const QUICK = ['Being prepared now!', 'Ready for pickup!', 'Rider is on the way!', 'Sorry for the wait, almost done.', 'Thank you!'];
  function renderThreads() {
    const unread = (board?.threads || []).reduce((a, t) => a + t.unread, 0);
    $('#msgBadge').hidden = !unread; $('#msgBadge').textContent = unread;
    if (msgPanel.classList.contains('open') && !chatId) drawThreads();
  }
  function drawThreads() {
    $('#mpTitle').textContent = 'Messages'; $('#mpForm').hidden = true;
    const th = board?.threads || [];
    $('#mpBody').innerHTML = th.length ? th.map(t => `<button type="button" class="thread ${t.unread ? 'new' : ''}" data-thread="${esc(t.id)}">
      <b>#${esc(t.code)} · ${esc(t.name)}</b>${t.unread ? `<span class="badge">${t.unread}</span>` : ''}<small>${esc(t.lastMessage || '')}</small><small>${fmtTime(t.lastAt)} · ${STATUS[t.status] || ''}${t.orderType === 'delivery' ? ' · delivery' : ''}</small></button>`).join('')
      : '<p class="hint">No customer messages in the last 12 hours.</p>';
  }
  $('#msgBtn').onclick = () => { closeDetail(); chatId = null; drawThreads(); msgPanel.classList.add('open'); msgPanel.inert = false; scrim.classList.add('on'); };
  $('#mpBody').addEventListener('click', e => { const t = e.target.closest('[data-thread]'); if (t) openChat(t.dataset.thread); });
  function closeChat() { chatId = null; clearInterval(chatTimer); msgPanel.classList.remove('open'); msgPanel.inert = true; if (!detailId) scrim.classList.remove('on'); }
  $('#mpClose').onclick = () => { if (chatId) { chatId = null; clearInterval(chatTimer); drawThreads(); } else closeChat(); };
  async function openChat(id) {
    closeDetail(); chatId = id;
    msgPanel.classList.add('open'); msgPanel.inert = false; scrim.classList.add('on');
    $('#mpForm').hidden = false;
    $('#mpQuick').innerHTML = QUICK.map(q => `<button type="button" data-q>${esc(q)}</button>`).join('');
    await loadChat();
    clearInterval(chatTimer); chatTimer = setInterval(() => { if (!document.hidden && chatId) loadChat(); }, 4000);
    setTimeout(() => $('#mpInput').focus(), 60);
  }
  async function loadChat(post) {
    try {
      const d = post ? await api('/api/staff/messages', { method: 'POST', body: { orderId: chatId, body: post } }) : await api(`/api/staff/messages?order=${encodeURIComponent(chatId)}`);
      const o = d.order; cache.set(o.id, { ...cache.get(o.id), ...o, unread: 0 });
      $('#mpTitle').innerHTML = `#${esc(o.code)} · ${esc(o.name)} <button type="button" class="linkbtn" data-open="${esc(o.id)}">order</button>`;
      const log = d.messages.map(m => `<div class="bubble-msg ${m.from === 'staff' ? 'me' : 'them'}">${esc(m.body)}<small>${m.from === 'staff' ? esc(m.staffName || 'Staff') : esc(o.name)} · ${fmtTime(m.at)}</small></div>`).join('');
      $('#mpBody').innerHTML = `<p class="hint">${STATUS[o.status]}${o.orderType === 'delivery' ? ` · delivery to ${esc(o.delivery?.address || '')}` : ''}</p><div class="chat-log big">${log || '<p class="hint">No messages yet.</p>'}</div>`;
      const l = $('.chat-log', msgPanel); if (l) l.scrollTop = l.scrollHeight;
    } catch (e) { fail(e); }
  }
  $('#mpForm').addEventListener('submit', async e => { e.preventDefault(); const v = $('#mpInput').value.trim(); if (!v) return; $('#mpInput').value = ''; await loadChat(v); refreshBoard(); });
  $('#mpQuick').addEventListener('click', async e => { const b = e.target.closest('[data-q]'); if (b) { await loadChat(b.textContent); refreshBoard(); } });

  // ===================================================================== POS
  let posCat = 'all', ticketLines = ls.get('dd-pos-ticket', []), pdItem = null, pdQty = 1, posBusy = false;
  const prodById = () => Object.fromEntries(catalog.products.map(p => [p.id, p]));
  const addonById = () => Object.fromEntries(catalog.addons.map(a => [a.id, a]));
  const posPromo = (p) => promoFor(p, catalog.promos, new Date(), catalog.tz);
  const posUnit = (l) => { const p = prodById()[l.id]; const A = addonById(); return (p?.price || 0) - (posPromo(p)?.off || 0) + (l.addons || []).reduce((a, id) => a + (A[id]?.price || 0), 0); };
  const DISC = { senior: 20, pwd: 20, staff: 10 }, DISC_LABEL = { senior: 'Senior citizen 20%', pwd: 'PWD 20%', staff: 'Staff 10%' };
  let posCode = null; // promo code checked at the POS
  let posStamp = { card: null, redeem: false }; // stamp card looked up at the POS
  let posCodes = null, posCodesAt = 0; // saved codes listed under the code box
  // Same rules as the server (lib/promocodes.js, lib/staff/pos.js).
  // "Buy this, get that" codes: same rules as the server (lib/promocodes.js → bogoReward).
  function bogoReward(b, lines, used) {
    const units = [];
    lines.forEach((l, i) => { const base = l.unitCents - (l.addons || []).reduce((a, x) => a + (x.cents || 0), 0); for (let k = used?.get(i) || 0; k < l.qty; k++) units.push({ id: l.id, base }); });
    const getU = units.filter(u => b.getIds.includes(u.id)).sort((x, y) => x.base - y.base), buyU = units.filter(u => b.buyIds.includes(u.id)), per = Math.max(1, b.buyQty || 1);
    let best = 0;
    for (let r = 1; r <= getU.length && (!b.max || r <= b.max); r++) { const chosen = new Set(getU.slice(0, r)); if (buyU.filter(u => !chosen.has(u)).length >= r * per) best = r; else break; }
    return { offCents: getU.slice(0, best).reduce((a, u) => a + Math.round((u.base * Math.min(100, b.getPct)) / 10000) * 100, 0), rewards: best, need: best ? '' : buyU.length < per ? 'buy' : 'get' };
  }
  const bogoNeedText = (c, need) => need === 'buy' ? `${c.code}: buy ${c.bogo.buyQty > 1 ? c.bogo.buyQty + ' × ' : ''}${c.bogo.buyLabel} first.` : `${c.code}: add ${c.bogo.getLabel} (${c.bogo.getPct >= 100 ? 'free' : c.bogo.getPct + '% off'}).`;
  // Stamp card: same rules as the server (lib/loyalty.js).
  const loyQualifies = (cfg, l) => (cfg.ids?.length || cfg.cats?.length ? cfg.ids.includes(l.id) || cfg.cats.includes(l.cat) : kindOf(l.cat) === 'drink');
  const loyEarn = (cfg, lines, reward = 0) => Math.max(0, lines.filter(l => loyQualifies(cfg, l)).reduce((a, l) => a + l.qty, 0) - reward);
  function loyReward(cfg, lines, used) {
    let best = null;
    lines.forEach((l, i) => { if (!loyQualifies(cfg, l) || l.qty - (used?.get(i) || 0) <= 0) return; const base = l.unitCents - (l.addons || []).reduce((a, x) => a + (x.cents || 0), 0); if (!best || base > best.base) best = { i, base }; });
    return best ? { offCents: cfg.maxCents ? Math.min(best.base, cfg.maxCents) : best.base, line: best.i } : { offCents: 0, line: -1 };
  }
  const stampDots = (n, need) => Array.from({ length: need }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('');
  // "Add something?" suggestions: same order as the website (lib/upsell.js): your rules, bought together, then a popular pastry / drink.
  function suggestFor(lines, up, max = 3) {
    if (!up?.enabled || !lines.length) return [];
    const P = prodById(), inCart = new Set(lines.map(l => l.id)), out = [], only = up.onlyCats || [];
    const BUNDLE_NAME = /\bb1t1\b|buy\s*1\s*take\s*1|\bbundle\b|\bpromo\b/i; // promo bundles made as their own product are never suggested
    const push = (id, why) => { const p = P[id]; if (p && p.price != null && !p.soldOut && !inCart.has(id) && !BUNDLE_NAME.test(p.name) && (!only.length || only.includes(p.cat)) && !out.some(o => o.id === id)) out.push({ id, why }); };
    for (const r of up.rules || []) if (lines.some(l => r.whenIds.includes(l.id) || r.whenCats.includes(P[l.id]?.cat))) r.suggestIds.forEach(id => push(id, r.text));
    if (up.auto) lines.forEach(l => (up.pairs?.[l.id] || []).forEach(id => push(id, 'Often ordered together')));
    const kinds = new Set(lines.map(l => kindOf(P[l.id]?.cat))), order = [...(up.popular || []), ...catalog.products.map(p => p.id)];
    if (only.length) order.forEach(id => push(id, ''));
    else {
      if (kinds.has('drink') && !kinds.has('food')) order.filter(id => P[id]?.cat === 'pastries').forEach(id => push(id, 'Great with a drink'));
      if (kinds.has('food') && !kinds.has('drink')) order.filter(id => kindOf(P[id]?.cat) === 'drink').forEach(id => push(id, 'Something to drink?'));
    }
    return out.slice(0, max);
  }
  const codeOff = (c, sub, lines = [], used = null) => { if (!c || sub < (c.minCents || 0)) return 0; if (c.kind === 'bogo') return Math.min(bogoReward(c.bogo, lines, used).offCents, sub); let off = Math.round((c.kind === 'pct' ? (sub * c.value) / 100 : c.value) / 100) * 100; if (c.kind === 'pct' && c.maxOffCents) off = Math.min(off, c.maxOffCents); return Math.max(0, Math.min(off, sub)); };
  const posTotals = () => {
    const gross = ticketLines.reduce((a, l) => a + posUnit(l) * l.qty, 0);
    const A = addonById();
    const P0 = prodById();
    const pl = ticketLines.map(l => ({ id: l.id, cat: P0[l.id]?.cat, name: P0[l.id]?.name, qty: l.qty, unitCents: posUnit(l), addons: (l.addons || []).map(id => ({ cents: A[id]?.price || 0 })) }));
    const deal = applyDeals(pl, (catalog.deals || []).filter(x => dealOn(x)));
    const cfgL = catalog.loyalty || {};
    let loy = { off: 0, earn: 0, label: '' };
    if (cfgL.enabled && posStamp.card) {
      if (posStamp.redeem && posStamp.card.ready) {
        const r = loyReward(cfgL, pl, deal.used);
        if (r.offCents) { deal.used.set(r.line, (deal.used.get(r.line) || 0) + 1); loy = { off: r.offCents, earn: loyEarn(cfgL, pl, 1), label: `🎟️ Free ${pl[r.line].name}` }; }
      } else loy.earn = loyEarn(cfgL, pl);
      if (posStamp.card.todayLeft != null) loy.earn = Math.min(loy.earn, posStamp.card.todayLeft); // max stamps per day
    }
    const sub = gross - deal.offCents - loy.off; // other discounts are on the price after the deal and the stamp card
    const d = $('#posDisc').value;
    let disc = 0, label = DISC_LABEL[d] || '';
    if (DISC[d]) disc = Math.round(sub * DISC[d] / 100);
    else if (d === 'code') { disc = codeOff(posCode, sub, pl, deal.used); label = posCode ? `Promo ${posCode.code}` : 'Promo code'; }
    else if (d === 'custom') {
      const v = parseFloat($('#posCustVal').value) || 0, pctK = $('#posCustKind').value === 'pct';
      disc = pctK ? (Number.isInteger(v) && v >= 1 && v <= 100 ? Math.round((sub * v) / 100) : 0) : Math.min(Math.round(v * 100), sub);
      label = `Discount ${pctK ? v + '%' : money(Math.round(v * 100))}`;
    }
    const need = posCode?.kind === 'bogo' && !disc ? bogoReward(posCode.bogo, pl, deal.used).need : '';
    return { gross, deal, loy, pl, sub, disc, total: sub - disc, label, need };
  };
  function renderPosMenu() {
    const cats = ['all', ...Object.keys(CAT)];
    $('#posCats').innerHTML = cats.map(c => `<button type="button" data-c="${c}" aria-pressed="${posCat === c}">${c === 'all' ? 'All' : CAT[c]}</button>`).join('');
    const q = $('#posSearch').value.trim().toLowerCase();
    $('#posGrid').innerHTML = catalog.products.filter(p => (posCat === 'all' || p.cat === posCat) && (!q || p.name.toLowerCase().includes(q))).map(p => {
      const off = p.soldOut || p.price == null, pr = posPromo(p), dl = (catalog.deals || []).find(x => x.productIds.includes(p.id) && dealOn(x));
      return `<button class="pos-item ${p.soldOut ? 'sold' : ''} ${pr ? 'promo' : ''}" type="button" data-pos="${p.id}" ${off ? 'disabled' : ''}>
        <small>${p.soldOut ? 'Sold out' : p.price == null ? 'No price yet' : pr ? `${esc(pr.promo.name)} −${pr.promo.pct}%` : CAT[p.cat]}${p.stock != null && !p.soldOut ? ` · ${p.stock} left` : ''}</small>
        ${dl ? '<i class="b1t1-tag">B1T1</i>' : ''}<b>${esc(p.name)}</b>${catalog.sizes?.[p.cat]?.oz ? `<em class="pos-oz">${catalog.sizes[p.cat].oz} oz</em>` : ''}<span>${p.price == null ? '—' : pr ? `<s>${money(p.price)}</s> ${money(p.price - pr.off)}` : money(p.price)}</span></button>`;
    }).join('');
  }
  $('#posCats').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (!b) return; posCat = b.dataset.c; renderPosMenu(); });
  $('#posSearch').addEventListener('input', renderPosMenu);
  $('#posGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-pos]'); if (!b) return;
    const p = prodById()[b.dataset.pos];
    pdItem = p; pdQty = 1; $('#pdForm').reset();
    const pr = posPromo(p);
    $('#pdTitle').textContent = p.name; $('#pdCat').textContent = `${CAT[p.cat]} · ${pr ? `${pr.promo.name}: ${money(p.price - pr.off)} (was ${money(p.price)})` : money(p.price)}`;
    const drink = kindOf(p.cat) === 'drink';
    $('#pd-sweet').hidden = !drink; $('#pd-ice').hidden = !drink || p.hot;
    const groups = groupsFor(p.cat).map(g => [g, catalog.addons.filter(a => a.grp === g && a.active)]).filter(([, l]) => l.length);
    $('#pdAddons').innerHTML = groups.map(([g, l]) => `<div class="grp grp-addons"><h4>${g === 'packaging' ? 'Packaging' : 'Add-ons'}</h4><div class="seg">${l.map(a => `<input type="checkbox" name="addon" id="pa-${a.id}" value="${a.id}"><label for="pa-${a.id}">${esc(a.name)} <small>+${money(a.price)}</small></label>`).join('')}</div></div>`).join('');
    const chips = drink ? ['Extra hot', 'No straw', 'Separate cup', 'Less sweet foam'] : ['Sauce on the side', 'No onions', 'Extra spicy', 'Cut in half'];
    $('#pdNote').value = ''; $('#pdNoteChips').innerHTML = chips.map(c => `<button type="button" data-pdn="${esc(c)}">${esc(c)}</button>`).join('');
    pdRefresh(); $('#posDlg').showModal();
  });
  $('#pdNoteChips').addEventListener('click', e => { const b = e.target.closest('[data-pdn]'); if (!b) return; const n = $('#pdNote'), v = n.value.trim();
    if (!v.toLowerCase().includes(b.dataset.pdn.toLowerCase())) n.value = (v ? v + ', ' : '') + b.dataset.pdn; n.focus(); });
  const pdRead = () => { const f = $('#pdForm'); const drink = kindOf(pdItem.cat) === 'drink'; return { opts: drink ? { sweet: +f.sweet.value, ice: pdItem.hot ? null : f.ice.value } : null, addons: $$('input[name=addon]:checked', f).map(x => x.value) }; };
  const pdRefresh = () => { const v = pdRead(); $('#pdQty').textContent = pdQty; $('#pdAdd').textContent = 'Add ' + money(posUnit({ id: pdItem.id, addons: v.addons }) * pdQty); };
  $('#pdForm').addEventListener('change', pdRefresh);
  $('#pdMinus').onclick = () => { pdQty = Math.max(1, pdQty - 1); pdRefresh(); };
  $('#pdPlus').onclick = () => { pdQty = Math.min(50, pdQty + 1); pdRefresh(); };
  $('#pdAdd').onclick = () => {
    const v = pdRead(), note = $('#pdNote').value.trim().slice(0, 80);
    const key = pdItem.id + '|' + JSON.stringify(v.opts) + '|' + [...v.addons].sort().join(',') + '|' + note.toLowerCase(); // a different note = its own line
    const ex = ticketLines.find(l => l.key === key);
    if (ex) ex.qty = Math.min(50, ex.qty + pdQty); else ticketLines.push({ key, id: pdItem.id, qty: pdQty, opts: v.opts, addons: v.addons, ...(note ? { note } : {}) });
    $('#posDlg').close(); renderTicket();
  };
  const posPay = payPanel($('#posPay'), () => posTotals().total, () => updateCharge());
  // ---- POS: stamp card and "suggest" hints
  function renderPosExtras(t) {
    const cfgL = catalog.loyalty || {};
    $('#posStampsF').hidden = !cfgL.enabled;
    const c = posStamp.card;
    $('#posStampInfo').hidden = !c;
    if (c) $('#posStampInfo').innerHTML = `<div class="stamps">${stampDots(Math.min(c.stamps, cfgL.needed), cfgL.needed)}</div>
      <span><b>${esc(c.name || 'Customer')}</b> · ${c.stamps} of ${cfgL.needed} stamps${c.pending ? ` (+${c.pending} waiting)` : ''}${t.loy.earn ? ` · <b>+${t.loy.earn}</b> with this sale` : c.todayLeft === 0 ? " · today's stamp already given" : ''}</span>
      ${c.ready ? `<label class="switchrow sm"><input type="checkbox" class="toggle" id="posStampUse" ${posStamp.redeem ? 'checked' : ''}> 🎉 Use free item${t.loy.off ? ` (−${money(t.loy.off)})` : ''}</label>` : ''}`;
    const sug = suggestFor(ticketLines, catalog.upsell, 3), P = prodById();
    $('#posSuggest').hidden = !sug.length;
    $('#posSuggest').innerHTML = sug.length ? `<span>💡 Suggest:</span>${sug.map(x => `<button type="button" data-sug="${esc(x.id)}" title="${esc(x.why || '')}">+ ${esc(P[x.id].name)} <small>${money(P[x.id].price)}</small></button>`).join('')}` : '';
  }
  const lookupStamp = async () => {
    const v = $('#posStampPhone').value.trim(); if (!v) { posStamp = { card: null, redeem: false }; return renderTicket(); }
    try { posStamp = { card: await api('/api/staff/loyalty?phone=' + encodeURIComponent(v)), redeem: false }; $('#posStampPhone').value = posStamp.card.phone; }
    catch (err) { posStamp = { card: null, redeem: false }; fail(err); }
    renderTicket();
  };
  $('#posStampCheck').onclick = lookupStamp;
  $('#posStampPhone').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lookupStamp(); } });
  $('#posStampPhone').addEventListener('input', () => { if (posStamp.card) { posStamp = { card: null, redeem: false }; renderTicket(); } });
  $('#posStampInfo').addEventListener('change', e => { if (e.target.id === 'posStampUse') { posStamp.redeem = e.target.checked; renderTicket(); } });
  $('#posSuggest').addEventListener('click', e => {
    const b = e.target.closest('[data-sug]'); if (!b) return;
    const p = prodById()[b.dataset.sug]; if (!p) return;
    const drink = kindOf(p.cat) === 'drink', opts = drink ? { sweet: 75, ice: p.hot ? null : 'Regular ice' } : null;
    const key = p.id + '|' + JSON.stringify(opts) + '||up';
    const ex = ticketLines.find(l => l.key === key);
    if (ex) ex.qty++; else ticketLines.push({ key, id: p.id, qty: 1, opts, addons: [], upsell: true });
    toast(`${p.name} added${drink ? ' (75% sweet, regular ice: tap it to change)' : ''}`); renderTicket();
  });
  // where this POS is (each device remembers it); cups come out of this location's stock
  const posLocation = () => $('#posLoc').value || 'store';
  function renderPosLoc() {
    const all = settings?.locations || [], role = me?.user?.role, mine = me?.user?.locs || [];
    const ok = all.filter(l => !l.restricted || role === 'admin' || mine.includes(l.key)); // New Road: admins + people they allow
    const saved = ls.get('dd-pos-loc', 'store');
    $('#posLoc').innerHTML = ok.map(l => `<option value="${esc(l.key)}">${esc(l.name)}</option>`).join('');
    $('#posLoc').value = ok.some(l => l.key === saved) ? saved : (ok[0]?.key || 'store');
  }
  $('#posLoc').onchange = () => { ls.set('dd-pos-loc', $('#posLoc').value); toast(`This POS is at ${$('#posLoc').selectedOptions[0].textContent}`); };
  $('#posType').addEventListener('change', () => renderTicket()); // dine-in ↔ takeout changes the automatic cup
  $('#posLines').addEventListener('change', e => { const s2 = e.target.closest('[data-tcup]'); if (!s2) return; ticketLines[+s2.dataset.tcup].cup = s2.value || undefined; ls.set('dd-pos-ticket', ticketLines); });
  function renderTicket() {
    if (!me) return;
    ls.set('dd-pos-ticket', ticketLines);
    const P = prodById(), A = addonById();
    const tl = ticketLines.map(l => ({ id: l.id, qty: l.qty, unitCents: posUnit(l), addons: (l.addons || []).map(id => ({ cents: A[id]?.price || 0 })) }));
    const ld = applyDeals(tl, (catalog.deals || []).filter(x => dealOn(x))); // to show each line's deal saving
    $('#posLines').innerHTML = ticketLines.length ? ticketLines.map((l, i) => { const full = posUnit(l) * l.qty, save = ld.lineOff.get(i) || 0, dl = ld.lineDeal.get(i); return `
      <div class="line"><b>${esc(P[l.id]?.name || l.id)}</b><span class="lp">${save ? `<s>${money(full)}</s> ${money(full - save)}` : money(full)}</span>
        <small>${esc(l.opts ? [l.opts.sweet + '% sweet', l.opts.ice].filter(Boolean).join(' · ') : '') || '—'}${dl ? `<br><b class="deal-t">🎉 ${esc(dl.title)}${save ? ` −${money(save)}` : ''}</b>` : ''}</small>
        <div class="stepper"><button type="button" data-tq="${i}" data-d="-1" aria-label="Fewer">−</button><span>${l.qty}</span><button type="button" data-tq="${i}" data-d="1" aria-label="More">+</button></div>
        ${(l.addons || []).length ? `<span class="addons">+ ${l.addons.map(id => `${esc(A[id]?.name || id)} ${money(A[id]?.price || 0)}`).join(', ')}</span>` : ''}${l.note ? `<span class="item-note">📝 ${esc(l.note)}</span>` : ''}${(() => { const a = autoCupOf(P[l.id]?.cat, $('#posType').value); return a ? `<label class="cup-pick">Cup <select data-tcup="${i}"><option value="">Auto (${CUPN[a]})</option>${Object.entries(CUPN).map(([k, v]) => `<option value="${k}" ${l.cup === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` : ''; })()}</div>`; }).join('')
      : '<div class="empty">Tap items on the left to start a sale.</div>';
    const t = posTotals(), d = $('#posDisc').value;
    $('#posDiscIdF').hidden = !(d === 'senior' || d === 'pwd');
    $('#posCodeF').hidden = d !== 'code'; $('#posCustomF').hidden = d !== 'custom';
    renderPosCodes();
    $('#posSum').innerHTML = `<dt>Subtotal</dt><dd>${money(t.gross)}</dd>${t.deal.applied.map(a => `<dt>🎉 ${esc(a.title)}${a.pairs > 1 ? ` ×${a.pairs}` : ''}</dt><dd>−${money(a.offCents)}</dd>`).join('')}${t.deal.waiting.length ? `<dt class="deal-hint" style="grid-column:1/-1">Add 1 more for ${esc(t.deal.waiting[0].title)}</dt>` : ''}${t.loy.off ? `<dt>${esc(t.loy.label)}</dt><dd>−${money(t.loy.off)}</dd>` : ''}${t.disc ? `<dt>${esc(t.label)}</dt><dd>−${money(t.disc)}</dd>` : ''}<dt style="align-self:end">Total</dt><dd class="big">${money(t.total)}</dd>`;
    renderPosExtras(t);
    posPay.redraw();
  }
  function updateCharge() {
    if (!me) return;
    const t = posTotals(), v = posPay.value(), d = $('#posDisc').value;
    const needId = (d === 'senior' || d === 'pwd') && !$('#posDiscId').value.trim();
    const discWhy = d === 'code' ? (!posCode ? 'Type the promo code and tap Check.' : t.need ? bogoNeedText(posCode, t.need) : t.sub < posCode.minCents ? `${posCode.code} needs a minimum order of ${money(posCode.minCents)}.` : '')
      : d === 'custom' ? (!t.disc ? 'Enter the discount amount.' : $('#posCustWhy').value.trim().length < 3 ? 'Write the reason for the discount.' : '') : '';
    const btn = $('#posCharge');
    const free = ticketLines.length && t.total === 0; // 100% off: nothing to pay
    const later = $('#posLater').checked && !free; // pay later: no payment now, collected on the board
    const sdOn = $('#posSd').checked && !free, sdWho = $('#posSdWho').value, sdName = sdOn && sdWho ? $('#posSdWho').selectedOptions[0].textContent : '';
    $('#posSdBox').hidden = !sdOn;
    $('#posPay').hidden = later || sdOn;
    if (later) { $('#posBoard').checked = true; $('#posBoard').disabled = true; } else $('#posBoard').disabled = false;
    btn.disabled = !ticketLines.length || posBusy || !me.shift || needId || !!discWhy || (sdOn && !sdWho) || (!!v.error && !free && !later && !sdOn);
    btn.textContent = posBusy ? 'Saving…' : free ? 'Save · ₱0 (nothing to pay)' : sdOn && ticketLines.length ? `Save · ${money(t.total)} SD${sdName ? ' · ' + sdName : ''}` : later && ticketLines.length ? `Save · ${money(t.total)} to pay later` : ticketLines.length ? `Charge ${money(t.total)} · ${PAY[v.method]}` : 'Charge';
    $('#posNote').textContent = !me.shift ? 'Open your shift to take payments.' : needId ? 'Enter the ID number for this discount.' : ticketLines.length && discWhy ? discWhy : sdOn && !sdWho && ticketLines.length ? 'Choose the employee to charge.' : sdOn && ticketLines.length ? `${money(t.total)} goes to ${sdName}'s deductions on this payroll.` : later && ticketLines.length ? 'Goes on the board as unpaid. Collect it with "Picked up · collect" when they pay.' : ticketLines.length && v.error && !free ? v.error : '';
  }
  $('#posLines').addEventListener('click', e => { const b = e.target.closest('[data-tq]'); if (!b) return; const l = ticketLines[+b.dataset.tq]; l.qty += +b.dataset.d; if (l.qty <= 0) ticketLines.splice(+b.dataset.tq, 1); renderTicket(); });
  $('#posDisc').addEventListener('change', renderTicket);
  ['#posCustKind', '#posCustVal'].forEach(id => $(id).addEventListener('input', renderTicket));
  $('#posCustWhy').addEventListener('input', updateCharge);
  $('#posLater').addEventListener('change', () => { if ($('#posLater').checked) $('#posSd').checked = false; updateCharge(); });
  let sdPeople = null;
  $('#posSd').addEventListener('change', async () => {
    if ($('#posSd').checked) $('#posLater').checked = false;
    updateCharge();
    if ($('#posSd').checked && !sdPeople) {
      try { sdPeople = (await api('/api/staff/pos')).people; } catch (err) { fail(err); sdPeople = null; return; }
      const cur = $('#posSdWho').value;
      $('#posSdWho').innerHTML = '<option value="">Choose the employee…</option>' + sdPeople.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
      $('#posSdWho').value = cur; updateCharge();
    }
  });
  $('#posSdWho').addEventListener('change', updateCharge);
  $('#posCode').addEventListener('input', () => { if (posCode) { posCode = null; renderTicket(); } });
  const checkPosCode = async () => {
    const c = $('#posCode').value.trim(); if (!c) return $('#posCode').focus();
    try { posCode = await api('/api/staff/codes?check=' + encodeURIComponent(c)); $('#posCode').value = posCode.code; toast(`${posCode.code}: ${posCode.label}`); }
    catch (err) { posCode = null; fail(err); }
    renderTicket();
  };
  $('#posCodeCheck').onclick = checkPosCode;
  // Saved promo codes, shown as buttons under the code box (new codes appear automatically).
  async function loadPosCodes(force) {
    if (!me || (!force && posCodes && Date.now() - posCodesAt < 20000)) return renderPosCodes();
    try { posCodes = (await api('/api/staff/codes?available=1')).codes; posCodesAt = Date.now(); } catch (e) { if (e.status !== 403) fail(e); posCodes = posCodes || []; }
    renderPosCodes();
  }
  function renderPosCodes() {
    const box = $('#posCodeList'), show = $('#posDisc').value === 'code';
    box.hidden = !show; if (!show) return;
    const list = posCodes || [];
    box.innerHTML = !posCodes ? '<p class="hint">Loading promo codes…</p>'
      : list.length ? `<p class="hint">Saved promo codes, tap one to use it:</p><div class="code-chips">${list.map(c => `
          <button type="button" class="code-chip ${posCode?.code === c.code ? 'on' : ''}" data-pick-code="${esc(c.code)}" ${c.usable ? '' : 'disabled'}>
            <b>${esc(c.code)}</b><span>${esc(c.label)}${c.minCents ? ` · min ${money(c.minCents)}` : ''}</span>
            <small>${c.usable ? [c.note, c.hours ? c.hours : '', c.endsOn ? `until ${c.endsOn}` : '', c.usesLeft != null ? `${c.usesLeft} left` : ''].filter(Boolean).map(esc).join(' · ') || 'Ready to use' : esc(c.why)}</small>
          </button>`).join('')}</div>`
      : '<p class="hint">No promo codes saved yet. Admins and managers can add them in Settings → Promo codes.</p>';
  }
  $('#posCodeList').addEventListener('click', e => {
    const b = e.target.closest('[data-pick-code]'); if (!b || b.disabled) return;
    $('#posCode').value = b.dataset.pickCode; checkPosCode();
  });
  $('#posDisc').addEventListener('change', () => { if ($('#posDisc').value === 'code') loadPosCodes(true); else renderPosCodes(); });
  setInterval(() => { if (!$('#view-pos').hidden && $('#posDisc').value === 'code') loadPosCodes(true); }, 60000);
  $('#posCode').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); checkPosCode(); } });
  $('#posDiscId').addEventListener('input', updateCharge);
  const resetTicket = () => { ticketLines = []; posCode = null; posStamp = { card: null, redeem: false }; $('#posStampInfo').hidden = true; $('#posForm').reset(); $('#posBoard').checked = true; $('#posBoard').disabled = false; $('#posPay').hidden = false; $('#posSdBox').hidden = true; posPay.reset(); renderTicket(); };
  $('#posClear').onclick = resetTicket;
  $('#posForm').addEventListener('submit', async e => {
    e.preventDefault(); if (posBusy || !ticketLines.length) return;
    const free = posTotals().total === 0, later = $('#posLater').checked && !free, sdWho = !free && $('#posSd').checked ? $('#posSdWho').value : '';
    if (!free && $('#posSd').checked && !sdWho) return;
    const v = free || later || sdWho ? { payments: [], tenderedCents: null } : posPay.value(); if (v.error) return;
    posBusy = true; updateCharge();
    try {
      const o = await api('/api/staff/pos', { method: 'POST', body: {
        items: ticketLines.map(l => ({ id: l.id, qty: l.qty, opts: l.opts, addons: l.addons, ...(l.upsell ? { upsell: true } : {}), ...(l.note ? { note: l.note } : {}), ...(l.cup ? { cup: l.cup } : {}) })),
        location: posLocation(),
        note: $('#posOrderNote').value,
        loyaltyPhone: posStamp.card ? posStamp.card.phone : undefined, loyaltyRedeem: !!(posStamp.redeem && posStamp.card?.ready),
        name: $('#posName').value, orderType: $('#posType').value, payments: v.payments, tenderedCents: v.tenderedCents,
        discount: $('#posDisc').value || undefined, discountId: $('#posDiscId').value, sendToBoard: later || $('#posBoard').checked, ...(later ? { payLater: true } : {}), ...(sdWho ? { sdUserId: sdWho } : {}),
        promoCode: posCode?.code, customKind: $('#posCustKind').value, customValue: $('#posCustVal').value, discountReason: $('#posCustWhy').value,
      } });
      cache.set(o.id, o); posBusy = false; resetTicket(); refreshBoard(); loadCatalog();
      if (o.paymentStatus !== 'paid') { toast(`#${o.code} saved · ${money(o.totalCents)} to collect later`); if (P && P.settings.autoPos === 'both') autoPrint(o, 'ticket'); }
      else { showReceipt(o); if (P && P.settings.autoPos !== 'off') autoPrint(o, P.settings.autoPos === 'both' ? 'both' : 'receipt'); }
    } catch (err) { posBusy = false; updateCharge(); fail(err); $('#posNote').textContent = err.message; if (err.status === 409) { refreshMe(); loadCatalog(); } }
  });
  function showReceipt(o) {
    rcptOrder = o;
    $('#receipt').innerHTML = `
      <h3 id="rcptTitle">Demetria's Diner</h3>
      <p class="c">Come for the drinks, stay for the comfort<br>${fmtDT(o.paidAt || o.createdAt)} · #${esc(o.code)}<br>${esc(o.source === 'pos' ? o.pickupLabel : o.orderType)}${o.name && o.name !== 'Walk-in' ? ' · ' + esc(o.name) : ''}${o.staffName ? '<br>Cashier: ' + esc(o.staffName) : ''}</p><hr>
      ${o.items.map(i => `<div class="r"><span>${i.qty} × ${esc(i.name)}${cupTag(i)}${i.opts ? `<small>${esc(i.opts)}</small>` : ''}${promoTag(i)}${(i.addons || []).map(a => `<small>+ ${esc(a.name)} ${money(a.cents)}</small>`).join('')}${i.note ? `<small>📝 ${esc(i.note)}</small>` : ''}</span><span>${money(i.unitCents * i.qty)}</span></div>`).join('')}<hr>
      <div class="r"><span>Subtotal</span><span>${money(o.subtotalCents)}</span></div>
      ${o.discountCents ? `<div class="r"><span>${esc(o.discountType)}</span><span>−${money(o.discountCents)}</span></div>` : ''}
      ${o.deliveryFeeCents ? `<div class="r"><span>Delivery fee</span><span>${money(o.deliveryFeeCents)}</span></div>` : ''}
      <div class="r tot"><span>TOTAL</span><span>${money(o.totalCents)}</span></div>
      ${(o.payments || []).map(p => `<div class="r"><span>${PAY[p.method] || p.method}${p.ref ? ' · ref ' + esc(p.ref) : ''}</span><span>${money(p.cents)}</span></div>`).join('')}
      ${o.tenderedCents != null ? `<div class="r"><span>Cash received</span><span>${money(o.tenderedCents)}</span></div><div class="r"><span>Change</span><span>${money(o.changeCents)}</span></div>` : ''}<hr>
      ${o.loyaltyPhone ? `<p class="c">🎟️ Stamp card ${esc(o.loyaltyPhone.slice(0, 4))}•••${esc(o.loyaltyPhone.slice(-4))}${o.loyaltyEarn ? ` · +${o.loyaltyEarn} stamp${o.loyaltyEarn === 1 ? '' : 's'}` : ''}</p>` : ''}
      <p class="c">Thank you! See you again.<br>This is not an official receipt.</p>`;
    $('#rcptStamp').innerHTML = stampBox(o);
    if (!$('#rcptDlg').open) $('#rcptDlg').showModal();
  }
  const printDialog = (dlg) => { document.body.classList.add('printing'); dlg.classList.add('print-me'); window.print(); setTimeout(() => { document.body.classList.remove('printing'); dlg.classList.remove('print-me'); }, 500); };
  $('#rcptPrint').onclick = () => printDialog($('#rcptDlg'));
  // ---------------------------------------------------------------- Bluetooth receipt printer (public/js/printer.js)
  const P = window.DDPrinter;
  let rcptOrder = null;
  /** Print a receipt / kitchen ticket. Quiet = auto-print (a short toast instead of opening the printer window). */
  async function btPrint(o, what, quiet = false) {
    if (!P) return toast('Printer support did not load. Refresh the page.');
    try {
      const copies = what === 'receipt' ? +P.settings.copies || 1 : 1;
      await P.print(what === 'receipt' ? await P.receipt(o) : await P.ticket(o), copies);
      if (!quiet) toast(what === 'receipt' ? `🖨️ Receipt #${o.code} printed` : `🧾 Ticket #${o.code} printed`);
      return true;
    } catch (err) {
      if (quiet) toast(`🖨️ #${o.code} didn't print: ${err.message}`);
      else if (err.code === 'NOT_CONNECTED') { openPrinter(); $('#prNote').textContent = 'Connect the printer, then try again.'; }
      else toast(`🖨️ ${err.message}`);
      return false;
    }
  }
  const printed = (() => { let s; try { s = new Set(JSON.parse(localStorage.getItem('dd-printed') || '[]')); } catch { s = new Set(); }
    return { has: (id) => s.has(id), add: (id) => { s.add(id); try { localStorage.setItem('dd-printed', JSON.stringify([...s].slice(-300))); } catch {} } }; })();
  async function autoPrint(o, mode) {
    if (!P || !mode || mode === 'off' || printed.has(o.id + ':' + mode)) return;
    printed.add(o.id + ':' + mode);
    if (mode === 'ticket' || mode === 'both') await btPrint(o, 'ticket', true);
    if (mode === 'receipt' || mode === 'both') await btPrint(o, 'receipt', true);
  }
  function renderPrinter() {
    if (!P) return;
    const st = P.settings, on = P.connected;
    $('#prDot').className = on ? 'on' : P.remembered ? 'off' : '';
    $('#prBtn').title = on ? `Printer: ${st.name} (connected)` : P.remembered ? `Printer: ${st.name} (not connected)` : 'Set up a receipt printer';
    $('#prStatus').innerHTML = !P.supported ? '<b class="warn-t">This browser can\'t use Bluetooth printers.</b> Use <b>Chrome</b> or <b>Edge</b> on Android, Windows or Mac. (iPhone / iPad can still use "Other printer…" on the receipt.)'
      : on ? `<span class="pr-ok">●</span> Connected to <b>${esc(st.name)}</b>` : P.remembered ? `<span class="pr-off">●</span> <b>${esc(st.name)}</b>, not connected right now. It reconnects when you print, or tap Connect.` : 'No printer yet.';
    $('#prConnect').textContent = P.remembered ? (on ? 'Change printer' : 'Connect') : 'Connect printer';
    $('#prConnect').disabled = !P.supported; $('#prTest').hidden = !P.remembered; $('#prForget').hidden = !P.remembered;
    $$('[data-prw]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.prw === +st.width)));
    $('#prLogo').checked = st.logo; $('#prAutoNew').value = st.autoNew; $('#prAutoPos').value = st.autoPos; $('#prCopies').value = String(st.copies); $('#prSafe').checked = st.safe;
    if (document.activeElement !== $('#prFooter')) $('#prFooter').value = st.footer;
  }
  function openPrinter() { renderPrinter(); $('#prNote').textContent = ''; $('#prNote').classList.remove('err'); if (!$('#prDlg').open) $('#prDlg').showModal(); }
  if (P) {
    P.on(renderPrinter); renderPrinter();
    $('#prBtn').onclick = openPrinter;
    $('#prClose').onclick = () => $('#prDlg').close();
    $('#prConnect').onclick = async () => {
      const n = $('#prNote'); n.classList.remove('err'); n.textContent = 'Choose your printer in the list…';
      try { if (P.connected || !(await P.reconnect())) await P.connect(); n.textContent = `✓ Connected to ${P.name}. Tap Test print.`; }
      catch (err) { n.textContent = err.name === 'NotFoundError' ? 'No printer chosen.' : err.message; if (err.name !== 'NotFoundError') n.classList.add('err'); }
    };
    $('#prTest').onclick = async () => { const n = $('#prNote'); n.classList.remove('err'); n.textContent = 'Printing…';
      try { await P.print(await P.test()); n.textContent = '✓ Sent. Check the paper.'; } catch (err) { n.textContent = err.message; n.classList.add('err'); } };
    $('#prForget').onclick = () => { if (confirm(`Forget ${P.name}? You'll need to connect it again.`)) P.forget(); };
    $$('[data-prw]').forEach(b => b.onclick = () => P.set({ width: +b.dataset.prw }));
    $('#prLogo').onchange = () => P.set({ logo: $('#prLogo').checked });
    $('#prAutoNew').onchange = () => P.set({ autoNew: $('#prAutoNew').value });
    $('#prAutoPos').onchange = () => P.set({ autoPos: $('#prAutoPos').value });
    $('#prCopies').onchange = () => P.set({ copies: +$('#prCopies').value });
    $('#prSafe').onchange = () => P.set({ safe: $('#prSafe').checked });
    $('#prFooter').onchange = () => P.set({ footer: $('#prFooter').value.trim() });
    P.reconnect().catch(() => {}); // a printer chosen before reconnects by itself when the browser allows it
  } else $('#prBtn').hidden = true;
  $('#rcptBt').onclick = () => rcptOrder && btPrint(rcptOrder, 'receipt');
  $('#rcptTicket').onclick = () => rcptOrder && btPrint(rcptOrder, 'ticket');
  $('#rcptNew').onclick = () => $('#rcptDlg').close();

  // ===================================================================== ORDERS (history)
  let page = 1, pages = 1, histT;
  const hq = () => new URLSearchParams({ q: $('#hq').value, source: $('#hsource').value, type: $('#htype').value, status: $('#hstatus').value, payment: $('#hpay').value, from: $('#hfrom').value, to: $('#hto').value, page });
  async function loadHistory() {
    try {
      const d = await api('/api/staff/history?' + hq());
      remember(d.orders); pages = d.pages;
      $('#histCount').textContent = `${d.total} order${d.total === 1 ? '' : 's'}`;
      $('#histBody').innerHTML = d.orders.length ? d.orders.map(o => `
        <tr data-open="${esc(o.id)}" tabindex="0">
          <td class="when">${fmtDT(o.createdAt)}</td><td class="code">#${esc(o.code)}${o.orderType === 'delivery' ? ' 🛵' : ''}</td><td>${esc(o.name)}</td>
          <td class="items">${itemsText(o)}</td><td class="num">${money(o.totalCents)}</td><td>${payBadge(o)}</td>
          <td><span class="pill ${o.status}">${STATUS[o.status]}</span></td><td>${esc(o.staffName || '')}</td>
        </tr>`).join('') : '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:28px">No orders match these filters.</td></tr>';
      $('#pgInfo').textContent = `Page ${d.page} of ${d.pages}`;
      $('#prevPg').disabled = page <= 1; $('#nextPg').disabled = page >= pages;
    } catch (e) { fail(e); }
  }
  $('#histForm').addEventListener('input', () => { clearTimeout(histT); histT = setTimeout(() => { page = 1; loadHistory(); }, 300); });
  $('#histForm').addEventListener('submit', e => e.preventDefault());
  $('#hclear').onclick = () => { $('#histForm').reset(); page = 1; loadHistory(); };
  $('#prevPg').onclick = () => { if (page > 1) { page--; loadHistory(); } };
  $('#nextPg').onclick = () => { if (page < pages) { page++; loadHistory(); } };
  $('#histBody').addEventListener('keydown', e => { const r = e.target.closest('[data-open]'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDetail(r.dataset.open); } });

  // ===================================================================== SHIFT
  let shiftData = null;
  async function loadShift() {
    try { shiftData = await api('/api/staff/shift'); renderShift(); } catch (e) { fail(e); }
  }
  function renderShift() {
    const cur = shiftData.current;
    $('#shiftOpenBox').hidden = !!cur; $('#shiftLive').hidden = !cur;
    $('#recentTitle').textContent = can('sales') ? 'Recent shifts (everyone)' : 'My recent shifts';
    $('#shiftRows').innerHTML = shiftData.recent.map(s => `<tr><td>${esc(s.staffName)}</td><td class="when">${fmtDT(s.openedAt)}</td><td class="when">${s.closedAt ? fmtDT(s.closedAt) : '<span class="pill making">open</span>'}</td>
      <td class="num">${money(s.openingCents)}</td><td class="num">${s.expectedCents == null ? '—' : money(s.expectedCents)}</td><td class="num">${s.countedCents == null ? '—' : money(s.countedCents)}</td>
      <td class="num ${s.overShortCents < 0 ? 'bad' : s.overShortCents > 0 ? 'ok' : ''}">${s.overShortCents == null ? '—' : (s.overShortCents > 0 ? '+' : '') + money(s.overShortCents)}</td>
      <td><button class="linkbtn" type="button" data-shift="${esc(s.id)}">Report</button>${!s.closedAt && !s.mine && can('sales') ? ` <button class="linkbtn" type="button" data-force="${esc(s.id)}">Close</button>` : ''}${s.canReopen ? ` <button class="linkbtn" type="button" data-reopen="${esc(s.id)}" data-who="${esc(s.staffName)}">↩ Reopen</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="hint">No shifts yet.</td></tr>';
    if (!cur) return;
    const s = cur.sales;
    $('#shiftTiles').innerHTML = [[money(s.grossCents), 'Gross'], [money(s.discountCents), 'Discounts'], [money(s.netCents), 'Net sales'], [s.orders, 'Orders'], [money(cur.cashInCents), 'Cash in (pay in)'], [money(cur.cashOutCents), 'Cash out (pay out)'], [money(cur.expectedCashCents), 'Expected cash in drawer']]
      .map(([v, k]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');
    $('#shiftMethods').innerHTML = [['Opening cash', cur.openingCents], ['Cash sales', s.byMethod.cash], ['GCash', s.byMethod.gcash], ['Maya', s.byMethod.paymaya], ...(s.byMethod.card ? [['Card', s.byMethod.card]] : []), ['GCash/Maya QR (online)', s.byMethod.qrph], ['Delivery fees', s.deliveryCents], ['Voided / refunded', s.voids.cents]]
      .map(([k, v]) => `<dt>${k}</dt><dd>${money(v)}</dd>`).join('') + `<dt>Opened</dt><dd>${fmtDT(cur.openedAt)}</dd>`;
    $('#cCat').innerHTML = (shiftData.cashCategories[$('input[name=ckind]:checked').value] || []).map(c => `<option>${esc(c)}</option>`).join('');
    $('#moves').innerHTML = cur.moves.length ? cur.moves.slice().reverse().map(m => moveRow(m, cur)).join('') : '<p class="hint">No cash in or out yet.</p>';
    $('#expCash').textContent = money(cur.expectedCashCents);
    showOverShort();
  }
  // cash in/out: fix or delete while the shift is open (super admin only)
  const canFixMove = (m, sh) => !sh.closedAt && me.user.role === 'admin'; // super admin only
  const moveRow = (m, sh) => `<div class="move ${m.kind}"><b>${m.kind === 'in' ? '+' : '−'}${money(m.cents)}</b><span>${esc(m.category)}${m.note ? ' · ' + esc(m.note) : ''}</span>${canFixMove(m, sh) ? `<button class="linkbtn mv-edit" type="button" data-mv="${esc(m.id)}">✎ Fix</button>` : ''}<small>${fmtTime(m.at)} · ${esc(m.staffName || '')}</small></div>`;
  let mvCur = null, mvAfter = null;
  const mvCats = (kind, keep) => { const list = [...(shiftData?.cashCategories?.[kind] || [])]; if (keep && !list.includes(keep)) list.unshift(keep); $('#mvCat').innerHTML = list.map(c => `<option${c === keep ? ' selected' : ''}>${esc(c)}</option>`).join(''); };
  function openMove(id, sh, after) {
    const m = sh.moves.find(x => x.id === id); if (!m) return;
    mvCur = m; mvAfter = after;
    $(`#mvk-${m.kind}`).checked = true; mvCats(m.kind, m.category);
    $('#mvAmt').value = (m.cents / 100).toFixed(2); $('#mvNote').value = m.note || '';
    $('#mvWho').textContent = `${m.kind === 'in' ? 'Cash in' : 'Cash out'} by ${m.staffName || 'staff'} at ${fmtTime(m.at)}`;
    $('#mvDlg').showModal(); $('#mvAmt').focus();
  }
  $$('input[name=mvkind]').forEach(i => i.addEventListener('change', () => mvCats(i.value)));
  $('#mvX').onclick = () => $('#mvDlg').close();
  async function mvSend(bodyObj, msg) {
    try { const s = await api('/api/staff/cash', { method: 'POST', body: { id: mvCur.id, ...bodyObj } }); $('#mvDlg').close(); toast(msg); loadShift(); mvAfter?.(s); }
    catch (err) { fail(err); }
  }
  $('#mvForm').addEventListener('submit', e => {
    e.preventDefault(); const c = toCents($('#mvAmt').value); if (!c || c <= 0) return toast('Enter an amount.');
    const kind = $('input[name=mvkind]:checked').value;
    mvSend({ action: 'edit', kind, cents: c, category: $('#mvCat').value, note: $('#mvNote').value }, `Saved: ${kind === 'in' ? 'cash in' : 'cash out'} ${money(c)}`);
  });
  $('#mvDel').onclick = () => {
    const m = mvCur; if (!m) return;
    const reason = prompt(`Delete ${m.kind === 'in' ? 'cash in' : 'cash out'} of ${money(m.cents)} (${m.category})?\n\nWhy? (e.g. typed twice, wrong amount)`);
    if (reason == null) return;
    if (reason.trim().length < 3) return toast('Write a short reason to delete it.');
    mvSend({ action: 'delete', reason: reason.trim() }, `Deleted ${m.kind === 'in' ? 'cash in' : 'cash out'} of ${money(m.cents)}`);
  };
  $('#moves').addEventListener('click', e => { const b = e.target.closest('[data-mv]'); if (b && shiftData?.current) openMove(b.dataset.mv, shiftData.current); });
  const showOverShort = () => {
    const c = toCents($('#countCash').value), exp = shiftData?.current?.expectedCashCents;
    const el = $('#overShort');
    if (c == null || exp == null) { el.textContent = ''; return; }
    const d = c - exp; el.className = 'note left ' + (d < 0 ? 'bad' : d > 0 ? 'ok' : '');
    el.textContent = d === 0 ? 'Drawer matches exactly ✓' : d < 0 ? `Short by ${money(-d)}` : `Over by ${money(d)}`;
  };
  $('#countCash').addEventListener('input', showOverShort);
  $$('input[name=ckind]').forEach(i => i.addEventListener('change', () => { $('#cCat').innerHTML = (shiftData?.cashCategories?.[i.value] || []).map(c => `<option>${esc(c)}</option>`).join(''); }));
  $('#openForm').addEventListener('submit', async e => {
    e.preventDefault(); const c = toCents($('#openCash').value); if (c == null || c < 0) return toast('Enter the opening cash.');
    try { await api('/api/staff/shift', { method: 'POST', body: { action: 'open', openingCents: c } }); $('#openForm').reset(); toast('Shift opened. Have a good one!'); await refreshMe(); loadShift(); } catch (err) { fail(err); }
  });
  $('#cashForm').addEventListener('submit', async e => {
    e.preventDefault(); const c = toCents($('#cAmt').value); if (!c || c <= 0) return toast('Enter an amount.');
    const kind = $('input[name=ckind]:checked').value;
    try { await api('/api/staff/cash', { method: 'POST', body: { kind, cents: c, category: $('#cCat').value, note: $('#cNote').value } }); $('#cAmt').value = ''; $('#cNote').value = ''; toast(kind === 'in' ? `Cash in ${money(c)} recorded` : `Cash out ${money(c)} recorded`); loadShift(); } catch (err) { fail(err); }
  });
  let closeArmed = false;
  $('#closeForm').addEventListener('submit', async e => {
    e.preventDefault(); const c = toCents($('#countCash').value); if (c == null || c < 0) return toast('Count the cash and enter the amount.');
    if (!closeArmed) { closeArmed = true; $('#closeBtn').textContent = 'Tap again to close'; $('#closeBtn').classList.add('armed'); setTimeout(() => { closeArmed = false; $('#closeBtn').textContent = 'Close shift'; $('#closeBtn').classList.remove('armed'); }, 5000); return; }
    closeArmed = false; $('#closeBtn').textContent = 'Close shift'; $('#closeBtn').classList.remove('armed');
    try { const s = await api('/api/staff/shift', { method: 'POST', body: { action: 'close', countedCents: c, note: $('#closeNote').value } }); $('#closeForm').reset(); await refreshMe(); loadShift(); showShiftReport(s); } catch (err) { fail(err); }
  });
  // ---- daily cash summary (Shift tab, "sales" permission)
  const csR = rangeBox($('#csRange'), () => loadCashSum(), 'today');
  let csSeq = 0;
  async function loadCashSum() {
    if (!me || !can('sales')) return;
    const q = csR.qs(), n = ++csSeq;
    $('#csXlsx').href = `/api/staff/reports?kind=cash&${q}&format=xlsx`; $('#csPdf').href = `/api/staff/reports?kind=cash&${q}&format=pdf&inline=1`;
    $('#shXlsx').href = `/api/staff/reports?kind=shifts&${q}&format=xlsx`; $('#shPdf').href = `/api/staff/reports?kind=shifts&${q}&format=pdf&inline=1`;
    try {
      const C = await api(`/api/staff/reports?kind=cash&${q}`); if (n !== csSeq) return;
      const os = (d) => !d.closedShifts ? (d.openShifts ? '<small class="hint">open</small>' : '—') : `<b class="${d.overShortCents < 0 ? 'bad' : d.overShortCents > 0 ? 'warn-t' : 'ok'}">${d.overShortCents > 0 ? '+' : ''}${money(d.overShortCents)}</b>`;
      const days = C.days.filter(d => d.shifts || d.orders || d.cashInCents || d.cashOutCents);
      $('#csRows').innerHTML = days.map(d => `<tr><td>${aDate(d.date)}</td><td class="num">${d.shifts}</td><td class="num">${money(d.openingCents)}</td><td class="num">${money(d.byMethod.cash)}</td><td class="num">${money(d.byMethod.gcash)}</td>
        <td class="num">${money(d.byMethod.paymaya)}</td><td class="num">${money(d.byMethod.qrph)}</td><td class="num">${money(d.cashInCents)}</td><td class="num">${money(d.cashOutCents)}</td>
        <td class="num">${d.closedShifts ? money(d.expectedCents) : '—'}</td><td class="num">${d.closedShifts ? money(d.countedCents) : '—'}</td><td class="num">${os(d)}</td></tr>`).join('')
        || '<tr><td colspan="12" class="hint">No shifts or sales on these dates.</td></tr>';
      const T = C.totals;
      $('#csFoot').innerHTML = days.length > 1 ? `<tr><td><b>Total</b></td><td class="num">${T.shifts}</td><td class="num">${money(T.openingCents)}</td><td class="num">${money(T.byMethod.cash)}</td><td class="num">${money(T.byMethod.gcash)}</td><td class="num">${money(T.byMethod.paymaya)}</td><td class="num">${money(T.byMethod.qrph)}</td><td class="num">${money(T.cashInCents)}</td><td class="num">${money(T.cashOutCents)}</td><td class="num">${money(T.expectedCents)}</td><td class="num">${money(T.countedCents)}</td><td class="num"><b>${money(T.overShortCents)}</b></td></tr>` : '';
    } catch (err) { $('#csRows').innerHTML = `<tr><td colspan="12" class="note err">${esc(err.message)}</td></tr>`; }
  }
  // ---- shift sales reports (employees submit them from the portal)
  const srsR = rangeBox($('#srsRange'), () => loadSRS(), 'week');
  let srs = null, srsCur = null;
  const srsStatus = (r) => r.status === 'open' ? '<span class="att-chip warn">In progress</span>' : r.status === 'reviewed' ? '<span class="att-chip ok">Reviewed</span>' : '<span class="att-chip">Submitted</span>';
  const osTxt = (c) => (c == null ? '—' : `<b class="${c < 0 ? 'bad' : c > 0 ? 'warn-t' : 'ok'}">${c > 0 ? '+' : ''}${money(c)}</b>`);
  async function loadSRS() {
    if (!me || !can('sales')) return;
    const q = `${srsR.qs()}${$('#srsLoc').value ? `&location=${$('#srsLoc').value}` : ''}`;
    $('#srsXlsx').href = `/api/staff/salesreport?list=1&${q}&format=xlsx`; $('#srsPdf').href = `/api/staff/salesreport?list=1&${q}&format=pdf&inline=1`;
    try {
      srs = await api(`/api/staff/salesreport?list=1&${q}`);
      if ($('#srsLoc').options.length <= 1) $('#srsLoc').insertAdjacentHTML('beforeend', srs.locations.map(l => `<option value="${esc(l.key)}">${esc(l.name)}</option>`).join(''));
      const T = srs.totals;
      $('#srsSum').textContent = srs.reports.length ? `${T.reports} submitted${T.open ? ` · ${T.open} in progress` : ''} · ${T.cups} drinks · ${money(T.salesCents)} · over/short ${money(T.overShortCents)}` : '';
      $('#srsRows').innerHTML = srs.reports.map(r => { const t = r.totals; return `<tr data-srs="${esc(r.id)}" class="clickable"><td>${aDate(r.date)}</td><td>${esc(r.locationName)}</td><td>${esc(r.staffName)}</td>
        <td class="num">${t.cups}</td><td class="num">${money(t.salesCents)}</td><td class="num">${money(t.cashOutCents)}</td><td class="num">${money(t.gcashCents + t.mayaCents)}</td><td class="num">${t.collectedCents == null ? '—' : money(t.collectedCents)}</td><td class="num">${r.status === 'open' ? '—' : osTxt(t.overShortCents)}</td><td>${srsStatus(r)}</td></tr>`; }).join('')
        || '<tr><td colspan="10" class="hint">No shift reports on these dates.</td></tr>';
    } catch (err) { $('#srsRows').innerHTML = `<tr><td colspan="10" class="note err">${esc(err.message)}</td></tr>`; }
  }
  $('#srsLoc').onchange = () => loadSRS();
  function showSRS(r) {
    srsCur = r; const t = r.totals;
    $('#srsWho').textContent = `${r.staffName} · ${r.locationName}`; $('#srsTitle').textContent = aDate(r.date);
    $('#srsOneX').href = `/api/staff/salesreport?id=${encodeURIComponent(r.id)}&format=xlsx`; $('#srsOneP').href = `/api/staff/salesreport?id=${encodeURIComponent(r.id)}&format=pdf&inline=1`;
    const kv = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
    $('#srsBody').innerHTML = `<p class="hint">${srsStatus(r)} · started ${fmtTime(r.openedAt)}${r.submittedAt ? ` · submitted ${fmtTime(r.submittedAt)}` : ''}</p>
      <div class="srs-kv">${kv('Drinks sold', t.cups)}${kv('Sales (menu prices)', money(t.salesCents))}${kv('Opening cash', money(t.openingCents))}${kv('Closing cash', t.closingCents == null ? '—' : money(t.closingCents))}
        ${kv('Cash out', money(t.cashOutCents) + (t.personalCents ? ` <small>(${money(t.personalCents)} personal)</small>` : ''))}${kv('Cash sales', t.cashSalesCents == null ? '—' : money(t.cashSalesCents))}${kv('GCash', money(t.gcashCents))}${kv('Maya', money(t.mayaCents))}
        ${kv('Collected', t.collectedCents == null ? '—' : money(t.collectedCents))}${kv('Over / short', osTxt(t.overShortCents))}</div>
      <h4>Drinks</h4><div class="table-wrap"><table class="otable"><tbody>${t.items.map(i => `<tr><td>${esc(i.name)}${i.oz ? ` <small class="sz">${i.oz} oz</small>` : ''}</td><td class="num">${i.qty} × ${money(i.price)}</td><td class="num">${money(i.lineCents)}</td></tr>`).join('') || '<tr><td class="hint">None.</td></tr>'}</tbody></table></div>
      ${r.cashOuts.length ? `<h4>Cash out</h4><div class="table-wrap"><table class="otable"><tbody>${r.cashOuts.map(c => `<tr><td>${esc(c.category)}</td><td>${esc(c.note)}</td><td class="num">${money(c.cents)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <h4>Supplies</h4><div class="table-wrap"><table class="otable"><thead><tr><th>Item</th><th class="num">Start</th><th class="num">Received</th><th class="num">Used</th><th class="num">Left</th></tr></thead><tbody>${t.supplies.map(x => `<tr><td>${esc(x.name)} <small class="hint">${esc(x.unit)}</small></td><td class="num">${x.start ?? '—'}</td><td class="num">${x.added || 0}</td><td class="num"><b>${x.used ?? '—'}</b></td><td class="num">${x.end ?? '—'}</td></tr>`).join('')}</tbody></table></div>
      ${r.note ? `<p class="srs-note">“${esc(r.note)}”</p>` : ''}`;
    $('#srsReview').hidden = r.status !== 'submitted'; $('#srsReopen').hidden = r.status === 'open';
    $('#srsNote').textContent = ''; if (!$('#srsDlg').open) $('#srsDlg').showModal();
  }
  $('#srsRows').addEventListener('click', async e => { const tr = e.target.closest('[data-srs]'); if (!tr) return; try { showSRS(await api(`/api/staff/salesreport?id=${encodeURIComponent(tr.dataset.srs)}`)); } catch (err) { fail(err); } });
  $('#srsClose').onclick = () => $('#srsDlg').close();
  const srsAct = async (action, msg) => { try { showSRS(await api('/api/staff/salesreport', { method: 'POST', body: { action, id: srsCur.id } })); toast(msg); loadSRS(); checkSRPending(); } catch (err) { $('#srsNote').textContent = err.message; $('#srsNote').classList.add('err'); } };
  $('#srsReview').onclick = () => srsAct('review', 'Marked reviewed');
  $('#srsReopen').onclick = () => { if (confirm('Reopen this report so the employee can fix it? Its supply counts are taken back until they submit again.')) srsAct('reopen', 'Reopened'); };

  // ---- cups per location (Products → Supplies): start → in / out → end, each day's end = next day's start
  const cupR = rangeBox($('#cupRange'), () => loadCups(), 'today');
  let cupSeq = 0, cupData = null, cupLoc = 'all';
  const CUP_COLS = [['received', '+ Received'], ['movedIn', '+ Moved in'], ['movedOut', '− Moved out'], ['sold', '− Sold'], ['shiftUsed', '− Shift report'], ['removed', '− Removed'], ['countFix', '± Count fix']];
  const cupIcon = (r) => (r.reusable ? '🥛' : '🥤');
  const cupNum = (k, v) => k === 'countFix' ? (v ? `<b class="${v < 0 ? 'bad' : 'ok-t'}" title="${v < 0 ? 'missing' : 'extra'} at a count">${v > 0 ? '+' : ''}${v}</b>` : '<span class="muted">·</span>') : (v ? String(v) : '<span class="muted">·</span>');
  async function loadCups() {
    if (!me) return;
    const q = cupR.qs(), n = ++cupSeq;
    $('#cupXlsx').href = `/api/staff/reports?kind=cups&${q}&format=xlsx`; $('#cupPdf').href = `/api/staff/reports?kind=cups&${q}&format=pdf&inline=1`;
    try { const C = await api(`/api/staff/reports?kind=cups&${q}`); if (n !== cupSeq) return; cupData = C; renderCups(); }
    catch (err) { $('#cupView').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  function renderCups() {
    const C = cupData, LG = C.ledger.locations, oneDay = cupR.get().from === cupR.get().to;
    if (!LG.some(l => l.key === cupLoc)) cupLoc = 'all';
    $('#cupLocs').innerHTML = (LG.length > 1 ? [['all', 'All locations']] : []).concat(LG.map(l => [l.key, l.name])).map(([k, v]) => `<button type="button" data-cl="${esc(k)}" aria-pressed="${k === cupLoc || LG.length === 1}">${esc(v)}</button>`).join('');
    const endLabel = C.ledger.endIsNow ? 'End (now)' : 'End';
    $('#cupView').innerHTML = LG.filter(l => cupLoc === 'all' || l.key === cupLoc).map(l => {
      const used = CUP_COLS.filter(([k]) => l.summary.some(r => r[k] || (k === 'sold' && r.served)));   // only the columns with something in them
      const ce = (k, inner, v) => (v ? `<button type="button" class="ce-n" data-ce="${esc(l.key)}|${esc(r_id)}|${k}" title="See the entries">${inner}</button>` : inner);
      let r_id = '';
      const rows = l.summary.map(r => { r_id = r.cupId; const low = C.ledger.endIsNow && !r.reusable && C.lowAt?.[r.cupId] != null && r.end <= C.lowAt[r.cupId];
        return `<tr><td><button type="button" class="ce-n ce-cup" data-ce="${esc(l.key)}|${esc(r.cupId)}|" title="All entries for this cup"><b>${cupIcon(r)} ${esc(r.cup)}</b></button></td><td class="num">${r.start}</td>${used.map(([k]) => `<td class="num">${k === 'sold' && r.reusable ? (r.served ? ce('sold', `<small class="muted">${r.served} served</small>`, 1) : '<span class="muted">·</span>') : ce(k, cupNum(k, r[k]), r[k])}</td>`).join('')}<td class="num cl-end"><b class="${low ? 'bad' : ''}">${r.end}</b>${low ? ' <small class="bad">low</small>' : ''}</td></tr>`; }).join('');
      const counts = (d) => d.reports.map(p => `<span class="cl-rep">🧾 ${esc(p.staff)}${p.status === 'open' ? ' <small class="muted">(still open)</small>' : ''}: ${Object.entries(p.counts).filter(([, v]) => !v.auto || v.used || v.start != null).map(([k, v]) => `${k === 'glass' ? 'glass' : k.replace('cup-', '') + ' oz'} ${v.auto && v.start == null ? `${v.used} used (no start count)` : `${v.start ?? '?'} → ${v.end ?? '…'}${v.auto ? ` (${v.used} used)` : ''}`}`).join(' · ') || 'no cup counts'}</span>`).join('');
      const daysWithReports = l.days.filter(d => d.reports.length);
      if (!used.length && !daysWithReports.length && l.summary.every(r => !r.start && !r.end)) return `<section class="cl-card cl-empty"><div class="cl-head"><h4>📍 ${esc(l.name)}</h4><small class="hint">No cups here yet. Move some in or count them in Supplies below.</small></div></section>`;
      return `<section class="cl-card"><div class="cl-head"><h4>📍 ${esc(l.name)}${l.removed ? ' <small class="muted">(removed)</small>' : ''}</h4><small class="hint">${oneDay ? '' : 'Whole period · '}Start ${esc(aDate(cupR.get().from))} → ${C.ledger.endIsNow ? 'now' : esc(aDate(cupR.get().to))}</small></div>
        <div class="table-wrap"><table class="otable cups-table"><thead><tr><th>Cup</th><th class="num">Start</th>${used.map(([, h]) => `<th class="num">${h}</th>`).join('')}<th class="num">${endLabel}</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${!used.length ? '<p class="hint cl-quiet">No cups came in or went out here in these dates.</p>' : ''}
        ${oneDay ? (daysWithReports.length ? `<div class="cl-reps"><small class="hint">Counted on shift reports (start → end):</small>${daysWithReports.map(counts).join('')}</div>` : '')
          : `<details class="cl-days"><summary>Day by day (start → end)</summary><div class="table-wrap"><table class="otable cups-table"><thead><tr><th>Day</th>${l.summary.map(r => `<th class="num">${cupIcon(r)} ${esc(r.cup.replace(/^Cups /, ''))}</th>`).join('')}<th>Counted on shift reports</th></tr></thead>
            <tbody>${l.days.map(d => `<tr><td>${esc(aDate(d.date))}</td>${d.cups.map(r => { const ch = r.end - r.start; return `<td class="num ${r.start === r.end && !r.served && !r.countFix ? 'muted' : ''}">${r.start} → <b>${r.end}</b>${r.countFix ? ` <small class="${r.countFix < 0 ? 'bad' : 'ok-t'}" title="count fix">${r.countFix > 0 ? '+' : ''}${r.countFix}</small>` : ''}${r.reusable && r.served ? ` <small class="muted">${r.served} served</small>` : ''}</td>`; }).join('')}<td>${counts(d) || '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div></details>`}
      </section>`; }).join('') || '<p class="empty">No locations to show.</p>';
  }
  $('#cupLocs').addEventListener('click', e => { const b = e.target.closest('[data-cl]'); if (!b) return; cupLoc = b.dataset.cl; renderCups(); });
  // ---- the entries behind a number (admins can correct them)
  let ceQ = null;
  $('#cupView').addEventListener('click', e => { const b = e.target.closest('[data-ce]'); if (!b) return; const [location, id, col] = b.dataset.ce.split('|'); ceQ = { location, id, col }; loadEntries(); $('#ceDlg').showModal(); });
  $('#ceClose').onclick = () => $('#ceDlg').close();
  async function loadEntries() {
    const q = ceQ, cupName = cupData?.ledger.locations.flatMap(l => l.summary).find(r => r.cupId === q.id)?.cup || q.id;
    $('#ceList').innerHTML = '<p class="hint">Loading…</p>';
    try {
      const E = await api(`/api/staff/supplies?entries=1&id=${encodeURIComponent(q.id)}&location=${encodeURIComponent(q.location)}&${cupR.qs()}${q.col ? `&col=${q.col}` : ''}`);
      $('#ceTitle').textContent = `${cupName} · ${E.colLabel || 'All entries'}`;
      $('#ceSub').textContent = `${E.location} · ${cupR.label()}${E.admin ? ' · Fixing an entry adds a correction, so the history and daily start/end counts stay right.' : ''}`;
      $('#ceList').innerHTML = E.entries.length ? `<div class="ce-list">${E.entries.map(x => `<div class="ce-row ${x.fixOf ? 'ce-fix' : ''}" data-eid="${x.id}">
          <div class="ce-top"><b class="${x.qty < 0 ? 'bad' : 'ok-t'}">${x.qty > 0 ? '+' : ''}${x.qty}</b> <span>${esc(x.colLabel)}</span>${x.fixedBy ? ` <small class="warn-t">corrected → counts as ${x.effective > 0 ? '+' : ''}${x.effective}</small>` : ''}<small class="hint ce-when">${esc(new Date(x.at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</small></div>
          <div class="ce-meta"><small>${esc(x.source)}${x.by ? ` · by ${esc(x.by)}` : ''}${x.after != null ? ` · ${x.after} after` : ''}</small>${x.reason ? `<small class="hint">“${esc(x.reason)}”</small>` : ''}</div>
          ${x.canFix ? `<div class="ce-acts">${['count', 'start-count'].includes(x.kind) ? '' : '<button type="button" class="btn ghost sm" data-cefix="change">Correct the amount</button>'}${x.effective ? '<button type="button" class="btn ghost sm danger" data-cefix="undo">Undo</button>' : ''}</div>` : ''}
        </div>`).join('')}</div>` : '<p class="empty">Nothing in these dates.</p>';
    } catch (err) { $('#ceList').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  $('#ceList').addEventListener('click', e => {
    const b = e.target.closest('[data-cefix]'); if (!b) return; const row = b.closest('[data-eid]'), undo = b.dataset.cefix === 'undo';
    row.querySelector('.ce-acts').innerHTML = `<form class="ce-form" data-undo="${undo ? 1 : ''}">${undo ? '' : '<input type="number" min="0" step="any" inputmode="decimal" placeholder="correct amount" required aria-label="Correct amount">'}
      <input maxlength="120" placeholder="${undo ? 'why undo it?' : 'why? e.g. delivery was 40'}" required aria-label="Reason"><button class="btn sm" type="submit">${undo ? 'Undo entry' : 'Save'}</button><button class="linkbtn" type="button" data-cecancel>Cancel</button></form>`;
    row.querySelector('.ce-form input').focus();
  });
  $('#ceList').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target, row = f.closest('[data-eid]'), ins = [...f.querySelectorAll('input')];
    const body = f.dataset.undo ? { logId: +row.dataset.eid, undo: true, reason: ins[0].value } : { logId: +row.dataset.eid, qty: ins[0].value, reason: ins[1].value };
    try { await api('/api/staff/supplies', { method: 'POST', body: { fix: body } }); toast('Corrected'); await loadEntries(); loadCups(); if (typeof loadSupplies === 'function') loadSupplies(); } catch (err) { fail(err); }
  });
  $('#ceList').addEventListener('click', e => { if (e.target.closest('[data-cecancel]')) loadEntries(); });

  // ---- sales by location (Dashboard)
  const lsR = rangeBox($('#lsRange'), () => loadLocSales(), 'month');
  let lsSeq = 0;
  async function loadLocSales() {
    if (!me || !can('sales')) return;
    const q = lsR.qs(), n = ++lsSeq;
    $('#lsXlsx').href = `/api/staff/reports?kind=locations&${q}&format=xlsx`; $('#lsPdf').href = `/api/staff/reports?kind=locations&${q}&format=pdf&inline=1`;
    try {
      const S = await api(`/api/staff/reports?kind=locations&${q}`); if (n !== lsSeq) return;
      const L = S.locations, max = Math.max(1, ...S.days.flatMap(d => Object.values(d.byLocation)));
      const M = { cash: 'Cash', gcash: 'GCash', paymaya: 'Maya', qrph: 'QR Ph', card: 'Card' };
      $('#lsView').innerHTML = !L.length ? '<p class="empty">No locations to show.</p>' : `
        <p class="ls-total">Total <b>${money(S.totalCents)}</b> · ${S.items} items · ${esc(lsR.label())}</p>
        <div class="ls-cards">${L.map(x => `<article class="ls-card">
          <div class="ls-h"><b>📍 ${esc(x.name)}</b>${x.restricted ? ' <small class="loc-chip">admin-only</small>' : ''}<span class="hint">${x.sharePct}%</span></div>
          <div class="ls-v">${money(x.totalCents)}</div>
          <div class="ls-bar" aria-hidden="true"><i style="width:${x.sharePct}%"></i></div>
          <dl>
            <dt>POS + online</dt><dd>${money(x.pos.salesCents)} <small class="muted">${x.pos.orders} order${x.pos.orders === 1 ? '' : 's'}${x.pos.online ? ` · ${x.pos.online} online` : ''}</small></dd>
            <dt>Shift reports</dt><dd>${money(x.reports.salesCents)} <small class="muted">${x.reports.count} report${x.reports.count === 1 ? '' : 's'}${x.reports.open ? ` · ${x.reports.open} still open` : ''}</small></dd>
            ${x.reports.count ? `<dt>Reports over / short</dt><dd class="${x.reports.overShortCents < 0 ? 'bad' : ''}">${x.reports.overShortCents > 0 ? '+' : ''}${money(x.reports.overShortCents)}</dd>` : ''}
            <dt>Items sold</dt><dd>${x.items}</dd>
            ${Object.keys(x.pos.byMethod).length ? `<dt>POS payments</dt><dd><small>${Object.entries(x.pos.byMethod).map(([k, v]) => `${esc(M[k] || k)} ${money(v)}`).join(' · ')}</small></dd>` : ''}
            ${x.reports.staff.length ? `<dt>Reports by</dt><dd><small>${x.reports.staff.map(esc).join(', ')}</small></dd>` : ''}
          </dl>
          ${x.bothDays?.length ? `<p class="ls-warn">⚠️ ${x.bothDays.length} day${x.bothDays.length === 1 ? '' : 's'} with POS sales <b>and</b> a shift report here. Both are added; if the report also lists the POS sales, they're counted twice.</p>` : ''}
          ${x.top.length ? `<p class="ls-top"><small class="hint">Top:</small> ${x.top.slice(0, 3).map(t => `${esc(t.name)} <small class="muted">×${t.qty}</small>`).join(', ')}</p>` : ''}
        </article>`).join('')}</div>
        ${S.days.filter(d => Object.values(d.byLocation).some(Boolean)).length > 1 ? `<details class="ls-days"><summary>Day by day <small class="muted">(${S.days.filter(d => Object.values(d.byLocation).some(Boolean)).length} days with sales)</small></summary><div class="table-wrap"><table class="otable"><thead><tr><th>Day</th>${L.map(x => `<th class="num">${esc(x.name)}</th>`).join('')}<th class="num">Total</th></tr></thead>
          <tbody>${S.days.filter(d => Object.values(d.byLocation).some(Boolean)).map(d => { const t = Object.values(d.byLocation).reduce((a, b) => a + b, 0); return `<tr><td>${esc(aDate(d.date))}</td>${L.map(x => { const v = d.byLocation[x.key] || 0; return `<td class="num">${v ? money(v) : '<span class="muted">·</span>'}<i class="ls-mini" style="width:${Math.round(v / max * 100)}%"></i></td>`; }).join('')}<td class="num"><b>${t ? money(t) : '·'}</b></td></tr>`; }).join('')}</tbody></table></div></details>` : ''}`;
    } catch (err) { $('#lsView').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  // ---- low stock alerts on this phone (Web Push)
  const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const iosBrowser = () => /iP(hone|ad|od)/.test(navigator.userAgent) && !(navigator.standalone || matchMedia('(display-mode: standalone)').matches);
  const swReg = async () => (await navigator.serviceWorker.getRegistration('/')) || navigator.serviceWorker.register('/sw.js');
  const b64key = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4), raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); };
  let pushTypes = [];
  async function pushRefresh() {
    if (!me) return;
    const st = $('#pushState'), show = (on) => { $('#pushOn').hidden = on; $('#pushTest').hidden = !on; $('#pushOff').hidden = !on; };
    try { pushTypes = (await api('/api/staff/push')).types || []; } catch { pushTypes = []; }
    $('#notifBtn').hidden = !pushTypes.length;
    $$('[data-open-notif]').forEach(b => { b.hidden = !pushTypes.length; });
    $('#notifTypes').innerHTML = pushTypes.map(t => `<label class="switchrow"><input type="checkbox" class="toggle" data-ntype="${esc(t.key)}"${t.on ? ' checked' : ''}><span><b>${esc(t.label)}</b><small class="hint">${esc(t.hint)}</small></span></label>`).join('')
      || '<p class="hint">There are no phone alerts for your role.</p>';
    if (iosBrowser()) { st.textContent = 'On iPhone: add the staff app to your Home Screen first (📲 Install), open it from there, then turn this on.'; show(false); $('#pushOn').hidden = true; return; }
    if (!pushOk()) { st.textContent = "This browser can't show notifications. Use Chrome on Android, or the installed staff app."; show(false); $('#pushOn').hidden = true; return; }
    if (Notification.permission === 'denied') { st.textContent = "Notifications are blocked for this site. Allow them in the phone's settings for this app, then come back."; show(false); return; }
    try {
      const sub = await (await swReg()).pushManager.getSubscription();
      show(!!sub);
      st.textContent = sub ? '✅ On for this phone. Alerts arrive even when the app is closed.' : 'Turn this on to get the alerts below on this phone, even when the app is closed.';
    } catch { show(false); }
  }
  const openNotif = () => { $('#userPop').hidden = true; pushRefresh(); if (!$('#notifDlg').open) $('#notifDlg').showModal(); };
  $('#notifBtn').onclick = openNotif;
  $$('[data-open-notif]').forEach(b => { b.onclick = openNotif; });
  $('#notifClose').onclick = () => $('#notifDlg').close();
  $('#notifTypes').addEventListener('change', async e => {
    const c = e.target.closest('[data-ntype]'); if (!c) return;
    const prefs = Object.fromEntries($$('#notifTypes [data-ntype]').map(x => [x.dataset.ntype, x.checked]));
    try { await api('/api/staff/push', { method: 'PUT', body: { prefs } }); toast(c.checked ? 'Turned on' : 'Turned off'); }
    catch (err) { c.checked = !c.checked; fail(err); }
  });
  $('#pushOn').onclick = async () => {
    try {
      if ((await Notification.requestPermission()) !== 'granted') return pushRefresh();
      const { publicKey } = await api('/api/staff/push');
      const reg = await swReg(); await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(publicKey) });
      await api('/api/staff/push', { method: 'POST', body: { subscription: sub.toJSON() } });
      toast('Notifications are on for this phone'); pushRefresh();
    } catch (err) { fail(err); }
  };
  $('#pushTest').onclick = async () => { try { await api('/api/staff/push', { method: 'POST', body: { test: true } }); toast('Test sent. It should show up in a few seconds.'); } catch (err) { fail(err); } };
  $('#pushOff').onclick = async () => {
    try { const sub = await (await swReg()).pushManager.getSubscription(); if (sub) { await api('/api/staff/push', { method: 'DELETE', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); } toast('Notifications are off for this phone'); pushRefresh(); } catch (err) { fail(err); }
  };
  // ===================================================================== EMAILS to newsletter subscribers (block builder)
  let em = null, emCur = null, emDirty = false, emPrevT = null, emDrag = null, emPeople = [], emPick = new Set();
  const EM_LABEL = { title: '🔠 Title', text: '📝 Text', image: '🖼️ Image', product: '🥤 Product', promo: '🏷️ Promo code', button: '🔘 Button', divider: '➖ Divider' };
  const emNewBlock = (type) => ({ title: { type, text: '' }, text: { type, text: '' }, image: { type, src: '', alt: '', link: '' },
    product: { type, id: em?.products[0]?.id || '' }, promo: { type, code: em?.codes[0]?.code || '', note: '' }, button: { type, text: 'Order now', url: '/#menu' }, divider: { type } }[type]);
  async function loadEmails(keep) {
    try { em = await api('/api/staff/emails'); } catch (err) { return fail(err); }
    const s = $('#emSetup');
    s.hidden = em.ready && !em.testSender;
    s.innerHTML = !em.ready ? "⚠️ <b>Email isn't set up yet.</b> Add <code>RESEND_API_KEY</code> in Vercel (the same key as the nightly summary). You can still build and save emails."
      : `⚠️ <b>You can only send tests to yourself for now.</b> The sender is Resend's test address (${esc(em.from)}), which only reaches your own Resend inbox. To email customers: verify your domain in Resend, then set <code>NEWS_FROM</code> in Vercel, e.g. <code>Demetria's Diner &lt;hello@yourdomain.com&gt;</code>.`;
    $('#emWelcomeState').textContent = em.welcome.on ? `On · sent to ${em.welcome.sentCount}` : 'Off';
    $('#emWelcome').classList.toggle('on', em.welcome.on);
    $('#emList').innerHTML = em.emails.map(e => `<button type="button" class="em-item${emCur?.id === e.id ? ' cur' : ''}" data-em="${esc(e.id)}"><b>${e.audience === 'staff' ? '<span class="em-tag">🧑‍🍳 Team</span> ' : ''}${esc(e.subject || '(no subject)')}</b>
      <small>${e.status === 'sent' ? `✅ Sent to ${e.sentCount} · ${esc(aDate(new Date(e.sentAt).toISOString().slice(0, 10)))}` : e.status === 'sending' ? '⏳ Sending…' : '📝 Draft'}</small></button>`).join('') || '<p class="hint">No emails yet.</p>';
    $('#emWelcome').classList.toggle('cur', emCur?.id === 'welcome');
    if (!keep) { emCur = null; $('#emEdit').hidden = true; $('#emEmpty').hidden = false; }
  }
  function emOpen(c) {
    emCur = { id: c.id || null, audience: c.audience === 'staff' ? 'staff' : 'customers', subject: c.subject || '', preheader: c.preheader || '', blocks: (c.blocks || []).map(b => ({ ...b })), status: c.status || 'draft', sentCount: c.sentCount || 0 };
    emDirty = false;
    $('#emEdit').hidden = false; $('#emEmpty').hidden = true;
    $('#emSubject').value = emCur.subject; $('#emPre').value = emCur.preheader;
    const welcome = emCur.id === 'welcome', locked = emCur.status === 'sent' || emCur.status === 'sending';
    $('#emWelcomeRow').hidden = !welcome; $('#emWelcomeOn').checked = !!em.welcome.on;
    $('#emAud').hidden = welcome; $$('#emAud input').forEach(r => { r.checked = r.value === emCur.audience; r.disabled = locked || (!em.canSend && r.value === 'staff'); });
    $('#emStatus').textContent = welcome ? '' : locked ? `Sent to ${emCur.sentCount}` : emCur.id ? 'Draft' : 'New';
    $('#emSend').hidden = welcome || emCur.status === 'sending' || !em.canSend; $('#emWho').hidden = $('#emSend').hidden;
    if (!$('#emSend').hidden) emLoadPeople();
    $('#emCopy').hidden = !locked; $('#emDel').hidden = welcome || !emCur.id || locked; $('#emSave').hidden = locked;
    $('#emSubject').disabled = locked; $('#emPre').disabled = locked; $('#emPalette').hidden = locked; $('.em-help').hidden = locked;
    $$('.em-item').forEach(x => x.classList.toggle('cur', (x.dataset.em || (x.id === 'emWelcome' ? 'welcome' : '')) === emCur.id));
    emRender(); emPreview(true);
  }
  function emField(b, i) {
    const ro = emCur.status !== 'draft' && emCur.id !== 'welcome' ? ' disabled' : '';
    if (b.type === 'title') return `<input data-f="text" maxlength="120" placeholder="Big headline" value="${esc(b.text)}"${ro}>`;
    if (b.type === 'text') return `<textarea data-f="text" rows="3" maxlength="2000" placeholder="Write your message…"${ro}>${esc(b.text)}</textarea>`;
    if (b.type === 'image') return `<div class="em-img">${b.src ? `<img src="${esc(b.src)}" alt="">` : '<span class="hint">No photo yet</span>'}
        <label class="btn ghost sm em-up">${b.src ? 'Change photo' : 'Upload photo'}<input type="file" accept="image/*" data-up="${i}" hidden${ro}></label></div>
        <input data-f="alt" maxlength="120" placeholder="Describe the photo (for people who can't see images)" value="${esc(b.alt)}"${ro}>
        <input data-f="link" maxlength="500" placeholder="Link when tapped (optional), e.g. /#menu" value="${esc(b.link)}"${ro}>`;
    if (b.type === 'product') return `<select data-f="id"${ro}>${em.products.map(p => `<option value="${esc(p.id)}"${p.id === b.id ? ' selected' : ''}>${esc(p.name)} · ${money(p.price)}${p.img ? '' : ' (no photo)'}</option>`).join('')}</select>`;
    if (b.type === 'promo') return em.codes.length ? `<select data-f="code"${ro}>${em.codes.map(c => `<option value="${esc(c.code)}"${c.code === b.code ? ' selected' : ''}>${esc(c.code)} · ${esc(c.label)}</option>`).join('')}</select>
        <input data-f="note" maxlength="160" placeholder="Line above the code (optional), e.g. 10% off your next drink" value="${esc(b.note)}"${ro}>` : '<p class="hint">Make a promo code first in Settings → Promo codes.</p>';
    if (b.type === 'button') return `<div class="em-row2"><input data-f="text" maxlength="40" placeholder="Button text" value="${esc(b.text)}"${ro}><input data-f="url" maxlength="500" placeholder="Link, e.g. /#menu or https://…" value="${esc(b.url)}"${ro}></div>`;
    return '<p class="hint">A thin line between sections.</p>';
  }
  function emRender() {
    const ro = emCur.status !== 'draft' && emCur.id !== 'welcome';
    $('#emBlocks').innerHTML = emCur.blocks.map((b, i) => `<li class="em-block" data-i="${i}">
        <div class="em-bh">${ro ? '' : '<span class="em-handle" draggable="true" title="Drag to move" aria-hidden="true">⠿</span>'}<b>${EM_LABEL[b.type]}</b>
          ${ro ? '' : `<span class="em-bt"><button type="button" data-mv="-1" aria-label="Move up"${i ? '' : ' disabled'}>↑</button><button type="button" data-mv="1" aria-label="Move down"${i < emCur.blocks.length - 1 ? '' : ' disabled'}>↓</button><button type="button" data-rm aria-label="Remove block">✕</button></span>`}</div>
        <div class="em-bf">${emField(b, i)}</div></li>`).join('')
      || '<li class="em-drop-hint">Drag blocks here, or tap one above to add it.</li>';
  }
  async function emPreview(now) {
    clearTimeout(emPrevT);
    emPrevT = setTimeout(async () => {
      try { const { html } = await api('/api/staff/emails', { method: 'POST', body: { action: 'preview', audience: emCur.audience, subject: emCur.subject, preheader: emCur.preheader, blocks: emCur.blocks } }); $('#emPreview').srcdoc = html; }
      catch (err) { $('#emPreview').srcdoc = `<p style="font:14px sans-serif;color:#b00;padding:12px">${esc(err.message)}</p>`; }
    }, now ? 0 : 500);
  }
  const emChanged = () => { emDirty = true; emPreview(); };
  function emInsert(type, at) { emCur.blocks.splice(at ?? emCur.blocks.length, 0, emNewBlock(type)); emRender(); emChanged(); }
  $('#emNew').onclick = () => { if (emDirty && !confirm('Leave this email without saving?')) return; emOpen({ subject: '', blocks: [{ type: 'title', text: '' }, { type: 'text', text: '' }, { type: 'button', text: 'Order now', url: '/#menu' }] }); };
  $('#emWelcome').onclick = () => { if (emDirty && !confirm('Leave this email without saving?')) return; emOpen({ ...em.welcome, id: 'welcome' }); };
  $('#emList').addEventListener('click', async e => {
    const it = e.target.closest('[data-em]'); if (!it) return;
    if (emDirty && !confirm('Leave this email without saving?')) return;
    try { emOpen(await api(`/api/staff/emails?id=${encodeURIComponent(it.dataset.em)}`)); } catch (err) { fail(err); }
  });
  $('#emSubject').addEventListener('input', () => { emCur.subject = $('#emSubject').value; emChanged(); });
  $('#emPre').addEventListener('input', () => { emCur.preheader = $('#emPre').value; emChanged(); });
  $('#emAud').addEventListener('change', e => { const r = e.target.closest('input[name="emAud"]'); if (!r) return; emCur.audience = r.value; emChanged(); if (!$('#emWho').hidden) emLoadPeople(); });
  // ---- who gets it: everyone ticked to start; people who already got this email can't be picked again
  async function emLoadPeople() {
    $('#emWhoList').innerHTML = '<li class="hint">Loading…</li>';
    let r; try { r = await api(`/api/staff/emails?people=${encodeURIComponent(emCur.id || '')}&aud=${emCur.audience}`); } catch (err) { return fail(err); }
    emPeople = r.people;
    $('#emWhoMissing').hidden = !r.missing;
    $('#emWhoMissing').textContent = r.missing ? `${r.missing} ${r.missing === 1 ? 'person on your team has' : 'people on your team have'} no email yet. Add it in Users → Edit.` : '';
    emPick = new Set(emPeople.filter(p => !p.got).map(p => p.email)); $('#emWhoFind').value = ''; emWho();
  }
  function emWho() {
    const q = $('#emWhoFind').value.trim().toLowerCase(), left = emPeople.filter(p => !p.got), got = emPeople.length - left.length;
    $('#emWhoList').innerHTML = emPeople.filter(p => !q || p.email.includes(q) || p.name.toLowerCase().includes(q)).map(p => `<li${p.got ? ' class="got"' : ''}><label>
        <input type="checkbox" data-who="${esc(p.email)}"${p.got ? ' disabled checked' : emPick.has(p.email) ? ' checked' : ''}>
        <span>${emCur.audience === 'staff' ? `<b>${esc(p.name)}</b> <small class="muted">${esc(p.email)}</small>` : `<b>${esc(p.email)}</b>${p.name ? ` <small class="muted">${esc(p.name)}</small>` : ''}`}</span>${p.got ? '<small class="em-got">✓ got it</small>' : ''}</label></li>`).join('')
      || `<li class="hint">${emPeople.length ? 'No one matches.' : emCur.audience === 'staff' ? 'No one on your team has an email yet. Add it in Users → Edit.' : 'No subscribers yet.'}</li>`;
    const n = emPick.size, more = emCur.status === 'sent';
    $('#emWhoSum').textContent = `· ${n} of ${left.length} picked${got ? ` · ${got} already got it` : ''}`;
    const staff = emCur.audience === 'staff';
    $('#emSend').textContent = !left.length ? (emPeople.length ? 'Everyone got it' : staff ? 'No team emails yet' : 'No subscribers yet') : n ? `Send to ${n}${more ? ' more' : ''} ${n === 1 ? (staff ? 'employee' : 'person') : staff ? 'employees' : n === left.length && !more ? 'subscribers' : 'people'}` : 'Pick who gets it';
    $('#emSend').disabled = !n;
  }
  $('#emWhoFind').addEventListener('input', emWho);
  $('#emWhoList').addEventListener('change', e => { const c = e.target.closest('[data-who]'); if (!c) return; c.checked ? emPick.add(c.dataset.who) : emPick.delete(c.dataset.who); emWho(); });
  const emShown = () => $$('#emWhoList [data-who]:not(:disabled)').map(c => c.dataset.who);
  $('#emWhoAll').onclick = () => { emShown().forEach(e => emPick.add(e)); emWho(); };
  $('#emWhoNone').onclick = () => { emShown().forEach(e => emPick.delete(e)); emWho(); };
  $('#emPalette').addEventListener('click', e => { const b = e.target.closest('[data-add]'); if (b) emInsert(b.dataset.add); });
  $('#emBlocks').addEventListener('input', e => {
    const f = e.target.closest('[data-f]'), li = e.target.closest('[data-i]'); if (!f || !li) return;
    emCur.blocks[+li.dataset.i][f.dataset.f] = f.value; emChanged();
  });
  $('#emBlocks').addEventListener('change', e => { if (e.target.matches('select[data-f]')) { const li = e.target.closest('[data-i]'); emCur.blocks[+li.dataset.i][e.target.dataset.f] = e.target.value; emChanged(); } });
  $('#emBlocks').addEventListener('click', e => {
    const li = e.target.closest('[data-i]'); if (!li) return; const i = +li.dataset.i;
    const mv = e.target.closest('[data-mv]');
    if (mv) { const j = i + +mv.dataset.mv; if (j < 0 || j >= emCur.blocks.length) return; [emCur.blocks[i], emCur.blocks[j]] = [emCur.blocks[j], emCur.blocks[i]]; emRender(); emChanged(); return; }
    if (e.target.closest('[data-rm]')) { emCur.blocks.splice(i, 1); emRender(); emChanged(); }
  });
  // photo upload: shrunk in the browser to 1200 px wide JPEG (small, works in every inbox)
  $('#emBlocks').addEventListener('change', async e => {
    const inp = e.target.closest('[data-up]'); if (!inp || !inp.files[0]) return;
    try {
      const bmp = await createImageBitmap(inp.files[0]), scale = Math.min(1, 1200 / bmp.width), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
      let data = c.toDataURL('image/jpeg', 0.82);
      for (let q = 0.7; data.length > 850000 && q > 0.3; q -= 0.15) data = c.toDataURL('image/jpeg', q);
      const { src } = await api('/api/staff/emails', { method: 'POST', body: { action: 'photo', photo: data } });
      emCur.blocks[+inp.dataset.up].src = src; emRender(); emChanged();
    } catch (err) { toast(err.message || "Couldn't use that photo. Try a JPG or PNG."); }
  });
  // drag and drop: palette → email, and moving blocks by their ⠿ handle
  $('#emPalette').addEventListener('dragstart', e => { const b = e.target.closest('[data-add]'); if (!b) return; emDrag = { add: b.dataset.add }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', b.dataset.add); });
  $('#emBlocks').addEventListener('dragstart', e => {
    const h = e.target.closest?.('.em-handle'), li = h?.closest('[data-i]'); if (!li) return;
    emDrag = { from: +li.dataset.i }; li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'move'); try { e.dataTransfer.setDragImage(li, 20, 20); } catch {}
  });
  const emDropAt = (y) => { const items = $$('#emBlocks > [data-i]'); const k = items.findIndex(li => { const r = li.getBoundingClientRect(); return y < r.top + r.height / 2; }); return k < 0 ? items.length : k; };
  $('#emBlocks').addEventListener('dragover', e => {
    if (!emDrag) return; e.preventDefault();
    const at = emDropAt(e.clientY); $$('#emBlocks > [data-i]').forEach((li, k) => { li.classList.toggle('drop-before', k === at); li.classList.toggle('drop-after', at === emCur.blocks.length && k === emCur.blocks.length - 1); });
  });
  const emDragEnd = () => { emDrag = null; $$('#emBlocks > li').forEach(li => { li.classList.remove('drop-before', 'drop-after', 'dragging'); }); };
  $('#emBlocks').addEventListener('drop', e => {
    if (!emDrag) return; e.preventDefault();
    const at = emDropAt(e.clientY), d = emDrag; emDragEnd();
    if (d.add) return emInsert(d.add, at);
    const [b] = emCur.blocks.splice(d.from, 1); emCur.blocks.splice(at > d.from ? at - 1 : at, 0, b); emRender(); emChanged();
  });
  document.addEventListener('dragend', emDragEnd);
  async function emSave(quiet) {
    const r = await api('/api/staff/emails', { method: 'POST', body: { action: 'save', id: emCur.id, audience: emCur.audience, subject: emCur.subject, preheader: emCur.preheader, blocks: emCur.blocks } });
    emCur.id = r.id; emDirty = false; if (!quiet) toast('Saved');
    await loadEmails(true); if (emCur.id === 'welcome') em.welcome = { ...em.welcome, subject: r.subject, blocks: r.blocks };
    $('#emDel').hidden = emCur.id === 'welcome'; $('#emStatus').textContent = emCur.id === 'welcome' ? '' : 'Draft';
    return r;
  }
  $('#emSave').onclick = async () => { try { await emSave(); } catch (err) { fail(err); } };
  $('#emTest').onclick = async () => {
    const to = $('#emTestTo').value.trim(); if (!to) return $('#emTestTo').focus();
    try { if (emDirty || !emCur.id) await emSave(true); await api('/api/staff/emails', { method: 'POST', body: { action: 'test', id: emCur.id, to } }); toast(`Test sent to ${to}. Check your inbox (and Spam).`); try { localStorage.setItem('dd-em-test', to); } catch {} }
    catch (err) { fail(err); }
  };
  $('#emSend').onclick = async () => {
    try {
      const to = [...emPick], more = emCur.status === 'sent';
      if (!to.length) return;
      if (emDirty || !emCur.id) await emSave(true);
      if (!confirm(`Send "${emCur.subject}" to ${to.length} ${emCur.audience === 'staff' ? (to.length === 1 ? 'employee' : 'employees') : to.length === 1 ? 'person' : 'people'} now?\n\nThis can't be undone. Send yourself a test first if you haven't.`)) return;
      $('#emSend').disabled = true; $('#emSend').textContent = 'Sending…';
      const r = await api('/api/staff/emails', { method: 'POST', body: { action: 'send', id: emCur.id, to, retry: more } });
      toast(r.failed ? `Sent to ${r.sent}. ${r.failed} didn't go out: ${r.error}` : `✅ Sent to ${r.sent} ${emCur.audience === 'staff' ? 'employee' : 'subscriber'}${r.sent === 1 ? '' : 's'}`);
      await loadEmails(true); emOpen(await api(`/api/staff/emails?id=${encodeURIComponent(emCur.id)}`));
    } catch (err) { fail(err); } finally { $('#emSend').disabled = false; }
  };
  $('#emCopy').onclick = () => emOpen({ audience: emCur.audience, subject: emCur.subject, preheader: emCur.preheader, blocks: emCur.blocks });
  $('#emDel').onclick = async () => {
    if (!confirm('Delete this draft?')) return;
    try { await api('/api/staff/emails', { method: 'DELETE', body: { id: emCur.id } }); emDirty = false; await loadEmails(); toast('Deleted'); } catch (err) { fail(err); }
  };
  $('#emWelcomeOn').onchange = async () => {
    const on = $('#emWelcomeOn').checked;
    try { if (on && (emDirty || !em.welcome.updatedAt)) await emSave(true); await api('/api/staff/emails', { method: 'POST', body: { action: 'welcome', on } }); toast(on ? 'New subscribers will get the welcome email' : 'Welcome email is off'); await loadEmails(true); em.welcome.on = on; $('#emWelcomeState').textContent = on ? `On · sent to ${em.welcome.sentCount}` : 'Off'; }
    catch (err) { $('#emWelcomeOn').checked = !on; fail(err); }
  };
  try { const t = localStorage.getItem('dd-em-test'); if (t) $('#emTestTo').value = t; } catch {}
  // ---- end-of-day closing checklist (Shift tab) and weekly backup (Settings)
  const CL_ICON = { ok: '✅', warn: '⚠️', todo: '❌' };
  async function loadClosing() {
    if (!can('sales')) return;
    const d = $('#closeDate');
    if (!d.value) d.value = bizToday();
    d.max = bizToday();
    try {
      const c = await api(`/api/staff/closing?date=${encodeURIComponent(d.value)}`);
      const head = c.ready
        ? `<p class="cl-sum ok">✅ All done${c.warn ? ` <small>· ${c.warn} thing${c.warn === 1 ? '' : 's'} to look at</small>` : ''}. Good to close.</p>`
        : `<p class="cl-sum todo">❌ ${c.todo} thing${c.todo === 1 ? '' : 's'} left before closing${c.warn ? ` <small>· ${c.warn} to look at</small>` : ''}</p>`;
      $('#closeView').innerHTML = head + `<ul class="cl-list">${c.items.map(x => `<li class="cl-${esc(x.status)}">
        <span class="cl-ic" aria-hidden="true">${CL_ICON[x.status] || '•'}</span>
        <div><b>${esc(x.title)}</b>${x.details?.length ? `<ul class="cl-det">${x.details.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}</div>
        ${x.tab && x.status !== 'ok' ? `<a class="linkbtn" href="#${esc(x.tab)}">Go</a>` : ''}</li>`).join('')}</ul>`;
    } catch (err) { $('#closeView').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  $('#closeDate').addEventListener('change', loadClosing);
  let bkRange = null;
  function bkLink() { if (bkRange) $('#bkGo').href = `/api/staff/backup?${bkRange.qs()}`; }
  bkRange = rangeBox($('#bkRange'), bkLink, 'lastweek'); bkLink();
  // ---- the list a low stock notification opens (scrollable); "Check it now" goes to Products
  let lowItems = [];
  async function openLow(tries = 0) {
    if (!me) { if (tries < 40) setTimeout(() => openLow(tries + 1), 500); return; } // still signing in
    if (!can('inventory')) return;
    try { lowItems = (await api('/api/staff/push?low=1')).items; } catch (err) { return fail(err); }
    const n = lowItems.length;
    $('#lowCount').textContent = n ? `${n} item${n === 1 ? '' : 's'} at or below the alert level` : 'Low stock';
    $('#lowList').innerHTML = n ? lowItems.map(x => `<li class="${x.left <= 0 ? 'out' : ''}">
        <div><b>${esc(x.name)}</b>${x.location ? ` <small class="loc-chip">📍 ${esc(x.location)}</small>` : ''}<small class="muted">${x.kind === 'supply' ? 'Supply' : 'Product'} · alert at ${x.alertAt}${x.unit ? ' ' + esc(x.unit) : ''}</small></div>
        <span class="low-left">${x.left <= 0 ? (x.kind === 'supply' ? 'None left' : 'Out') : `${x.left}${x.unit ? ' ' + esc(x.unit) : ''} left`}</span></li>`).join('')
      : '<li class="ok"><div><b>✅ Nothing is low right now</b><small class="muted">Someone may have restocked already.</small></div></li>';
    $('#lowGo').hidden = !n;
    if (!$('#lowDlg').open) $('#lowDlg').showModal();
  }
  const closeLow = () => $('#lowDlg').close();
  $('#lowClose').onclick = closeLow; $('#lowLater').onclick = closeLow;
  $('#lowGo').onclick = () => {
    closeLow();
    const prods = lowItems.some(x => x.kind === 'product');
    location.hash = '#products';
    setTimeout(() => {
      const t = $(`[data-ptab="${prods ? 'items' : 'supplies'}"]`); if (t) t.click();
      if (prods && $('#plow') && !$('#plow').checked) { $('#plow').checked = true; $('#plow').dispatchEvent(new Event('input', { bubbles: true })); }
    }, 50);
  };
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data?.type === 'low-stock') openLow(); else if (e.data?.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith('/staff')) location.href = e.data.url; });
  // ---- best times & sellers (Dashboard)
  const tmR = rangeBox($('#tmRange'), () => loadTimes(), 'month');
  let tmSeq = 0;
  const hl = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  async function loadTimes() {
    if (!me || !can('sales')) return;
    const q = tmR.qs(), n = ++tmSeq;
    $('#tmXlsx').href = `/api/staff/reports?kind=times&${q}&format=xlsx`; $('#tmPdf').href = `/api/staff/reports?kind=times&${q}&format=pdf&inline=1`;
    try {
      const S = await api(`/api/staff/reports?kind=times&${q}`); if (n !== tmSeq) return;
      if (!S.orders) { $('#tmView').innerHTML = `<p class="empty">No paid orders ${esc(tmR.label())}.</p>`; return; }
      const max = Math.max(0.1, ...S.heat.flatMap(r => r.cells.map(c => c.avgOrders)));
      const peak = (p) => p.peakHour == null ? '' : ` <small class="muted">most ${esc((p.peakDay || '').slice(0, 3))} ${hl(p.peakHour)}</small>`;
      const tops = (t) => t.map(x => `${esc(x.name)} <small class="muted">×${x.qty}</small>`).join(', ') || '<span class="muted">—</span>';
      const b = S.best[0], q0 = S.quietest[0], w = S.worst[0];
      $('#tmView').innerHTML = `
        <p class="ls-total">${S.orders} paid orders · <b>${money(S.totalCents)}</b> · ${esc(tmR.label())}</p>
        <div class="tm-tips">
          ${S.busiest[0] ? `<div class="tm-tip"><small>🔥 Busiest</small><b>${esc(S.busiest[0].label.replace(/^(\w{3})\w*/, '$1'))}</b><span>${S.busiest[0].avgOrders} order${S.busiest[0].avgOrders === 1 ? '' : 's'} on average · have enough staff and stock</span></div>` : ''}
          ${q0 ? `<div class="tm-tip"><small>😴 Quietest</small><b>${esc(q0.label.replace(/^(\w{3})\w*/, '$1'))}</b><span>${q0.avgOrders} order${q0.avgOrders === 1 ? '' : 's'} on average · a good time for a promo</span></div>` : ''}
          ${b ? `<div class="tm-tip"><small>🏆 Best seller</small><b>${esc(b.name)}</b><span>${b.qty} sold${b.peakHour != null ? ` · most at ${hl(b.peakHour)}` : ''}</span></div>` : ''}
          ${w ? `<div class="tm-tip"><small>🐢 Slowest item</small><b>${esc(w.name)}</b><span>${w.unsold ? 'not sold in this period' : `only ${w.qty} sold`}${S.unsoldCount > 1 ? ` · ${S.unsoldCount} items not sold at all` : ''}</span></div>` : ''}
        </div>
        <h4 class="tm-h">Busy hours <small class="muted">average orders per day · darker = busier</small></h4>
        <div class="table-wrap"><table class="tm-heat"><thead><tr><th></th>${S.hours.map(h => `<th>${hl(h).replace(' ', '<br>')}</th>`).join('')}</tr></thead>
          <tbody>${S.heat.map(r => `<tr><th>${esc(r.day.slice(0, 3))}</th>${r.cells.map(c => { const pct = Math.round((c.avgOrders / max) * 100);
            return `<td style="--h:${pct}%" class="${pct > 55 ? 'hot' : ''}" title="${esc(r.day)} ${hl(c.hour)}: ${c.orders} orders over ${r.times} day${r.times === 1 ? '' : 's'} (${money(c.cents)})">${c.avgOrders || ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
        <div class="tm-cols">
          <div><h4 class="tm-h">🏆 Best sellers</h4><ol class="tm-list">${S.best.map(p => `<li><b>${esc(p.name)}</b> <span class="num">${p.qty}</span> <small class="muted">${money(p.salesCents)}</small>${peak(p)}</li>`).join('')}</ol></div>
          <div><h4 class="tm-h">🐢 Worst sellers</h4><ol class="tm-list">${S.worst.map(p => `<li><b>${esc(p.name)}</b> <span class="num">${p.qty}</span> ${p.unsold ? `<small class="tm-chip">not sold</small>` : `<small class="muted">${money(p.salesCents)}</small>`}</li>`).join('')}</ol>
            <p class="hint">Before dropping an item, check it wasn't sold out or hidden for part of this period.</p></div>
        </div>
        <details class="ls-days"><summary>Top items by hour and by day</summary>
          <div class="table-wrap"><table class="otable"><thead><tr><th>Hour</th><th class="num">Orders</th><th class="num">Sales</th><th>Top items</th></tr></thead>
            <tbody>${S.byHour.map(h => `<tr><td>${hl(h.hour)}</td><td class="num">${h.orders}</td><td class="num">${money(h.cents)}</td><td>${tops(h.top)}</td></tr>`).join('')}</tbody></table></div>
          <div class="table-wrap"><table class="otable"><thead><tr><th>Day</th><th class="num">Avg orders</th><th class="num">Avg sales</th><th>Top items</th></tr></thead>
            <tbody>${S.byWeekday.map(d => `<tr><td>${esc(d.day)}</td><td class="num">${d.avgOrders}</td><td class="num">${money(d.avgCents)}</td><td>${tops(d.top)}</td></tr>`).join('')}</tbody></table></div>
        </details>`;
    } catch (err) { $('#tmView').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  // ---- supplies per location (Products → Supplies)
  let sup = null;
  async function loadSupplies() { try { sup = await api('/api/staff/supplies'); renderSupplies(); } catch (err) { fail(err); } }
  function renderSupplies() {
    const L = sup.locations;
    $('#supHead').innerHTML = `<tr><th>Supply</th><th>Unit</th>${L.map(l => `<th class="num">${esc(l.name)}</th>`).join('')}<th class="num">Alert below</th><th></th></tr>`;
    $('#supRows').innerHTML = sup.supplies.map(x => `<tr class="${x.active ? '' : 'muted'}"><td><b>${esc(x.name)}</b></td><td>${esc(x.unit)}</td>
      ${L.map(l => { const q = x.stock[l.key]; const low = q != null && x.lowAt != null && q <= x.lowAt; return `<td class="num"><b class="${low ? 'bad' : ''}">${q ?? '—'}</b>${low ? ' <small class="bad">low</small>' : ''}</td>`; }).join('')}
      <td class="num">${x.lowAt ?? '—'}</td><td>${can('inventory') ? `<button type="button" class="linkbtn" data-supon="${esc(x.id)}">${x.active ? 'Hide' : 'Show'}</button>` : ''}</td></tr>`).join('');
    $('#smItem').innerHTML = sup.supplies.filter(x => x.active).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
    $('#smLoc').innerHTML = L.map(l => `<option value="${esc(l.key)}">${esc(l.name)}</option>`).join('');
    $('#smTo').innerHTML = L.map(l => `<option value="${esc(l.key)}">to ${esc(l.name)}</option>`).join(''); if (L[1]) $('#smTo').value = L[1].key;
  }
  $('#supRows').addEventListener('click', async e => { const b = e.target.closest('[data-supon]'); if (!b) return; const x = sup.supplies.find(y => y.id === b.dataset.supon);
    try { sup = await api('/api/staff/supplies', { method: 'PUT', body: { id: x.id, supply: { active: !x.active } } }); renderSupplies(); } catch (err) { fail(err); } });
  $('#smMode').onchange = () => { $('#smTo').hidden = $('#smMode').value !== 'transfer'; };
  $('#supMove').addEventListener('submit', async e => { e.preventDefault();
    const transfer = $('#smMode').value === 'transfer';
    try { sup = await api('/api/staff/supplies', { method: 'POST', body: { move: { id: $('#smItem').value, location: $('#smLoc').value, mode: $('#smMode').value, ...(transfer ? { to: $('#smTo').value } : {}), qty: $('#smQty').value, reason: $('#smWhy').value } } });
      $('#smQty').value = ''; $('#smWhy').value = ''; renderSupplies(); toast(transfer ? 'Moved: taken from one location, added to the other' : 'Stock saved'); loadCups(); } catch (err) { fail(err); } });
  $('#supAdd').addEventListener('submit', async e => { e.preventDefault();
    try { sup = await api('/api/staff/supplies', { method: 'POST', body: { supply: { name: $('#saName').value, unit: $('#saUnit').value, lowAt: $('#saLow').value } } }); $('#supAdd').reset(); renderSupplies(); toast('Supply added'); } catch (err) { fail(err); } });

  $('#shiftRows').addEventListener('click', async e => {
    const r = e.target.closest('[data-shift]'); if (r) { try { showShiftReport(await api(`/api/staff/shift?id=${encodeURIComponent(r.dataset.shift)}`)); } catch (err) { fail(err); } return; }
    const ro = e.target.closest('[data-reopen]');
    if (ro) {
      const why = prompt(`Reopen ${ro.dataset.who}'s shift?\nIts close and cash count are undone, and they can keep selling on it, then close it again.\n\nWhy? (e.g. closed by mistake, wrong count)`);
      if (why == null) return;
      if (why.trim().length < 3) { toast('Not reopened: write a short reason.'); return; }
      try { await api('/api/staff/shift', { method: 'POST', body: { action: 'reopen', shiftId: ro.dataset.reopen, reason: why.trim() } }); toast(`↩ ${ro.dataset.who}'s shift is open again`); await refreshMe(); loadShift(); refreshBoard(); } catch (err) { fail(err); }
      return;
    }
    const f = e.target.closest('[data-force]');
    if (f) {
      const counted = toCents($('#countCash').value);
      if (counted == null) { toast("Type the counted cash in 'Close shift' first, then tap Close on their row."); return; }
      try { const s = await api('/api/staff/shift', { method: 'POST', body: { action: 'close', shiftId: f.dataset.force, countedCents: counted, note: 'Closed by manager' } }); loadShift(); showShiftReport(s); } catch (err) { fail(err); }
    }
  });
  function showShiftReport(s) {
    $('#sdXlsx').href = `/api/staff/reports?kind=shift&id=${encodeURIComponent(s.id)}&format=xlsx`; $('#sdPdf').href = `/api/staff/reports?kind=shift&id=${encodeURIComponent(s.id)}&format=pdf&inline=1`;
    const st = s.sales;
    const row = (k, v, cls = '') => `<div class="r ${cls}"><span>${k}</span><span>${v}</span></div>`;
    $('#shiftReport').innerHTML = `<h3>Shift report</h3>
      <p class="c">Demetria's Diner<br>${esc(s.staffName)}<br>${fmtDT(s.openedAt)} → ${s.closedAt ? fmtDT(s.closedAt) : 'still open'}${s.closedBy && s.closedBy !== s.staffName ? `<br>Closed by ${esc(s.closedBy)}` : ''}</p><hr>
      ${row('Orders', st.orders)}${row('Items sold', st.items)}${row('Gross sales', money(st.grossCents))}${row('Discounts', '−' + money(st.discountCents))}${row('Net sales', money(st.netCents), 'tot')}
      <hr>${row('Cash', money(st.byMethod.cash))}${row('GCash', money(st.byMethod.gcash))}${row('Maya', money(st.byMethod.paymaya))}${st.byMethod.card ? row('Card', money(st.byMethod.card)) : ''}${row('GCash/Maya QR', money(st.byMethod.qrph))}
      ${row('Voided / refunded', `${st.voids.n} · ${money(st.voids.cents)}`)}
      <hr>${row('Opening cash', money(s.openingCents))}${row('+ Cash sales', money(st.byMethod.cash))}${row('+ Cash in (pay in)', money(s.cashInCents))}${row('− Cash out (pay out)', money(s.cashOutCents))}${row('Expected cash', money(s.expectedCashCents), 'tot')}
      ${s.countedCents != null ? row('Counted cash', money(s.countedCents)) + row(s.overShortCents < 0 ? 'SHORT' : s.overShortCents > 0 ? 'OVER' : 'Balanced', money(Math.abs(s.overShortCents)), 'tot') : ''}
      ${s.moves?.length ? '<hr>' + s.moves.map(m => row(`${m.kind === 'in' ? 'In' : 'Out'} · ${esc(m.category)}${m.note ? ' · ' + esc(m.note) : ''}`, (m.kind === 'in' ? '+' : '−') + money(m.cents))).join('') : ''}
      ${s.note ? `<hr><p>Note: ${esc(s.note)}</p>` : ''}
      ${s.moves?.some(m => canFixMove(m, s)) ? `<div class="sd-moves moves no-print" id="sdMoves"><h4>Fix cash in / out</h4>${s.moves.slice().reverse().map(m => moveRow(m, s)).join('')}</div>` : ''}`;
    const sm = $('#sdMoves'); if (sm) sm.onclick = e => { const b = e.target.closest('[data-mv]'); if (b) openMove(b.dataset.mv, s, showShiftReport); };
    if (!$('#shiftDlg').open) $('#shiftDlg').showModal();
  }
  $('#sdClose').onclick = () => $('#shiftDlg').close();
  $('#sdPrint').onclick = () => printDialog($('#shiftDlg'));

  // ===================================================================== PRODUCTS
  let ptab = 'items';
  $$('[data-ptab]').forEach(b => b.onclick = () => { ptab = b.dataset.ptab; $$('[data-ptab]').forEach(x => x.setAttribute('aria-pressed', x === b)); ['items', 'addons', 'supplies', 'log'].forEach(t => { $('#pt-' + t).hidden = t !== ptab; }); if (ptab === 'supplies') { loadSupplies(); loadCups(); } });
  // ---- inventory: how many were sold on the chosen day(s), next to the stock left
  let invSold = null, invKey = '';
  const invR = rangeBox($('#invRange'), () => loadInv(), 'today');
  async function loadInv() {
    if (!me) return;
    const q = invR.qs(); invKey = q;
    $('#invXlsx').href = `/api/staff/reports?kind=inventory&${q}&format=xlsx`; $('#invPdf').href = `/api/staff/reports?kind=inventory&${q}&format=pdf&inline=1`;
    $('#invColLbl').textContent = invR.label();
    try {
      const d = await api(`/api/staff/reports?kind=inventory&${q}`); if (invKey !== q) return;
      invSold = Object.fromEntries(d.items.map(i => [i.id, i.soldQty]));
      const T = d.totals;
      $('#invSum').textContent = `· ${T.soldQty} item${T.soldQty === 1 ? '' : 's'} sold${T.salesCents != null ? ` (${money(T.salesCents)})` : ''} ${invR.label()} · ${T.low} low · ${T.out} out of stock`;
      if (!$('#view-products').hidden) renderProducts();
    } catch (err) { $('#invSum').textContent = err.message; }
  }
  function renderProducts() {
    const cats = catalog.categories || {};
    const sig = JSON.stringify(cats);
    if ($('#pcat').dataset.sig !== sig) { // rebuild when categories are added, renamed or moved
      const pv = $('#pcat').value, nv = $('#npCat').value;
      $('#pcat').innerHTML = '<option value="">All</option>' + Object.entries(cats).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
      $('#npCat').innerHTML = Object.entries(cats).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('') + '<option value="__new">＋ New category…</option>';
      $('#pcat').value = cats[pv] ? pv : ''; if (cats[nv]) $('#npCat').value = nv;
      $('#pcat').dataset.sig = sig; toggleNewCat();
    }
    renderCats();
    const q = $('#pq').value.trim().toLowerCase(), c = $('#pcat').value, low = $('#plow').checked, nocost = $('#pnocost').checked;
    const ep = can('edit_prices'), inv = can('inventory'), sc = !!catalog.seesCost;
    $('#phideSO').checked = !!catalog.hideSoldOut;
    $('#prodRows').innerHTML = catalog.products.filter(p => (!c || p.cat === c) && (!q || p.name.toLowerCase().includes(q)) && (!low || p.soldOut || (p.stock != null && p.stock <= p.lowStock)) && (!nocost || p.cost == null)).map(p => `
      <tr data-pid="${esc(p.id)}" class="${p.soldOut ? 'is-out' : p.stock != null && p.stock <= p.lowStock ? 'is-low' : ''}">
        <td class="ph-cell">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy" width="56" height="42">` : '<span class="ph-none" aria-hidden="true">📷</span>'}${ep ? `<label class="linkbtn ph-up">${p.img ? 'Change' : 'Add photo'}<input type="file" accept="image/*" data-photo hidden></label>${p.img ? '<button type="button" class="linkbtn bad" data-photo-rm>Remove</button>' : ''}` : ''}</td>
        <td>${ep ? `<input class="cell" data-f="name" value="${esc(p.name)}" maxlength="60" aria-label="Name">` : esc(p.name)}${comboTag(p)}${ep ? `<button type="button" class="linkbtn combo-btn" data-combo>${p.components?.length ? 'Edit combo' : '+ Make it a combo'}</button>` : ''}</td>
        <td>${ep ? `<select class="cell" data-f="cat" aria-label="Category">${Object.entries(cats).map(([k, v]) => `<option value="${k}" ${k === p.cat ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>` : esc(cats[p.cat] || p.cat)}</td>
        <td class="num">${ep ? `<input class="cell num" data-f="price" type="number" min="0" step="0.01" value="${p.price == null ? '' : p.price / 100}" placeholder="—" aria-label="Price">` : p.price == null ? '—' : money(p.price)}</td>
        ${sc ? `<td class="num">${ep ? `<input class="cell num" data-f="cost" type="number" min="0" step="0.01" value="${p.cost == null ? '' : p.cost / 100}" placeholder="set cost" aria-label="Cost">` : p.cost == null ? '—' : money(p.cost)}</td>
        <td class="num">${p.margin ? `<b class="${p.margin.pct < 50 ? 'warn-t' : 'ok'}">${money(p.margin.profit)}</b> <small class="hint">${p.margin.pct}%</small>` : `<small class="hint">${p.price == null ? 'no price' : 'no cost'}</small>`}</td>` : ''}
        <td>${inv ? `<label class="switchrow sm"><input type="checkbox" class="toggle" data-f="available" ${p.available ? 'checked' : ''}> ${p.available ? 'On' : 'Sold out'}</label>` : p.available ? 'On' : 'Sold out'}
          ${inv ? `<label class="switchrow sm on-web" title="Show this product on the website"><input type="checkbox" class="toggle" data-f="online" ${p.hidden ? '' : 'checked'}> ${p.hidden ? '🙈 Hidden online' : '🌐 Online'}</label>` : p.hidden ? '<small class="hint">🙈 Hidden online</small>' : ''}</td>
        <td class="num"><b class="inv-sold">${invSold ? (invSold[p.id] || 0) : '…'}</b></td>
        <td>${p.components?.length && p.stock == null ? `<span class="hint">Uses its parts' stock${p.comboLeft != null ? ` · enough for <b class="${p.comboLeft <= 0 ? 'bad' : p.comboLeft <= p.lowStock ? 'warn-t' : ''}">${p.comboLeft}</b>` : ''}</span>`
          : p.stock == null ? `<span class="hint">Not tracked</span>${inv ? ' <button type="button" class="linkbtn" data-stock="track">Track</button>' : ''}`
          : `<b class="${p.stock <= 0 ? 'bad' : p.stock <= p.lowStock ? 'warn-t' : ''}">${p.stock}</b>${inv ? ` <span class="stock-btns"><button type="button" data-stock="add">+ Add</button><button type="button" data-stock="remove">− Remove</button><button type="button" data-stock="set">Count</button><button type="button" class="linkbtn" data-stock="untrack">Stop tracking</button></span>` : ''}`}</td>
        <td class="num">${inv && p.stock != null ? `<input class="cell num sm" data-f="lowStock" type="number" min="0" value="${p.lowStock}" aria-label="Low stock alert">` : p.stock != null ? p.lowStock : ''}</td>
        <td>${ep ? '<button type="button" class="linkbtn bad" data-del-p>Delete</button>' : ''}</td>
      </tr>`).join('') || '<tr><td colspan="11" class="hint">No products match.</td></tr>';
    if (invKey !== invR.qs()) loadInv();
    $('#addonRows').innerHTML = catalog.addons.map(a => `<tr data-aid="${esc(a.id)}">
      <td>${ep ? `<input class="cell" data-af="name" value="${esc(a.name)}" maxlength="40">` : esc(a.name)}</td>
      <td>${ep ? `<select class="cell" data-af="grp">${[['drink', 'Drinks'], ['food', 'Food'], ['packaging', 'Everything']].map(([k, v]) => `<option value="${k}" ${k === a.grp ? 'selected' : ''}>${v}</option>`).join('')}</select>` : a.grp}</td>
      <td class="num">${ep ? `<input class="cell num" data-af="price" type="number" min="0" step="0.01" value="${a.price / 100}">` : money(a.price)}</td>
      ${sc ? `<td class="num">${ep ? `<input class="cell num" data-af="cost" type="number" min="0" step="0.01" value="${a.cost == null ? '' : a.cost / 100}" placeholder="—">` : a.cost == null ? '—' : money(a.cost)}</td>` : ''}
      <td>${ep ? `<label class="switchrow sm"><input type="checkbox" class="toggle" data-af="active" ${a.active ? 'checked' : ''}> ${a.active ? 'On' : 'Off'}</label>` : a.active ? 'On' : 'Off'}</td>
      <td>${ep ? '<button type="button" class="linkbtn bad" data-del-a>Delete</button>' : ''}</td></tr>`).join('');
    $('#logRows').innerHTML = (catalog.stockLog || []).map(l => `<tr><td class="when">${fmtDT(l.at)}</td><td>${esc(l.product || '')}</td><td class="num ${l.delta < 0 ? 'bad' : 'ok'}">${l.delta > 0 ? '+' : ''}${l.delta}</td><td class="num">${l.after ?? '—'}</td><td>${esc(l.reason)}</td><td>${esc(l.staffName || 'Online order')}</td></tr>`).join('') || '<tr><td colspan="6" class="hint">No stock changes yet.</td></tr>';
  }
  ['#pq', '#pcat', '#plow', '#pnocost'].forEach(s => $(s).addEventListener('input', renderProducts));
  // Product photos: resized in the browser (800×600, cropped to fit) so uploads are small and fast.
  async function photoData(file) {
    const bmp = await createImageBitmap(file);
    const W = 800, H = 600, c = document.createElement('canvas'); c.width = W; c.height = H;
    const s = Math.max(W / bmp.width, H / bmp.height), w = bmp.width * s, h = bmp.height * s;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(bmp, (W - w) / 2, (H - h) / 2, w, h);
    let url = c.toDataURL('image/webp', 0.8);
    if (!url.startsWith('data:image/webp')) url = c.toDataURL('image/jpeg', 0.82);
    for (let q = 0.7; url.length > 650000 && q > 0.3; q -= 0.15) url = c.toDataURL('image/jpeg', q);
    return url;
  }
  $('#prodRows').addEventListener('change', async e => {
    if (e.target.matches('[data-photo]')) {
      const tr = e.target.closest('[data-pid]'), f = e.target.files[0]; if (!tr || !f) return;
      toast('Uploading photo…');
      try { await api('/api/staff/products', { method: 'PUT', body: { id: tr.dataset.pid, photo: await photoData(f) } }); toast('Photo saved. Customers see it right away.'); loadCatalog(); }
      catch (err) { fail(err.status ? err : Object.assign(err, { message: "Couldn't read that photo. Try a JPG or PNG." })); }
      return;
    }
    const tr = e.target.closest('[data-pid]'), f = e.target.dataset.f; if (!tr || !f) return;
    if (f === 'online') { try { await api('/api/staff/products', { method: 'PUT', body: { id: tr.dataset.pid, hidden: !e.target.checked } }); toast(e.target.checked ? 'Shown on the website' : 'Hidden from the website (still on the POS)'); await loadCatalog(); } catch (err) { fail(err); loadCatalog(); } return; }
    const val = f === 'available' ? e.target.checked : e.target.value;
    try { await api('/api/staff/products', { method: 'PUT', body: { id: tr.dataset.pid, [f]: (f === 'price' || f === 'cost') && val === '' ? null : val } }); toast('Saved'); await loadCatalog(); } catch (err) { fail(err); loadCatalog(); }
  });
  let stockReq = null;
  // ---- website: hide sold-out items automatically
  $('#phideSO').addEventListener('change', async e => { try { await api('/api/staff/products', { method: 'PUT', body: { hideSoldOut: e.target.checked } }); catalog.hideSoldOut = e.target.checked; toast(e.target.checked ? 'Sold-out items are hidden from the website' : 'Sold-out items show on the website as sold out'); } catch (err) { fail(err); e.target.checked = !e.target.checked; } });
  // ---- combos: a product that uses other products' stock
  function comboTag(p) {
    if (!p.components?.length) return '';
    const name = (id) => catalog.products.find(x => x.id === id)?.name || id;
    return `<small class="combo-tag ${p.comboOut ? 'bad' : ''}">🍟 Combo: ${p.components.map(c => `${c.qty}× ${esc(name(c.id))}`).join(' + ')}${p.comboOut ? ' · a part is sold out' : ''}</small>`;
  }
  let cbFor = null;
  const cbRow = (c = {}) => `<div class="cb-row"><select data-cbid aria-label="Product"><option value="">Choose a product…</option>${catalog.products.filter(x => x.id !== cbFor && !x.components?.length).map(x => `<option value="${esc(x.id)}" ${x.id === c.id ? 'selected' : ''}>${esc(x.name)}${x.stock != null ? ` (${x.stock} in stock)` : ''}</option>`).join('')}</select>
    <label>× <input type="number" min="1" max="10" step="1" data-cbq value="${c.qty || 1}" aria-label="How many"></label><button type="button" class="x sm" data-cbrm aria-label="Remove">×</button></div>`;
  function openCombo(pid) {
    cbFor = pid; const p = catalog.products.find(x => x.id === pid);
    $('#cbTitle').textContent = `🍟 ${p.name}`; $('#cbNote').textContent = ''; $('#cbNote').classList.remove('err');
    $('#cbRows').innerHTML = (p.components?.length ? p.components : [{}, {}]).map(cbRow).join('');
    $('#comboDlg').showModal();
  }
  $('#cbAdd').onclick = () => { if ($$('#cbRows .cb-row').length < 6) $('#cbRows').insertAdjacentHTML('beforeend', cbRow()); };
  $('#cbRows').addEventListener('click', e => { const x = e.target.closest('[data-cbrm]'); if (x) x.closest('.cb-row').remove(); });
  $('#cbClose').onclick = () => $('#comboDlg').close();
  const saveCombo = async (components) => {
    try { await api('/api/staff/products', { method: 'PUT', body: { id: cbFor, components } }); $('#comboDlg').close(); toast(components.length ? 'Combo saved: its parts\' stock goes down when it sells' : 'No longer a combo'); loadCatalog(); }
    catch (err) { $('#cbNote').textContent = err.message; $('#cbNote').classList.add('err'); }
  };
  $('#cbClear').onclick = () => saveCombo([]);
  $('#comboForm').addEventListener('submit', e => { e.preventDefault();
    const list = $$('#cbRows .cb-row').map(r => ({ id: r.querySelector('[data-cbid]').value, qty: +r.querySelector('[data-cbq]').value })).filter(c => c.id);
    if (!list.length) { $('#cbNote').textContent = 'Choose at least one product, or tap "Not a combo".'; $('#cbNote').classList.add('err'); return; }
    saveCombo(list); });
  $('#prodRows').addEventListener('click', async e => {
    const tr = e.target.closest('[data-pid]'); if (!tr) return;
    if (e.target.closest('[data-combo]')) { openCombo(tr.dataset.pid); return; }
    if (e.target.closest('[data-photo-rm]')) {
      if (!confirm('Remove this photo? The drawing is shown instead.')) return;
      try { await api('/api/staff/products', { method: 'PUT', body: { id: tr.dataset.pid, photo: '' } }); toast('Photo removed'); loadCatalog(); } catch (err) { fail(err); }
      return;
    }
    const s = e.target.closest('[data-stock]');
    if (s) {
      const mode = s.dataset.stock === 'track' ? 'set' : s.dataset.stock;
      if (mode === 'untrack') { try { await api('/api/staff/stock', { method: 'POST', body: { id: tr.dataset.pid, mode } }); toast('Stock no longer tracked'); loadCatalog(); } catch (err) { fail(err); } return; }
      stockReq = { id: tr.dataset.pid, mode };
      const p = catalog.products.find(x => x.id === tr.dataset.pid);
      const td = s.closest('td');
      td.innerHTML = `<form class="stock-form"><input type="number" min="0" step="1" required placeholder="${mode === 'set' ? 'count' : 'qty'}" aria-label="Quantity" autofocus><input maxlength="80" placeholder="${mode === 'add' ? 'e.g. delivery from supplier' : mode === 'remove' ? 'e.g. spoiled' : 'reason (optional)'}" aria-label="Reason"><button class="add" type="submit">${mode === 'add' ? 'Add' : mode === 'remove' ? 'Remove' : 'Set'}</button><button class="linkbtn" type="button" data-cancel>Cancel</button></form><small class="hint">${esc(p.name)} now: ${p.stock ?? 'not tracked'}</small>`;
      $('input', td).focus(); return;
    }
    if (e.target.closest('[data-cancel]')) { renderProducts(); return; }
    if (e.target.closest('[data-del-p]')) {
      const b = e.target.closest('[data-del-p]');
      if (b.dataset.armed) { try { await api('/api/staff/products', { method: 'DELETE', body: { id: tr.dataset.pid } }); toast('Product deleted'); loadCatalog(); } catch (err) { fail(err); } }
      else { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; } }, 4000); }
    }
  });
  $('#prodRows').addEventListener('submit', async e => {
    e.preventDefault(); const [qty, reason] = $$('input', e.target).map(i => i.value);
    try { const p = await api('/api/staff/stock', { method: 'POST', body: { ...stockReq, qty: +qty, reason } }); toast(`${p.name}: ${p.stock} in stock`); loadCatalog(); } catch (err) { fail(err); }
  });
  // ---------- Categories: add, rename, type, order (website + "All" + POS follow this order)
  let catList = [];
  async function loadCats() { try { catList = (await api('/api/staff/categories')).list; } catch {} renderCats(); }
  function renderCats() {
    if (window.__catDrag) return; // never redraw in the middle of a drag (e.g. when a new order refreshes the page)
    const ep = can('edit_prices'), list = catList.length ? catList : Object.entries(catalog?.categories || {}).map(([key, label]) => ({ key, label, kind: kindOf(key), products: (catalog.products || []).filter(p => p.cat === key).length }));
    const fa = document.activeElement; if (fa?.closest?.('#catRows') && fa.matches('input')) return; // don't redraw while typing a name
    const fg = fa?.closest?.('#catRows [data-ck]')?.dataset.ck; // keep keyboard focus on the moved row's ⠿
    $('#catRows').classList.toggle('can-drag', ep);
    $('#catRows').innerHTML = list.map((c, i) => `<li data-ck="${esc(c.key)}">${ep ? `<button type="button" class="cat-grip" data-grip aria-label="Drag to move ${esc(c.label)} (or use the arrow keys)" title="Drag to move">⠿</button>` : ''}<span class="cat-n">${i + 1}</span>
      ${ep ? `<input class="cell" data-cl value="${esc(c.label)}" maxlength="40" aria-label="Category name">` : `<b>${esc(c.label)}</b>`}
      ${ep ? `<select class="cell" data-ckind aria-label="Type">${[['drink', 'Drink'], ['food', 'Food'], ['plain', 'Other']].map(([k, v]) => `<option value="${k}" ${c.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select>` : `<span class="hint">${c.kind}</span>`}
      ${c.kind === 'drink' ? (ep ? `<label class="cat-oz"><input class="cell num sm" data-coz type="number" min="4" max="40" step="1" value="${c.oz ?? ''}" placeholder="—" aria-label="Size in oz"> oz</label><select class="cell sm" data-cserve aria-label="Dine-in serving"><option value="glass" ${c.serve === 'glass' ? 'selected' : ''}>🥛 Glass</option><option value="cup" ${c.serve === 'cup' ? 'selected' : ''}>🥤 Cup</option></select>` : `<span class="hint">${c.oz ? c.oz + ' oz' : ''} · ${c.serve === 'glass' ? 'glass' : 'cup'}</span>`) : '<span></span><span></span>'}
      <span class="hint cat-count">${c.products} product${c.products === 1 ? '' : 's'}</span>
      ${ep ? `<span class="cat-btns"><button type="button" class="linkbtn bad" data-cdel ${c.products ? 'disabled title="Move or delete its products first"' : ''}>Delete</button></span>` : ''}</li>`).join('');
    if (fg && fa?.matches?.('[data-grip]')) $('#catRows').querySelector(`[data-ck="${CSS.escape(fg)}"] [data-grip]`)?.focus();
  }
  const saveCats = async (list, msg) => { try { catList = (await api('/api/staff/categories', { method: 'PUT', body: { list } })).list; renderCats(); toast(msg); loadCatalog(); } catch (err) { fail(err); loadCats(); } };
  const curList = () => catList.map(c => ({ key: c.key, label: c.label, kind: c.kind, oz: c.oz ?? null, serve: c.serve }));
  $('#catRows').addEventListener('click', e => {
    const li = e.target.closest('[data-ck]'); if (!li) return; const i = catList.findIndex(c => c.key === li.dataset.ck);
    const mv = e.target.closest('[data-cmv]');
    if (mv) { const j = i + +mv.dataset.cmv, l = curList(); if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; return saveCats(l, `Moved ${catList[i].label} ${+mv.dataset.cmv < 0 ? 'up' : 'down'}`); }
    if (e.target.closest('[data-cdel]')) {
      if (!confirm(`Delete the category "${catList[i].label}"?`)) return;
      api('/api/staff/categories', { method: 'DELETE', body: { key: li.dataset.ck } }).then(r => { catList = r.list; toast('Category deleted'); loadCatalog(); }).catch(err => fail(err));
    }
  });
  // Drag and drop: grab ⠿ and move the row; the new order saves when you let go. (Pointer events work with a mouse,
  // a finger or a pen. Keyboard: focus ⠿ and press ↑ / ↓.)
  let drag = null;
  const rowsBox = $('#catRows');
  rowsBox.addEventListener('pointerdown', e => {
    const g = e.target.closest('[data-grip]'); if (!g || e.button > 0) return;
    e.preventDefault();
    const li = g.closest('li'), r = li.getBoundingClientRect();
    window.__catDrag = drag = { li, id: e.pointerId, dy: e.clientY - r.top, start: [...rowsBox.children].indexOf(li), ph: document.createElement('li') };
    drag.ph.className = 'cat-ph'; drag.ph.style.height = r.height + 'px';
    li.after(drag.ph);
    Object.assign(li.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', zIndex: 50 });
    li.classList.add('dragging'); rowsBox.classList.add('is-dragging');
    try { g.setPointerCapture(e.pointerId); } catch {} // keeps the drag going if the finger leaves the handle
  });
  rowsBox.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    drag.li.style.top = (e.clientY - drag.dy) + 'px';
    // put the gap before the first row whose middle is below the finger
    const others = [...rowsBox.children].filter(x => x !== drag.li && x !== drag.ph);
    const before = others.find(x => { const b = x.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (before) { if (drag.ph.nextSibling !== before) rowsBox.insertBefore(drag.ph, before); } else if (rowsBox.lastElementChild !== drag.ph) rowsBox.append(drag.ph);
    // scroll the page when dragging near the top or bottom edge
    if (e.clientY < 70) window.scrollBy(0, -12); else if (e.clientY > innerHeight - 70) window.scrollBy(0, 12);
  });
  const endDrag = (e, cancel) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const { li, ph, start } = drag; drag = window.__catDrag = null;
    ph.replaceWith(li); li.removeAttribute('style'); li.classList.remove('dragging'); rowsBox.classList.remove('is-dragging');
    const keys = [...rowsBox.children].map(x => x.dataset.ck), end = keys.indexOf(li.dataset.ck);
    if (cancel || end === start) return renderCats();
    const by = Object.fromEntries(curList().map(c => [c.key, c]));
    saveCats(keys.map(k => by[k]), `Moved ${by[li.dataset.ck].label} to place ${end + 1}`);
  };
  rowsBox.addEventListener('pointerup', e => endDrag(e));
  rowsBox.addEventListener('pointercancel', e => endDrag(e, true));
  rowsBox.addEventListener('keydown', e => {
    const g = e.target.closest('[data-grip]'); if (!g || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const l = curList(), i = l.findIndex(c => c.key === g.closest('li').dataset.ck), j = i + (e.key === 'ArrowUp' ? -1 : 1);
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    saveCats(l, `Moved ${l[j].label} to place ${j + 1}`).then(() => rowsBox.querySelector(`[data-ck="${CSS.escape(l[j].key)}"] [data-grip]`)?.focus());
  });
  $('#catRows').addEventListener('change', e => {
    const li = e.target.closest('[data-ck]'); if (!li) return; const l = curList(), c = l.find(x => x.key === li.dataset.ck);
    if (e.target.matches('[data-cl]')) { const v = e.target.value.trim(); if (!v || v === c.label) { e.target.value = c.label; return; } c.label = v; saveCats(l, `Renamed to ${v}`); }
    if (e.target.matches('[data-ckind]')) { c.kind = e.target.value; saveCats(l, `${c.label}: type changed`); }
    if (e.target.matches('[data-coz]')) { c.oz = e.target.value === '' ? null : +e.target.value; saveCats(l, `${c.label}: ${c.oz ? c.oz + ' oz' : 'no size'}`); }
    if (e.target.matches('[data-cserve]')) { c.serve = e.target.value; saveCats(l, `${c.label}: dine-in in ${c.serve === 'glass' ? 'glassware' : 'a cup'}`); }
  });
  $('#catAddForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { const r = await api('/api/staff/categories', { method: 'POST', body: { label: $('#caName').value, kind: $('#caKind').value } }); catList = r.list; e.target.reset(); toast(`${catList[0].label} added at the top. Use ↑ ↓ to move it.`); loadCatalog(); } catch (err) { fail(err); }
  });
  $('#catsBox').addEventListener('toggle', () => { if ($('#catsBox').open) loadCats(); });
  function toggleNewCat() { const on = $('#npCat').value === '__new'; $$('.np-new').forEach(x => { x.hidden = !on; }); if (on) $('#npNewCat').focus(); }
  $('#npCat').addEventListener('change', toggleNewCat);
  $('#addProdForm').addEventListener('submit', async e => {
    e.preventDefault();
    let catKey = $('#npCat').value; const isNew = catKey === '__new';
    if (isNew) { // make the category first, then the product in it
      try { const r = await api('/api/staff/categories', { method: 'POST', body: { label: $('#npNewCat').value, kind: $('#npNewKind').value } }); catList = r.list; catKey = r.list[0].key; }
      catch (err) { return fail(err); }
    }
    try { const p = await api('/api/staff/products', { method: 'POST', body: { name: $('#npName').value, cat: catKey, price: $('#npPrice').value === '' ? null : $('#npPrice').value, ...(catalog.seesCost ? { cost: $('#npCost').value === '' ? null : $('#npCost').value } : {}) } }); e.target.reset(); toast(`${p.name} added${isNew ? ' in your new category' : ''}`); await loadCatalog(); if (CAT[catKey]) $('#npCat').value = catKey; toggleNewCat(); } catch (err) { fail(err); }
  });
  $('#addonRows').addEventListener('change', async e => {
    const tr = e.target.closest('[data-aid]'), f = e.target.dataset.af; if (!tr || !f) return;
    try { await api('/api/staff/addons', { method: 'PUT', body: { id: tr.dataset.aid, [f]: f === 'active' ? e.target.checked : f === 'cost' && e.target.value === '' ? null : e.target.value } }); toast('Saved'); loadCatalog(); } catch (err) { fail(err); loadCatalog(); }
  });
  $('#addonRows').addEventListener('click', async e => {
    const b = e.target.closest('[data-del-a]'); if (!b) return;
    const id = b.closest('[data-aid]').dataset.aid;
    if (b.dataset.armed) { try { await api('/api/staff/addons', { method: 'DELETE', body: { id } }); toast('Add-on deleted'); loadCatalog(); } catch (err) { fail(err); } }
    else { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; } }, 4000); }
  });
  $('#addAddonForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { const a = await api('/api/staff/addons', { method: 'POST', body: { name: $('#naName').value, grp: $('#naGrp').value, price: $('#naPrice').value } }); e.target.reset(); toast(`${a.name} added`); loadCatalog(); } catch (err) { fail(err); }
  });

  // ===================================================================== DASHBOARD (sales performance)
  let dash = null, gran = 'daily';
  const fmtKey = (k, g, long) => {
    if (g === 'monthly') return new Date(k + '-01T00:00:00').toLocaleDateString([], { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit' });
    const d = new Date(k + 'T00:00:00');
    if (g === 'weekly') return (long ? 'Week of ' : '') + d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return d.toLocaleDateString([], long ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });
  };
  async function loadDashboard() { try { dash = await api('/api/staff/dashboard'); renderDashboard(); seeAchievements(dash.achievements, true); } catch (e) { fail(e); } loadRegulars(); }
  async function loadRegulars() {
    let d; try { d = await api('/api/staff/loyalty'); } catch { return; }
    $('#regularsBox').hidden = !d.config.enabled && !d.regulars.length;
    $('#regCount').textContent = d.regulars.length ? `${d.regulars.length} card${d.regulars.length === 1 ? '' : 's'}` : '';
    $('#regRows').innerHTML = d.regulars.slice(0, 30).map(r => `<tr><td>${esc(r.name || '—')}</td><td class="mono">${esc(r.phone)}</td><td class="num"><b>${r.stamps}</b>${r.stamps >= d.config.needed ? ' 🎉' : ''}</td><td class="num">${r.visits}</td><td class="num">${r.rewards}</td><td class="num">${money(r.spentCents)}</td><td class="when">${r.lastAt ? fmtDT(r.lastAt) : '—'}</td></tr>`).join('')
      || '<tr><td colspan="7" class="hint">No stamp cards yet. They appear when customers give their number.</td></tr>';
  }
  function renderDashboard() {
    const d = dash, P = d.periods, hp = !!d.hideProfit;
    $('#dashNote').textContent = `Updated ${fmtTime(Date.now())}${hp ? '' : ' · profit = net sales − cost of goods − expenses'}`;
    $('#achList').innerHTML = d.achievements.map(a => `<div class="ach ${a.kind}"><span class="ach-ico">${a.kind === 'record' ? '🏆' : a.kind === 'growth' ? '📈' : '🎉'}</span><div><b>${esc(a.title)}</b><p>${esc(a.text)}</p></div></div>`).join('');
    const card = (title, cur, prev, prevLabel) => {
      const ch = prev && prev.netSalesCents > 0 ? Math.round(((cur.netSalesCents - prev.netSalesCents) / prev.netSalesCents) * 1000) / 10 : null;
      return `<div class="pcard"><span class="pc-t">${title}</span><b class="pc-v">${money(cur.netSalesCents)}</b>
        <span class="pc-ch ${ch == null ? '' : ch >= 0 ? 'up' : 'down'}">${ch == null ? 'no comparison yet' : `${ch >= 0 ? '▲' : '▼'} ${Math.abs(ch)}% vs ${prevLabel}`}</span>
        <dl><dt>Orders</dt><dd>${cur.orders}</dd>${hp ? '' : `<dt>Gross profit</dt><dd>${money(cur.grossProfitCents)}</dd><dt>Net profit</dt><dd class="${cur.netProfitCents < 0 ? 'bad' : ''}">${money(cur.netProfitCents)}</dd>`}</dl></div>`;
    };
    $('#periodCards').innerHTML = card('Today', P.today, P.yesterday, 'yesterday') + card('This week', P.week, P.lastWeekSamePoint, 'same point last week') + card('This month', P.month, P.lastMonthSamePoint, 'same point last month') + card('Last month', P.lastMonth, null, '');
    const R = d.records;
    const rec = (title, r, g) => {
      const best = r.best, cur = r.current.cents, share = best && best.cents ? Math.min(100, Math.round((cur / best.cents) * 100)) : 100;
      const beat = best && cur > best.cents;
      return `<div class="rcard ${beat ? 'beat' : ''}"><span class="pc-t">${title}</span><b>${best ? money(Math.max(best.cents, cur)) : money(cur)}</b>
        <small>${beat ? 'New record this ' + (g === 'daily' ? 'day' : g === 'weekly' ? 'week' : 'month') + '!' : best ? `${fmtKey(best.key, g, true)}` : 'First records'}</small>
        <div class="hbar-track"><div class="hbar-fill" style="width:${share}%"></div></div><small>${beat ? `Previous best ${money(best.cents)}` : `Now: ${money(cur)} · ${share}% of the record`}</small></div>`;
    };
    $('#records').innerHTML = rec('Best day', R.day, 'daily') + rec('Best week', R.week, 'weekly') + rec('Best month', R.month, 'monthly');
    $('#topHead').innerHTML = `<tr><th>#</th><th>Product</th><th class="num">Sold</th><th class="num">Revenue</th>${hp ? '' : '<th class="num">Profit</th><th class="num">Margin</th>'}</tr>`;
    $('#topRows').innerHTML = d.topProducts.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td class="num">${p.qty}</td><td class="num">${money(p.revenueCents)}</td>${hp ? '' : `<td class="num">${p.profitCents == null ? '<small class="hint">cost missing</small>' : money(p.profitCents)}</td><td class="num">${p.marginPct == null ? '—' : p.marginPct + '%'}</td>`}</tr>`).join('') || '<tr><td colspan="6" class="hint">No sales this month yet.</td></tr>';
    drawChart();
  }
  $$('[data-gran]').forEach(b => b.onclick = () => { gran = b.dataset.gran; $$('[data-gran]').forEach(x => x.setAttribute('aria-pressed', x === b)); drawChart(); });
  function niceMax(v) { if (v <= 0) return 100; const p = Math.pow(10, Math.floor(Math.log10(v))); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; }
  function drawChart() {
    if (!dash) return;
    const s = dash.series[gran], el = $('#chart');
    $('#chartTitle').textContent = { daily: 'Net sales per day · last 30 days', weekly: 'Net sales per week · last 12 weeks', monthly: 'Net sales per month · last 12 months' }[gran];
    const W = Math.max(280, el.clientWidth), H = el.clientHeight || 260, pad = { l: 64, r: 8, t: 18, b: 28 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const maxV = Math.max(...s.map(x => x.salesCents), 0), max = niceMax(maxV), recIdx = maxV > 0 ? s.findIndex(x => x.salesCents === maxV) : -1;
    const step = iw / s.length, bw = Math.max(2, Math.min(40, step - 2)), y = v => pad.t + ih - (v / max) * ih;
    const ticks = [0, .25, .5, .75, 1].map(f => f * max), every = Math.ceil(s.length / Math.max(1, Math.floor(iw / 58)));
    let g = `<g class="grid">${ticks.map(v => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g><g class="axis">${ticks.map(v => `<text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end">${money(v).replace('.00', '')}</text>`).join('')}`;
    g += s.map((d, i) => i % every && i !== s.length - 1 ? '' : `<text x="${pad.l + step * i + step / 2}" y="${H - 8}" text-anchor="middle">${fmtKey(d.key, gran)}</text>`).join('') + '</g>';
    g += s.map((d, i) => {
      const x = pad.l + step * i + (step - bw) / 2, top = y(d.salesCents), hh = pad.t + ih - top, r = Math.min(4, bw / 2, hh);
      const cls = i === recIdx ? 'bar rec' : i === s.length - 1 ? 'bar cur' : 'bar';
      const bar = hh <= 0 ? '' : `<path class="${cls}" d="M${x} ${pad.t + ih} V${top + r} Q${x} ${top} ${x + r} ${top} H${x + bw - r} Q${x + bw} ${top} ${x + bw} ${top + r} V${pad.t + ih} Z"/>`;
      const star = i === recIdx ? `<text class="rec-star" x="${x + bw / 2}" y="${top - 4}" text-anchor="middle">★</text>` : '';
      return `<rect class="hit" x="${pad.l + step * i}" y="${pad.t}" width="${step}" height="${ih}" data-i="${i}"/>${bar}${star}`;
    }).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc($('#chartTitle').textContent)}">${g}</svg>`;
    $('#seriesTable').innerHTML = `<thead><tr><th>${gran === 'daily' ? 'Day' : gran === 'weekly' ? 'Week' : 'Month'}</th><th class="num">Orders</th><th class="num">Net sales</th>${dash.hideProfit ? '' : '<th class="num">Gross profit</th><th class="num">Net profit</th>'}</tr></thead><tbody>` +
      s.map(d => `<tr><td>${fmtKey(d.key, gran, true)}</td><td class="num">${d.orders}</td><td class="num">${money(d.salesCents)}</td>${dash.hideProfit ? '' : `<td class="num">${money(d.grossProfitCents)}</td><td class="num">${money(d.netProfitCents)}</td>`}</tr>`).join('') + '</tbody>';
  }
  const tip = $('#tip');
  $('#chart').addEventListener('pointermove', e => {
    const hh = e.target.closest('.hit'); if (!hh || !dash) { tip.hidden = true; return; }
    const s = dash.series[gran], i = +hh.dataset.i, d = s[i], prev = s[i - 1];
    const ch = prev && prev.salesCents > 0 ? Math.round(((d.salesCents - prev.salesCents) / prev.salesCents) * 100) : null;
    tip.innerHTML = `${fmtKey(d.key, gran, true)}<br><b>${money(d.salesCents)}</b> · ${d.orders} order${d.orders === 1 ? '' : 's'}${dash.hideProfit ? '' : `<br>Gross profit ${money(d.grossProfitCents)}`}${ch == null ? '' : `<br>${ch >= 0 ? '▲' : '▼'} ${Math.abs(ch)}% vs previous`}`;
    tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; tip.hidden = false;
  });
  $('#chart').addEventListener('pointerleave', () => { tip.hidden = true; });
  let rT; window.addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(() => { if (dash && !$('#view-sales').hidden) drawChart(); }, 150); });

  // Achievements: shown on the Dashboard; new ones pop up anywhere for staff who can see sales.
  const seenAch = () => ls.get('dd-ach-' + (me?.user.id || ''), []);
  function seeAchievements(list, onDashboard) {
    const seen = new Set(seenAch()), fresh = list.filter(a => !seen.has(a.id));
    $('#achBadge').hidden = !fresh.length || onDashboard;
    if (fresh.length && !onDashboard) { toast(`🏆 ${fresh[0].title}`); chime(true); }
    if (onDashboard) ls.set('dd-ach-' + me.user.id, [...seen, ...list.map(a => a.id)].slice(-200));
  }
  async function checkMilestones() {
    if (!can('sales') || document.hidden || resting || !shopAwake()) return;
    try { const d = await api('/api/staff/dashboard?lite=1'); seeAchievements(d.achievements, !$('#view-sales').hidden); } catch {}
  }
  setInterval(checkMilestones, 60000);

  // ---------- breakdown for a date range ----------
  let range = '7d', report = null;
  $$('[data-range]').forEach(b => b.onclick = () => { range = b.dataset.range; $$('[data-range]').forEach(x => x.setAttribute('aria-pressed', x === b)); loadReport(); });
  async function loadReport() { try { report = await api('/api/staff/report?range=' + range); renderReport(); } catch (e) { fail(e); } }
  function renderReport() {
    const t = report.totals;
    $('#kpis').innerHTML = [[money(t.grossCents), 'Gross'], [money(t.discountCents), 'Discounts'], [money(t.salesCents), 'Net sales'], [t.orders, 'Orders'], [money(t.avgCents), 'Average order'], [t.items, 'Items sold'],
      ...(report.upsell?.items ? [[money(report.upsell.salesCents), `From cart suggestions · ${report.upsell.items} item${report.upsell.items === 1 ? '' : 's'}`]] : []),
      [money(report.cashIn), 'Cash in'], [money(report.cashOut), 'Cash out'], [report.voids.n ? `${report.voids.n} · ${money(report.voids.cents)}` : '0', 'Voids / refunds']]
      .map(([v, k]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');
    const hbars = (rows, label, value, sub) => {
      if (!rows.length) return '<p class="hint">Nothing in this period yet.</p>';
      const max = Math.max(...rows.map(value)) || 1;
      return rows.map(r => `<div class="hbar"><div class="hbar-top"><b>${esc(label(r))}</b><span>${sub(r)}</span></div><div class="hbar-track"><div class="hbar-fill" style="width:${(value(r) / max) * 100}%"></div></div></div>`).join('');
    };
    $('#byMethod').innerHTML = hbars(report.byMethod, r => PAY[r.method] || r.method, r => r.salesCents, r => money(r.salesCents));
    $('#bySource').innerHTML = hbars(report.bySource.filter(r => r.orders), r => r.source === 'pos' ? 'POS (in store)' : 'Online orders', r => r.salesCents, r => `${money(r.salesCents)} · ${r.orders} order${r.orders === 1 ? '' : 's'}`);
    $('#byStaff').innerHTML = hbars(report.byStaff, r => r.name, r => r.salesCents, r => `${money(r.salesCents)} · ${r.orders}`);
    $('#topAddons').innerHTML = hbars(report.topAddons, r => r.name.replace(/^\+ /, ''), r => r.qty, r => `${r.qty} · ${money(r.salesCents)}`);
    $('#topItems').innerHTML = hbars(report.topItems, r => r.name, r => r.qty, r => `${r.qty} sold · ${money(r.salesCents)}`);
  }
  const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  // ---------------------------------------------------------------- Reports & downloads (Dashboard)
  const repR = rangeBox($('#repRange'), () => { repLinks(); loadRep(); }, 'month');
  function repLinks() {
    const q = repR.qs();
    $$('#repBox [data-rk]').forEach(a => { a.href = `/api/staff/reports?kind=${a.dataset.rk}&${q}&format=${a.dataset.fmt}${a.dataset.fmt === 'pdf' ? '&inline=1' : ''}`; });
    $$('#repBox [data-ex]').forEach(a => { a.href = `/api/staff/export?${q}&type=${a.dataset.ex}`; });
  }
  repLinks();
  let repSeq = 0;
  async function loadRep() {
    if (!me || !can('sales')) return;
    const n = ++repSeq; $('#repView').innerHTML = '<p class="hint">Loading…</p>';
    try { const d = await api(`/api/staff/reports?kind=summary&${repR.qs()}`); if (n === repSeq) renderRep(d); } catch (err) { $('#repView').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  const bars = (rows, label, value, sub) => {
    if (!rows.length) return '<p class="hint">Nothing in these dates.</p>';
    const max = Math.max(...rows.map(value)) || 1;
    return rows.map(r => `<div class="hbar"><div class="hbar-top"><b>${esc(label(r))}</b><span>${sub(r)}</span></div><div class="hbar-track"><div class="hbar-fill" style="width:${(value(r) / max) * 100}%"></div></div></div>`).join('');
  };
  const shortDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
  function renderRep(S) {
    const T = S.totals, hr = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
    const maxDay = Math.max(...S.byDay.map(d => d.netCents)) || 1;
    $('#repView').innerHTML = `<h3 class="rep-title">${esc(S.range.label)}</h3>
      <div class="stats tiles">${[[money(T.netCents), 'Net sales'], [T.orders, 'Orders'], [T.items, 'Items sold'], [money(T.avgCents), 'Average order'], [money(T.avgPerDayCents), 'Average per day'],
        [money(T.discountCents), 'Discounts'], [T.bestDay ? `${money(T.bestDay.netCents)}` : '—', T.bestDay ? `Best day · ${aDate(T.bestDay.date)}` : 'Best day'], [T.voids.n ? `${T.voids.n} · ${money(T.voids.cents)}` : '0', 'Voids / refunds']]
        .map(([v, k]) => `<div class="stat"><b>${v}</b><span>${esc(k)}</span></div>`).join('')}</div>
      <div class="rep-grid">
        <div class="box"><h4>By day</h4><div class="table-wrap rep-days"><table class="otable"><thead><tr><th>Date</th><th class="num">Orders</th><th class="num">Net sales</th><th></th></tr></thead><tbody>
          ${S.byDay.map(d => `<tr class="${d.orders ? '' : 'muted'}"><td>${shortDate(d.date)}</td><td class="num">${d.orders}</td><td class="num">${money(d.netCents)}</td><td class="rep-bar"><i style="width:${(d.netCents / maxDay) * 100}%"></i></td></tr>`).join('')}
          </tbody><tfoot><tr><td><b>Total</b></td><td class="num"><b>${T.orders}</b></td><td class="num"><b>${money(T.netCents)}</b></td><td></td></tr></tfoot></table></div></div>
        <div class="box"><h4>By category</h4>${bars(S.byCategory, c => c.label, c => c.salesCents, c => `${money(c.salesCents)} · ${c.sharePct}%`)}
          <h4 style="margin-top:18px">By payment</h4>${bars(S.byMethod, m => m.label, m => m.cents, m => `${money(m.cents)} · ${m.orders}`)}</div>
        <div class="box"><h4>Best sellers</h4>${bars(S.byProduct.slice(0, 12), p => p.name, p => p.qty, p => `${p.qty} sold · ${money(p.salesCents)}`)}</div>
        <div class="box"><h4>Busiest hours</h4>${bars(S.byHour, h => hr(h.hour), h => h.orders, h => `${h.orders} · ${money(h.netCents)}`)}
          <h4 style="margin-top:18px">By weekday <small class="hint">(average per day)</small></h4>${bars(S.byWeekday.filter(w => w.days), w => w.day, w => w.avgCents, w => money(w.avgCents))}</div>
        <div class="box"><h4>Order type</h4>${bars(S.byType, t => t.type, t => t.netCents, t => `${money(t.netCents)} · ${t.orders}`)}
          <h4 style="margin-top:18px">By staff</h4>${bars(S.byStaff, s => s.name, s => s.netCents, s => `${money(s.netCents)} · ${s.orders}`)}</div>
      </div>`;
  }

  // ===================================================================== FINANCE (costing & liquidation)
  let fin = null;
  $('#finMonth').value = thisMonth();
  const shiftMonth = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  // ---- expenses & inventory report (Finance)
  const exrR = rangeBox($('#exrRange'), () => loadExr(), 'month');
  let exrSeq = 0;
  async function loadExr() {
    if (!me || !can('finance')) return;
    const q = exrR.qs(), n = ++exrSeq;
    $('#exrXlsx').href = `/api/staff/reports?kind=expenses&${q}&format=xlsx`; $('#exrPdf').href = `/api/staff/reports?kind=expenses&${q}&format=pdf&inline=1`;
    try {
      const E = await api(`/api/staff/reports?kind=expenses&${q}`); if (n !== exrSeq) return;
      const T = E.totals, max = Math.max(...E.byCategory.map(c => c.totalCents)) || 1;
      $('#exrView').innerHTML = `<div class="stats tiles">${[[money(T.allCents), 'Total spent'], [money(T.businessCents), 'Business'], [money(T.personalCents), 'Personal'], [money(T.cashOutCents), 'Cash out'], [money(T.purchasesCents), 'Stock purchases'], [T.entries, 'Entries']]
        .map(([v, k]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('')}</div>
        <div class="exr-cats">${E.byCategory.map(c => `<div class="hbar"><div class="hbar-top"><b>${esc(c.label)}${c.group === 'personal' ? ' <small class="hint">(not a business cost)</small>' : ''}</b><span>${money(c.totalCents)}${c.cashOutCents ? ` <small class="hint">(${money(c.cashOutCents)} cash out)</small>` : ''}</span></div><div class="hbar-track"><div class="hbar-fill ${c.group === 'personal' ? 'personal' : ''}" style="width:${(c.totalCents / max) * 100}%"></div></div></div>`).join('') || '<p class="hint">Nothing spent on these dates.</p>'}</div>
        <p class="hint">${E.supplyMoves.length} supply and ${E.productMoves.length} product stock changes on these dates (in the download).</p>`;
    } catch (err) { $('#exrView').innerHTML = `<p class="note err">${esc(err.message)}</p>`; }
  }
  $('#finPrev').onclick = () => { $('#finMonth').value = shiftMonth($('#finMonth').value, -1); loadFinance(); };
  $('#finNext').onclick = () => { $('#finMonth').value = shiftMonth($('#finMonth').value, 1); loadFinance(); };
  $('#finMonth').addEventListener('change', loadFinance);
  async function loadFinance() {
    const m = $('#finMonth').value || thisMonth();
    $$('[data-fx]').forEach(a => { a.href = `/api/staff/export?month=${m}&type=${a.dataset.fx}`; });
    try { fin = await api('/api/staff/liquidation?month=' + m); renderFinance(); } catch (e) { fail(e); }
  }
  function statementHtml(L, print) {
    const S = L.summary, line = (k, v, cls = '') => `<div class="st-row ${cls}"><span>${k}</span><span>${v}</span></div>`;
    const ops = L.breakdown.filter(c => c.group === 'operating'), pur = L.breakdown.filter(c => c.group === 'purchase');
    const monthName = new Date(L.month + '-01T00:00:00').toLocaleDateString([], { month: 'long', year: 'numeric' });
    return `<h3>${print ? "Demetria's Diner · " : ''}Liquidation · ${monthName}</h3>
      <h4>Sales</h4>${line('Gross sales (items + delivery fees)', money(S.grossSalesCents))}${line('Less discounts', '−' + money(S.discountCents))}${line('Net sales', money(S.netSalesCents), 'tot')}${line('Orders', S.orders, 'mut')}
      <h4>Cost of goods sold</h4>${line('From product costs', money(L.cogs.autoCents))}${line('Adjustments (spoilage, waste)', money(L.cogs.adjustmentCents))}${line('Total cost of goods', '−' + money(S.cogsCents), 'tot')}
      ${line('Gross profit', money(S.grossProfitCents), 'big')}${line('Gross margin', S.grossMarginPct == null ? '—' : S.grossMarginPct + '%', 'mut')}
      <h4>Operating expenses</h4>${ops.map(c => line(c.label + (c.drawerCents ? ` <small>(incl. ${money(c.drawerCents)} from drawer)</small>` : ''), money(c.totalCents), c.totalCents ? '' : 'mut')).join('')}${line('Total operating expenses', '−' + money(S.operatingCents), 'tot')}
      ${line('Net profit', money(S.netProfitCents), 'big ' + (S.netProfitCents < 0 ? 'neg' : 'pos'))}
      <h4>Purchases <small>(money spent on stock, already counted through cost of goods)</small></h4>${pur.map(c => line(c.label + (c.drawerCents ? ` <small>(incl. ${money(c.drawerCents)} from drawer)</small>` : ''), money(c.totalCents), c.totalCents ? '' : 'mut')).join('')}${line('Total purchases', money(S.purchasesCents), 'tot')}
      <h4>Cash view</h4>${line('Net sales − all money spent (purchases + operating)', money(S.cashProfitCents), 'tot ' + (S.cashProfitCents < 0 ? 'neg' : ''))}
      ${S.personalCents ? line('Personal expenses <small>(owner; not a business cost, not in profit)</small>', money(S.personalCents), 'mut') : ''}
      ${line(`vs ${new Date(L.previous.month + '-01T00:00:00').toLocaleDateString([], { month: 'long' })}`, `Net sales ${pct(L.changes.netSales)} · Net profit ${pct(L.changes.netProfit)}`, 'mut')}`;
  }
  function renderFinance() {
    const L = fin, S = L.summary;
    $('#finCoverage').innerHTML = S.costCoveragePct < 100 ? `⚠ Only <b>${S.costCoveragePct}%</b> of item sales this month have a cost set, so cost of goods and profit are <b>lower than real</b>. Set the missing costs in <a href="#products">Products</a> (use “Missing cost only”).` : 'All sold items this month have a cost set ✓';
    const c = (t, v, sub, cls = '') => `<div class="pcard ${cls}"><span class="pc-t">${t}</span><b class="pc-v">${v}</b><span class="pc-ch">${sub}</span></div>`;
    $('#finCards').innerHTML = c('Net sales', money(S.netSalesCents), `${pct(L.changes.netSales)} vs last month`) + c('Cost of goods', money(S.cogsCents), S.netSalesCents ? `${Math.round((S.cogsCents / S.netSalesCents) * 100)}% of sales` : '—')
      + c('Gross profit', money(S.grossProfitCents), S.grossMarginPct == null ? '—' : `${S.grossMarginPct}% margin`) + c('Expenses', money(S.operatingCents), `+ ${money(S.purchasesCents)} purchases`)
      + c('Net profit', money(S.netProfitCents), `${pct(L.changes.netProfit)} vs last month`, S.netProfitCents < 0 ? 'neg' : 'pos');
    $('#finStatement').innerHTML = statementHtml(L);
    if (!$('#exCat').options.length) $('#exCat').innerHTML = Object.entries(L.categories).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    if (!$('#exDate').value) $('#exDate').value = cafeDate(new Date(), 4); // business date (4 AM → 4 AM)
    $('#expCount').textContent = `${L.expenses.length} entr${L.expenses.length === 1 ? 'y' : 'ies'} · ${money(L.expenses.reduce((a, e) => a + e.cents, 0))}`;
    $('#expRows').innerHTML = L.expenses.map(e => `<tr><td class="when">${e.date}</td><td>${esc(e.label)}</td><td>${esc(e.description)}${e.reference ? ` <small class="hint">#${esc(e.reference)}</small>` : ''}</td><td class="num">${money(e.cents)}</td>
      <td>${e.source === 'drawer' ? '<span class="pill making">Shift cash out</span>' : 'Recorded'}</td><td>${esc(e.staffName || '')}</td>
      <td>${e.source === 'recorded' ? `<button type="button" class="linkbtn bad" data-del-exp="${esc(e.id)}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="hint">No expenses recorded this month.</td></tr>';
    $('#profRows').innerHTML = L.products.map(p => `<tr><td>${esc(p.name)}</td><td class="num">${p.qty}</td><td class="num">${money(p.revenueCents)}</td><td class="num">${p.cogsCents == null ? '<small class="hint">cost missing</small>' : money(p.cogsCents)}</td>
      <td class="num">${p.profitCents == null ? '—' : money(p.profitCents)}</td><td class="num ${p.marginPct != null && p.marginPct < 50 ? 'warn-t' : ''}">${p.marginPct == null ? '—' : p.marginPct + '%'}</td></tr>`).join('') || '<tr><td colspan="6" class="hint">No sales this month.</td></tr>';
  }
  $('#expForm').addEventListener('submit', async e => {
    e.preventDefault(); const c = toCents($('#exAmt').value); if (!c || c <= 0) return toast('Enter the amount.');
    try {
      await api('/api/staff/expenses', { method: 'POST', body: { date: $('#exDate').value, category: $('#exCat').value, description: $('#exDesc').value, reference: $('#exRef').value, cents: c } });
      toast(`Expense ${money(c)} recorded`); $('#exAmt').value = ''; $('#exDesc').value = ''; $('#exRef').value = '';
      const m = $('#exDate').value.slice(0, 7); if (m !== $('#finMonth').value) $('#finMonth').value = m; loadFinance();
    } catch (err) { fail(err); }
  });
  $('#expRows').addEventListener('click', async e => {
    const b = e.target.closest('[data-del-exp]'); if (!b) return;
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; } }, 4000); return; }
    try { await api('/api/staff/expenses', { method: 'DELETE', body: { id: b.dataset.delExp } }); toast('Expense deleted'); loadFinance(); } catch (err) { fail(err); }
  });
  $('#finPrint').onclick = () => { if (!fin) return; $('#finReport').innerHTML = statementHtml(fin, true); $('#finDlg').showModal(); };
  $('#finDlgClose').onclick = () => $('#finDlg').close();
  $('#finDlgPrint').onclick = () => printDialog($('#finDlg'));

  // ===================================================================== SETTINGS
  let qrmDraft = null, qrDraft = null, setMapObj = null, storeMk = null, storePin = null, tiersDraft = null;
  function renderSettings() {
    if (!settings || $('#view-settings').hidden) return;
    renderLocs();
    $('#acceptToggle').checked = settings.accepting;
    $('#payOnlineToggle').checked = settings.payOnline;
    $('#payCounterToggle').checked = settings.payCounter;
    const q = settings.qr || {};
    $('#qrToggle').checked = !!q.enabled;
    if (!qrDraft) { $('#qrNameIn').value = q.name || ''; $('#qrNumIn').value = q.number || ''; }
    const img = qrDraft || q.image;
    $('#qrPreview').hidden = !img; $('#qrEmpty').hidden = !!img; if (img) $('#qrPreview').src = img; $('#qrRemove').hidden = !q.image;
    const m = q.maya || {};
    if (!qrmDraft && document.activeElement?.closest?.('.qr-box') == null) { $('#qrmNameIn').value = m.name || ''; $('#qrmNumIn').value = m.number || ''; }
    const mimg = qrmDraft || m.image;
    $('#qrmPreview').hidden = !mimg; $('#qrmEmpty').hidden = !!mimg; if (mimg) $('#qrmPreview').src = mimg; $('#qrmRemove').hidden = !m.image;
    const i = settings.integration || {};
    $('#pmStatus').innerHTML = `<dt>API key</dt><dd class="${i.paymongo ? 'ok' : ''}">${i.paymongo ? `Connected · ${i.mode === 'live' ? 'LIVE' : 'Test mode'}` : 'Not used'}</dd><dt>Webhook</dt><dd>${i.webhook ? 'Configured' : 'Not set'}</dd>`;
    $('#whUrl').textContent = location.origin + '/api/payments/webhook';
    const d = settings.delivery;
    $('#delToggle').checked = !!d.enabled;
    $('#delMax').value = d.maxKm; $('#delMin').value = (d.minOrder || 0) / 100; $('#delEta').value = d.eta || '';
    if (!tiersDraft) tiersDraft = d.tiers.map(t => ({ upToKm: t.upToKm, fee: t.fee / 100 }));
    drawTiers();
    storePin = storePin || (Number.isFinite(d.lat) ? { lat: d.lat, lng: d.lng } : null);
    $('#storePinInfo').textContent = storePin ? `Store pin: ${storePin.lat.toFixed(5)}, ${storePin.lng.toFixed(5)}` : 'No store location yet: tap the map, type the coordinates, or use this device’s location.';
    if (document.activeElement !== $('#storeLat') && document.activeElement !== $('#storeLng')) { $('#storeLat').value = storePin ? storePin.lat.toFixed(6) : ''; $('#storeLng').value = storePin ? storePin.lng.toFixed(6) : ''; }
    const ready = !!storePin;
    $('#delToggle').disabled = !ready && !$('#delToggle').checked;
    renderHours(); renderPromos(); renderSummaryBox(); renderLoyaltyBox(); renderUpsellBox(); renderNewsBox(); renderSeasons();
    initSetMap();
  }
  function drawTiers() {
    $('#tiers').innerHTML = tiersDraft.map((t, i) => `<div class="tier"><span>Up to</span><input type="number" min="0.1" step="0.1" value="${t.upToKm}" data-tk="${i}" aria-label="Kilometers"><span>km →</span><span>₱</span><input type="number" min="0" step="1" value="${t.fee}" data-tf="${i}" aria-label="Fee"><button type="button" class="x sm" data-tx="${i}" aria-label="Remove tier">×</button></div>`).join('');
  }
  $('#tiers').addEventListener('input', e => { const k = e.target.dataset.tk, f = e.target.dataset.tf; if (k != null) tiersDraft[+k].upToKm = +e.target.value; if (f != null) tiersDraft[+f].fee = +e.target.value; });
  $('#tiers').addEventListener('click', e => { const x = e.target.closest('[data-tx]'); if (x && tiersDraft.length > 1) { tiersDraft.splice(+x.dataset.tx, 1); drawTiers(); } });
  $('#addTier').onclick = () => { const last = tiersDraft[tiersDraft.length - 1]; tiersDraft.push({ upToKm: (last?.upToKm || 0) + 2, fee: (last?.fee || 20) + 10 }); drawTiers(); };
  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    return new Promise((resolve, reject) => {
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'; css.integrity = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='; css.crossOrigin = ''; document.head.appendChild(css);
      const js = document.createElement('script'); js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'; js.integrity = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='; js.crossOrigin = ''; js.onload = () => resolve(window.L); js.onerror = reject; document.head.appendChild(js);
    });
  }
  async function initSetMap() {
    try {
      const L = await loadLeaflet();
      const center = storePin || { lat: 8.4822, lng: 124.6472 };
      if (!setMapObj) {
        $('#setMap').innerHTML = '';
        setMapObj = L.map('setMap').setView([center.lat, center.lng], storePin ? 15 : 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(setMapObj);
        setMapObj.on('click', ev => { storePin = { lat: ev.latlng.lat, lng: ev.latlng.lng }; placeStore(); });
      }
      placeStore(); setTimeout(() => setMapObj.invalidateSize(), 80);
    } catch { $('#setMap').innerHTML = '<p class="map-loading">Map could not load. Check the internet connection.</p>'; }
  }
  function setStorePin(lat, lng, note) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { toast('Those coordinates look wrong. Example: 8.48220, 124.64720'); return; }
    storePin = { lat, lng };
    $('#storePinInfo').textContent = `Store pin: ${lat.toFixed(5)}, ${lng.toFixed(5)}${note ? ' · ' + note : ''} (tap “Save delivery settings”)`;
    $('#delToggle').disabled = false;
    if (setMapObj) { placeStore(); setMapObj.setView([lat, lng], 15); }
  }
  const readCoords = () => {
    const raw = $('#storeLat').value.trim();
    if (raw.includes(',')) { const [a, b] = raw.split(',').map(x => parseFloat(x)); $('#storeLat').value = a; $('#storeLng').value = b; }
    const lat = parseFloat($('#storeLat').value), lng = parseFloat($('#storeLng').value);
    if ($('#storeLat').value && $('#storeLng').value) setStorePin(lat, lng);
  };
  $('#storeLat').addEventListener('change', readCoords);
  $('#storeLng').addEventListener('change', readCoords);
  $('#storeHere').onclick = () => {
    if (!navigator.geolocation) return toast('Location is not available on this device.');
    $('#storeHere').disabled = true;
    navigator.geolocation.getCurrentPosition(p => { $('#storeHere').disabled = false; setStorePin(p.coords.latitude, p.coords.longitude, 'from this device'); },
      () => { $('#storeHere').disabled = false; toast('Allow location access in the browser, or type the coordinates.'); }, { enableHighAccuracy: true, timeout: 15000 });
  };
  function placeStore() {
    if (!storePin || !setMapObj) return;
    if (!storeMk) storeMk = window.L.marker([storePin.lat, storePin.lng], { draggable: true }).addTo(setMapObj).on('dragend', () => { const p = storeMk.getLatLng(); storePin = { lat: p.lat, lng: p.lng }; $('#storePinInfo').textContent = `Store pin: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} (not saved yet)`; });
    else storeMk.setLatLng([storePin.lat, storePin.lng]);
    $('#storePinInfo').textContent = `Store pin: ${storePin.lat.toFixed(5)}, ${storePin.lng.toFixed(5)}`;
  }
  // ---- locations (admin): rename, add, remove, admin-only
  let locDraft = null;
  function renderLocs() {
    if (me?.user?.role !== 'admin') return;
    if (!locDraft) locDraft = (settings.locations || []).map(l => ({ ...l }));
    $('#locRows').innerHTML = locDraft.map((l, i) => `<div class="loc-row"><input data-ln="${i}" value="${esc(l.name)}" maxlength="40" aria-label="Location name" placeholder="e.g. Mall kiosk">
      <label class="loc-ro"><input type="checkbox" data-lr="${i}" ${l.restricted ? 'checked' : ''}> Admin-only</label>
      ${l.key === 'store' ? '<small class="hint" title="Online orders use this one">online orders</small>' : `<button class="btn ghost sm" type="button" data-lx="${i}" aria-label="Remove ${esc(l.name)}">Remove</button>`}</div>`).join('');
  }
  $('#locRows').addEventListener('input', e => { const n = e.target.closest('[data-ln]'); if (n) locDraft[+n.dataset.ln].name = n.value; const r = e.target.closest('[data-lr]'); if (r) locDraft[+r.dataset.lr].restricted = r.checked; });
  $('#locRows').addEventListener('change', e => { const r = e.target.closest('[data-lr]'); if (r) locDraft[+r.dataset.lr].restricted = r.checked; });
  $('#locRows').addEventListener('click', e => { const x = e.target.closest('[data-lx]'); if (!x) return; locDraft.splice(+x.dataset.lx, 1); renderLocs(); });
  $('#supLocs').addEventListener('click', () => setTimeout(() => $('#locBox').scrollIntoView({ behavior: 'smooth', block: 'start' }), 150));
  $('#locAdd').onclick = () => { locDraft.push({ name: '' }); renderLocs(); $(`[data-ln="${locDraft.length - 1}"]`).focus(); };
  $('#locSave').onclick = async () => {
    const gone = (settings.locations || []).filter(l => !locDraft.some(d => d.key === l.key));
    if (gone.length && !confirm(`Remove ${gone.map(l => l.name).join(', ')}? It disappears from the POS, shift reports and stock. Old reports keep its name.`)) return;
    const body = locDraft.map(l => ({ ...(l.key ? { key: l.key } : {}), name: l.name, restricted: !!l.restricted }));
    locDraft = null;
    if (await saveSettings({ locations: body }, 'Locations saved')) renderPosLoc(); else locDraft = body;
    renderLocs();
  };

  async function saveSettings(patch, msg = 'Saved') {
    let ok = false;
    try { settings = await api('/api/staff/settings', { method: 'PUT', body: patch }); toast(msg); ok = true; } catch (err) { fail(err); }
    renderSettings();
    return ok;
  }
  $('#acceptToggle').onchange = e => saveSettings({ accepting: e.target.checked });
  $('#payOnlineToggle').onchange = e => saveSettings({ payOnline: e.target.checked });
  $('#payCounterToggle').onchange = e => saveSettings({ payCounter: e.target.checked });
  $('#qrToggle').onchange = e => saveSettings({ qrEnabled: e.target.checked });
  const readQr = async (f) => {
    const bmp = await createImageBitmap(f);
    const scale = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    let d = c.toDataURL('image/png'); if (d.length > 520000) d = c.toDataURL('image/jpeg', 0.9); return d;
  };
  $('#qrmFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try { qrmDraft = await readQr(f); renderSettings(); toast('Maya QR loaded. Tap "Save Maya QR".'); } catch { toast("Couldn't read that image. Try a PNG or JPG."); }
  });
  $('#qrmSave').onclick = async () => { const patch = { qrMayaName: $('#qrmNameIn').value, qrMayaNumber: $('#qrmNumIn').value }; if (qrmDraft) patch.qrMayaImage = qrmDraft; if (await saveSettings(patch, 'Maya QR saved')) qrmDraft = null; renderSettings(); };
  $('#qrRemove').onclick = async () => { if (!confirm('Remove the GCash QR? Customers will only see Maya.')) return; qrDraft = null; await saveSettings({ qrImage: '', qrName: '', qrNumber: '' }, 'GCash QR removed'); };
  $('#qrmRemove').onclick = async () => { if (!confirm('Remove the Maya QR? Customers will only see GCash.')) return; qrmDraft = null; await saveSettings({ qrMayaImage: '', qrMayaName: '', qrMayaNumber: '' }, 'Maya QR removed'); };
  $('#qrFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const scale = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
      qrDraft = c.toDataURL('image/png'); if (qrDraft.length > 520000) qrDraft = c.toDataURL('image/jpeg', 0.9);
      renderSettings(); toast('QR loaded. Tap "Save QR details".');
    } catch { toast("Couldn't read that image. Try a PNG or JPG."); }
  });
  $('#qrSave').onclick = async () => { const patch = { qrName: $('#qrNameIn').value, qrNumber: $('#qrNumIn').value }; if (qrDraft) patch.qrImage = qrDraft; await saveSettings(patch, 'QR saved'); if (settings.qr?.image) qrDraft = null; renderSettings(); };
  $('#copyWh').onclick = async () => { try { await navigator.clipboard.writeText($('#whUrl').textContent); toast('Copied'); } catch { toast('Select the text to copy it'); } };
  $('#saveDelivery').onclick = () => (readCoords(), $('#delToggle').checked && !storePin ? toast('Set the store location first.') : saveSettings({ delivery: { enabled: $('#delToggle').checked, ...(storePin || {}), maxKm: +$('#delMax').value, minOrder: +$('#delMin').value || 0, eta: $('#delEta').value, tiers: tiersDraft } }, 'Delivery settings saved').then(() => { tiersDraft = null; renderSettings(); }));
  $('#delToggle').onchange = () => $('#saveDelivery').click();

  // ===================================================================== OPENING HOURS
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const DAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const t12 = (hhmm) => { if (!hhmm) return ''; const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const cafeDate = (d = new Date(), backHours = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: catalog.tz || 'Asia/Manila' }).format(new Date(d - backHours * 3600e3));
  let hoursDraft = null;
  function renderHours() {
    if (!settings?.hours) return;
    hoursDraft ||= JSON.parse(JSON.stringify(settings.hours));
    const H = hoursDraft;
    $('#hoursToggle').checked = H.enabled !== false;
    const overnight = (d) => !d.closed && d.open && d.close && d.close <= d.open;
    $('#hoursDays').innerHTML = DAY_ORDER.map(i => { const d = H.days[i]; return `
      <div class="hrow ${d.closed ? 'off' : ''}"><b>${DAY_NAME[i]}</b>
        <label class="switchrow sm"><input type="checkbox" class="toggle" data-hopen="${i}" ${d.closed ? '' : 'checked'}> ${d.closed ? 'Closed' : 'Open'}</label>
        <input type="time" data-ho="${i}" value="${d.open || ''}" ${d.closed ? 'disabled' : ''} aria-label="${DAY_NAME[i]} opens"><span>→</span>
        <input type="time" data-hc="${i}" value="${d.close || ''}" ${d.closed ? 'disabled' : ''} aria-label="${DAY_NAME[i]} closes">
        <small class="hint">${d.closed ? '' : `${t12(d.open)} – ${t12(d.close)}${overnight(d) ? ' (next day)' : ''}`}</small></div>`; }).join('');
    const today = cafeDate();
    $('#specialDays').innerHTML = (H.special || []).map((x, i) => `
      <div class="hrow special ${x.date < today ? 'past' : ''}">
        <input type="date" data-sd="${i}" value="${x.date}" aria-label="Date">
        <label class="switchrow sm"><input type="checkbox" class="toggle" data-sopen="${i}" ${x.closed ? '' : 'checked'}> ${x.closed ? 'Closed' : 'Open'}</label>
        <input type="time" data-so="${i}" value="${x.open || ''}" ${x.closed ? 'disabled' : ''} aria-label="Opens"><span>→</span>
        <input type="time" data-sc="${i}" value="${x.close || ''}" ${x.closed ? 'disabled' : ''} aria-label="Closes">
        <input class="grow" data-sn="${i}" value="${esc(x.note || '')}" maxlength="120" placeholder="Note for customers, e.g. Pop-up at SM Uptown, 2nd floor" aria-label="Note">
        <button type="button" class="linkbtn bad" data-srm="${i}">Remove</button></div>`).join('') || '<p class="hint">No special days.</p>';
  }
  $('#hoursDays').addEventListener('input', e => {
    const t = e.target, H = hoursDraft;
    if (t.dataset.hopen) { H.days[t.dataset.hopen].closed = !t.checked; renderHours(); }
    if (t.dataset.ho) H.days[t.dataset.ho].open = t.value;
    if (t.dataset.hc) H.days[t.dataset.hc].close = t.value;
  });
  $('#hoursDays').addEventListener('change', e => { if (e.target.type === 'time') renderHours(); });
  $('#specialDays').addEventListener('input', e => {
    const t = e.target, S = hoursDraft.special;
    if (t.dataset.sd) S[t.dataset.sd].date = t.value;
    if (t.dataset.sopen) { S[t.dataset.sopen].closed = !t.checked; renderHours(); }
    if (t.dataset.so) S[t.dataset.so].open = t.value;
    if (t.dataset.sc) S[t.dataset.sc].close = t.value;
    if (t.dataset.sn) S[t.dataset.sn].note = t.value;
  });
  $('#specialDays').addEventListener('click', e => { const b = e.target.closest('[data-srm]'); if (!b) return; hoursDraft.special.splice(+b.dataset.srm, 1); renderHours(); });
  $('#addSpecial').onclick = () => {
    const date = cafeDate(Date.now() + 86400e3);
    const dow = new Date(date + 'T00:00:00Z').getUTCDay(), d = hoursDraft.days[dow];
    hoursDraft.special = [...(hoursDraft.special || []), { date, closed: false, open: d.open || '16:00', close: d.close || '22:00', note: '' }];
    renderHours(); $(`[data-sn="${hoursDraft.special.length - 1}"]`)?.focus();
  };
  $('#closeToday').onclick = async () => {
    // A business day runs 4 AM → 4 AM, so at 1 AM "today" means last night's opening.
    const date = cafeDate(new Date(), 4);
    if (!confirm('Stop online orders for the rest of today? Customers can still order ahead for later days. (To pause just for a while, switch off "Taking online orders" instead.)')) return;
    const H = JSON.parse(JSON.stringify(settings.hours));
    H.special = (H.special || []).filter(x => x.date !== date).concat([{ date, closed: true, open: '', close: '', note: 'Closed today' }]);
    if (await saveSettings({ hours: H }, 'Closed for the rest of today')) { hoursDraft = null; renderHours(); }
  };
  $('#hoursToggle').onchange = () => { hoursDraft.enabled = $('#hoursToggle').checked; };
  $('#saveHours').onclick = async () => { if (await saveSettings({ hours: hoursDraft }, 'Opening hours saved')) { hoursDraft = null; renderHours(); } };

  // ===================================================================== HAPPY HOUR & PROMOS
  let promoDraft = null;
  const promoText = (p) => {
    const days = p.days.length === 7 ? 'every day' : p.days.length === 5 && [1, 2, 3, 4, 5].every(d => p.days.includes(d)) ? 'Mon–Fri' : p.days.length === 2 && p.days.includes(0) && p.days.includes(6) ? 'weekends' : p.days.map(d => DAY_SHORT[d]).join(', ');
    const what = (p.cats?.length ? p.cats.map(c => CAT[c] || c).join(', ') : 'everything') + (p.icedOnly ? ' (iced drinks only)' : '');
    return `${p.pct}% off ${what} · ${days} ${t12(p.from)}–${t12(p.to)}`;
  };
  function renderPromos() {
    if (!settings) return;
    promoDraft ||= JSON.parse(JSON.stringify(settings.promos || []));
    $('#promoList').innerHTML = promoDraft.map((p, i) => `
      <div class="promo-card ${p.active ? '' : 'off'}" data-pi="${i}">
        <div class="promo-top">
          <input class="grow" data-pf="name" value="${esc(p.name)}" maxlength="40" aria-label="Promo name">
          <label class="pct"><input type="number" data-pf="pct" min="1" max="90" value="${p.pct}" aria-label="Percent off"> % off</label>
          <label class="switchrow sm"><input type="checkbox" class="toggle" data-pf="active" ${p.active ? 'checked' : ''}> ${p.active ? 'On' : 'Off'}</label>
          <button type="button" class="linkbtn bad" data-prm>Remove</button>
        </div>
        <div class="promo-row"><span class="lbl">Days</span><div class="chips">${DAY_ORDER.map(d => `<button type="button" data-pday="${d}" aria-pressed="${p.days.includes(d)}">${DAY_SHORT[d]}</button>`).join('')}</div></div>
        <div class="promo-row"><span class="lbl">Time</span><input type="time" data-pf="from" value="${p.from}" aria-label="Starts"> <span>→</span> <input type="time" data-pf="to" value="${p.to}" aria-label="Ends"></div>
        <div class="promo-row"><span class="lbl">Applies to</span><div class="chips">
          <button type="button" data-pcat="" aria-pressed="${!p.cats.length}">All items</button>
          ${Object.entries(CAT).map(([k, v]) => `<button type="button" data-pcat="${k}" aria-pressed="${p.cats.includes(k)}">${esc(v)}</button>`).join('')}</div></div>
        <label class="switchrow sm"><input type="checkbox" class="toggle" data-pf="icedOnly" ${p.icedOnly ? 'checked' : ''}> Iced / cold drinks only (skips hot drinks and food)</label>
        <p class="hint promo-sum">${esc(promoText(p))}${p.active && p.days.length && p.from && p.to && promoOn(p, new Date(), catalog.tz) ? ' · <b class="ok">On now</b>' : ''}</p>
      </div>`).join('') || '<p class="hint">No promos yet. Tap "+ Add a promo" for a ready-made happy hour.</p>';
  }
  $('#promoList').addEventListener('input', e => {
    const card = e.target.closest('[data-pi]'), f = e.target.dataset.pf; if (!card || !f) return;
    const p = promoDraft[+card.dataset.pi];
    p[f] = e.target.type === 'checkbox' ? e.target.checked : f === 'pct' ? parseInt(e.target.value, 10) || 0 : e.target.value;
    if (e.target.type === 'checkbox' || e.target.type === 'time') renderPromos();
    else card.querySelector('.promo-sum').textContent = promoText(p);
  });
  $('#promoList').addEventListener('click', e => {
    const card = e.target.closest('[data-pi]'); if (!card) return;
    const p = promoDraft[+card.dataset.pi];
    const d = e.target.closest('[data-pday]'), c = e.target.closest('[data-pcat]');
    if (d) { const n = +d.dataset.pday; p.days = p.days.includes(n) ? p.days.filter(x => x !== n) : [...p.days, n].sort(); renderPromos(); }
    else if (c) { const k = c.dataset.pcat; p.cats = !k ? [] : p.cats.includes(k) ? p.cats.filter(x => x !== k) : [...p.cats, k]; renderPromos(); }
    else if (e.target.closest('[data-prm]')) { promoDraft.splice(+card.dataset.pi, 1); renderPromos(); }
  });
  $('#addPromo').onclick = () => { promoDraft.push({ name: 'Happy hour', pct: 10, cats: [], icedOnly: true, days: [0, 1, 2, 3, 4, 5, 6], from: '14:00', to: '16:00', active: true }); renderPromos(); };
  $('#savePromos').onclick = async () => { if (await saveSettings({ promos: promoDraft }, 'Promos saved. Prices update on the website and POS.')) { promoDraft = null; renderPromos(); loadCatalog(); } };

  // ===================================================================== PROMO CODES
  let codesData = null;
  const CHANNEL = { both: 'Online & in store', online: 'Online only', pos: 'In store only' };
  async function loadCodes() { if (!can('settings')) return; try { codesData = await api('/api/staff/codes'); renderCodes(); } catch (e) { fail(e); } }
  function renderCodes() {
    const today = cafeDate(new Date(), 4);
    $('#codeRows').innerHTML = (codesData?.codes || []).map(c => {
      const ended = c.endsOn && c.endsOn < today, used = c.maxUses != null && c.uses >= c.maxUses;
      const rules = [c.minCents ? `Min ${money(c.minCents)}` : '', c.startsOn || c.endsOn ? `${c.startsOn || '…'} → ${c.endsOn || '…'}` : '', c.startTime ? `⏰ ${t12h(c.startTime)}–${t12h(c.endTime)} daily` : '', CHANNEL[c.channel]].filter(Boolean).join(' · ');
      return `<tr data-code="${esc(c.code)}" class="${!c.active || ended || used ? 'muted-row' : ''}">
        <td><b class="mono">${esc(c.code)}</b>${c.note ? `<br><small class="hint">${esc(c.note)}</small>` : ''}</td>
        <td>${esc(c.label)}</td><td><small>${esc(rules)}</small>${ended ? '<br><small class="bad">Ended</small>' : used ? '<br><small class="bad">Used up</small>' : ''}</td>
        <td class="num">${c.uses}${c.maxUses != null ? ` / ${c.maxUses}` : ''}</td><td class="num">${money(c.givenCents)}</td>
        <td><label class="switchrow sm"><input type="checkbox" class="toggle" data-code-active ${c.active ? 'checked' : ''}> ${c.active ? 'On' : 'Off'}</label></td>
        <td>${c.channel === 'pos' ? '<small class="hint">In store only</small>' : `<label class="switchrow sm"><input type="checkbox" class="toggle" data-code-popup ${c.popup ? 'checked' : ''}> ${c.popup ? (c.active && !ended && !used ? '📣 Showing' : 'On (not showing: code off/ended)') : 'Off'}</label>
          ${c.popup ? `<br><small class="hint">${esc(c.popupTitle || 'Default headline')}</small> <button type="button" class="linkbtn" data-code-popedit>Edit text</button>` : ''}`}</td>
        <td><button type="button" class="linkbtn" data-code-edit>Edit</button> <button type="button" class="linkbtn bad" data-code-del>Delete</button></td></tr>`;
    }).join('') || '<tr><td colspan="8" class="hint">No promo codes yet. Create one above.</td></tr>';
  }
  $('#cfKind').onchange = () => {
    const k = $('#cfKind').value;
    $('#cfMaxF').hidden = k !== 'pct'; $('#cfValue').hidden = k === 'bogo'; $('#cfBogo').hidden = k !== 'bogo';
    $('#cfValue').placeholder = k === 'pct' ? '20' : '50';
    if (k === 'bogo') { bgBuy.draw(); bgGet.draw(); bogoPreview(); }
  };
  // Item pickers for "Buy this, get that" (search + category + tick the items).
  function itemPicker(root) {
    const set = new Set();
    root.innerHTML = `<div class="deal-pick-bar"><input type="search" placeholder="Search menu…" aria-label="Search menu"><select aria-label="Category"></select><button class="linkbtn" type="button" data-all>Pick all shown</button><button class="linkbtn" type="button" data-none>Clear</button><span class="hint" data-count></span></div><div class="deal-pick"></div>`;
    const [q, c] = [root.querySelector('input'), root.querySelector('select')], list = root.querySelector('.deal-pick');
    const draw = () => {
      if (c.options.length <= 1) c.innerHTML = '<option value="">All categories</option>' + Object.entries(CAT).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
      const qq = q.value.trim().toLowerCase(), cc = c.value;
      list.innerHTML = catalog.products.filter(p => p.price != null && (!cc || p.cat === cc) && (!qq || p.name.toLowerCase().includes(qq)))
        .map(p => `<label class="pick ${set.has(p.id) ? 'on' : ''}"><input type="checkbox" data-pid="${esc(p.id)}" ${set.has(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span><small>${money(p.price)}</small></label>`).join('') || '<p class="hint">No items match.</p>';
      root.querySelector('[data-count]').textContent = `${set.size} picked`;
    };
    q.addEventListener('input', draw); c.addEventListener('input', draw);
    list.addEventListener('change', e => { const id = e.target.dataset.pid; if (!id) return; e.target.checked ? set.add(id) : set.delete(id); e.target.closest('.pick').classList.toggle('on', e.target.checked); root.querySelector('[data-count]').textContent = `${set.size} picked`; bogoPreview(); });
    root.querySelector('[data-all]').onclick = () => { list.querySelectorAll('[data-pid]').forEach(i => set.add(i.dataset.pid)); draw(); bogoPreview(); };
    root.querySelector('[data-none]').onclick = () => { set.clear(); draw(); bogoPreview(); };
    return { set, draw, fill(ids) { set.clear(); (ids || []).forEach(i => set.add(i)); q.value = ''; c.value = ''; draw(); } };
  }
  const bgBuy = itemPicker($('#bgBuy')), bgGet = itemPicker($('#bgGet'));
  const bgPctVal = () => ($('#bgPct').value === 'custom' ? $('#bgPctOther').value : $('#bgPct').value);
  function bogoPreview() {
    const P = prodById(), nm = (set, custom) => custom || (set.size <= 2 ? [...set].map(id => P[id]?.name).join(' or ') : `any of ${set.size} items`);
    const pct = +bgPctVal() || 0, qty = +$('#bgBuyQty').value || 1;
    $('#bgPreview').innerHTML = bgBuy.set.size && bgGet.set.size
      ? `Customers see: <b>Buy ${qty > 1 ? qty + ' × ' : ''}${esc(nm(bgBuy.set, $('#bgBuyLabel').value.trim()))}, get ${esc(nm(bgGet.set, $('#bgGetLabel').value.trim()))} ${pct >= 100 ? 'free' : pct + '% off'}</b>${$('#bgMax').value ? ` · up to ${$('#bgMax').value} per order` : ''}`
      : 'Pick what customers buy and what they get.';
  }
  $('#bgPct').onchange = () => { $('#bgPctOtherF').hidden = $('#bgPct').value !== 'custom'; bogoPreview(); };
  ['#bgBuyQty', '#bgBuyLabel', '#bgGetLabel', '#bgMax', '#bgPctOther'].forEach(id => $(id).addEventListener('input', bogoPreview));
  let codeEdit = null;
  function editCode(c) {
    codeEdit = c;
    $('#cfCode').value = c.code; $('#cfCode').readOnly = true; $('#cfGen').hidden = true;
    $('#cfKind').value = c.kind; $('#cfValue').value = c.kind === 'fixed' ? c.value / 100 : c.kind === 'pct' ? c.value : '';
    $('#cfMax').value = c.maxOffCents ? c.maxOffCents / 100 : ''; $('#cfMin').value = c.minCents ? c.minCents / 100 : '';
    $('#cfStart').value = c.startsOn || ''; $('#cfEnd').value = c.endsOn || ''; $('#cfFrom').value = c.startTime || ''; $('#cfTo').value = c.endTime || ''; $('#cfUses').value = c.maxUses ?? ''; $('#cfChannel').value = c.channel; $('#cfNote').value = c.note || '';
    $('#cfPopup').checked = c.popup; $('#cfPopupMore').hidden = !c.popup; $('#cfPopTitle').value = c.popupTitle || ''; $('#cfPopText').value = c.popupText || '';
    if (c.kind === 'bogo' && c.bogo) {
      bgBuy.fill(c.bogo.buyIds); bgGet.fill(c.bogo.getIds); $('#bgBuyQty').value = c.bogo.buyQty || 1; $('#bgMax').value = c.bogo.max ?? '';
      const preset = ['100', '50', '30', '20'].includes(String(c.bogo.getPct)); $('#bgPct').value = preset ? String(c.bogo.getPct) : 'custom'; $('#bgPctOther').value = preset ? '' : c.bogo.getPct; $('#bgPctOtherF').hidden = preset;
      const auto = (ids) => ids.length <= 2; $('#bgBuyLabel').value = auto(c.bogo.buyIds) ? '' : c.bogo.buyLabel; $('#bgGetLabel').value = auto(c.bogo.getIds) ? '' : c.bogo.getLabel;
    }
    $('#cfKind').onchange(); $('#cfSubmit').textContent = `Save ${c.code}`; $('#cfCancelEdit').hidden = false;
    $('#codeForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function resetCodeForm() {
    codeEdit = null; $('#codeForm').reset(); $('#cfCode').readOnly = false; $('#cfGen').hidden = false; bgBuy.fill([]); bgGet.fill([]);
    $('#cfPopupMore').hidden = true; $('#bgPctOtherF').hidden = true; $('#cfSubmit').textContent = 'Create code'; $('#cfCancelEdit').hidden = true; $('#cfKind').onchange();
  }
  $('#cfCancelEdit').onclick = resetCodeForm;
  $('#cfGen').onclick = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; $('#cfCode').value = 'DD' + Array.from(crypto.getRandomValues(new Uint8Array(5)), b => A[b % A.length]).join(''); };
  $('#codeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = { code: $('#cfCode').value, kind: $('#cfKind').value, value: $('#cfValue').value, maxOff: $('#cfKind').value === 'pct' ? $('#cfMax').value : '',
      bogo: $('#cfKind').value === 'bogo' ? { buyIds: [...bgBuy.set], buyQty: $('#bgBuyQty').value, buyLabel: $('#bgBuyLabel').value, getIds: [...bgGet.set], getLabel: $('#bgGetLabel').value, getPct: bgPctVal(), max: $('#bgMax').value } : undefined,
      minOrder: $('#cfMin').value, startsOn: $('#cfStart').value, endsOn: $('#cfEnd').value, startTime: $('#cfFrom').value, endTime: $('#cfTo').value, maxUses: $('#cfUses').value, channel: $('#cfChannel').value, note: $('#cfNote').value,
      popup: $('#cfPopup').checked, popupTitle: $('#cfPopTitle').value, popupText: $('#cfPopText').value };
    if (body.kind === 'bogo') delete body.value;
    try {
      const c = await api('/api/staff/codes', { method: codeEdit ? 'PUT' : 'POST', body });
      toast(`${codeEdit ? 'Saved' : 'Created'} ${c.code}: ${c.label}${c.popup ? ' · showing as a pop-up on the website' : ''}`);
      resetCodeForm(); loadCodes(); loadPosCodes?.(true);
    } catch (err) { fail(err); }
  });
  $('#cfPopup').onchange = () => { $('#cfPopupMore').hidden = !$('#cfPopup').checked; };
  $('#codeRows').addEventListener('change', async e => {
    const tr = e.target.closest('[data-code]');
    if (tr && e.target.matches('[data-code-popup]')) {
      try { await api('/api/staff/codes', { method: 'PUT', body: { code: tr.dataset.code, popup: e.target.checked } }); toast(e.target.checked ? `${tr.dataset.code} now shows as a pop-up on the website` : 'Pop-up switched off'); } catch (err) { fail(err); }
      return loadCodes();
    }
    if (!tr || !e.target.matches('[data-code-active]')) return;
    try { await api('/api/staff/codes', { method: 'PUT', body: { code: tr.dataset.code, active: e.target.checked } }); toast(e.target.checked ? 'Code switched on' : 'Code switched off'); } catch (err) { fail(err); }
    loadCodes();
  });
  $('#codeRows').addEventListener('click', async e => {
    const tr = e.target.closest('[data-code]');
    if (tr && e.target.closest('[data-code-edit]')) return editCode(codesData.codes.find(x => x.code === tr.dataset.code));
    if (tr && e.target.closest('[data-code-popedit]')) {
      const c = codesData.codes.find(x => x.code === tr.dataset.code); if (!c) return;
      const title = prompt(`Pop-up headline for ${c.code} (leave empty for the default):`, c.popupTitle); if (title === null) return;
      const text = prompt('Message under it (optional):', c.popupText); if (text === null) return;
      try { await api('/api/staff/codes', { method: 'PUT', body: { code: c.code, popupTitle: title, popupText: text } }); toast('Pop-up text saved'); } catch (err) { fail(err); }
      return loadCodes();
    }
    if (!tr || !e.target.closest('[data-code-del]')) return;
    if (!confirm(`Delete code ${tr.dataset.code}? Customers won't be able to use it. Past orders keep their discount.`)) return;
    try { await api('/api/staff/codes', { method: 'DELETE', body: { code: tr.dataset.code } }); toast('Code deleted'); loadCodes(); } catch (err) { fail(err); }
  });

  // ===================================================================== BUY 1 TAKE 1 DEALS
  let dealsData = null, dealEdit = null, dealPick = new Set(), dealDays = new Set();
  const CHANNEL_D = { both: 'Online & in store', online: 'Online only', pos: 'In store only' };
  async function loadDeals() { if (!can('settings')) return; try { dealsData = (await api('/api/staff/deals')).deals; renderDeals(); } catch (e) { fail(e); } }
  const t12h = (t) => { const h = +t.slice(0, 2), m = t.slice(3, 5); return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'AM' : 'PM'}`; };
  const dealWhen = (d) => [d.days?.length ? d.days.map(x => DAY_SHORT[x]).join(', ') : 'Every day', d.startsOn || d.endsOn ? `${d.startsOn || '…'} → ${d.endsOn || '…'}` : '', CHANNEL_D[d.channel], d.maxPairs ? `max ${d.maxPairs}/order` : ''].filter(Boolean).join(' · ');
  function renderDeals() {
    const P = prodById(), today = cafeDate(new Date(), 4);
    $('#dealRows').innerHTML = (dealsData || []).map(d => {
      const ended = d.endsOn && d.endsOn < today, names = d.productIds.map(id => P[id]?.name || id);
      return `<tr data-deal="${esc(d.id)}" class="${!d.active || ended ? 'muted-row' : ''}">
        <td><b>${esc(d.title)}</b>${d.description ? `<br><small class="hint">${esc(d.description)}</small>` : ''}</td>
        <td><small>${esc(names.slice(0, 4).join(', '))}${names.length > 4 ? ` +${names.length - 4} more` : ''}</small></td>
        <td>${d.pairCents != null ? `${money(d.pairCents)} for 2` : '2nd one free'}</td>
        <td><small>${esc(dealWhen(d))}</small>${ended ? '<br><small class="bad">Ended</small>' : ''}</td>
        <td class="num">${d.orders} order${d.orders === 1 ? '' : 's'}<br><small class="hint">${money(d.givenCents)} off</small></td>
        <td><label class="switchrow sm"><input type="checkbox" class="toggle" data-deal-active ${d.active ? 'checked' : ''}> ${d.active ? 'On' : 'Off'}</label></td>
        <td>${d.channel === 'pos' ? '<small class="hint">In store only</small>' : `<label class="switchrow sm"><input type="checkbox" class="toggle" data-deal-popup ${d.popup ? 'checked' : ''}> ${d.popup ? '📣 On' : 'Off'}</label>`}</td>
        <td><button type="button" class="linkbtn" data-deal-edit>Edit</button> <button type="button" class="linkbtn bad" data-deal-del>Delete</button></td></tr>`;
    }).join('') || '<tr><td colspan="8" class="hint">No deals yet. Tap "+ New deal".</td></tr>';
  }
  function drawDealPicker() {
    const q = $('#dfSearch').value.trim().toLowerCase(), c = $('#dfCat').value;
    const list = catalog.products.filter(p => p.price != null && (!c || p.cat === c) && (!q || p.name.toLowerCase().includes(q)));
    $('#dfItems').innerHTML = list.map(p => `<label class="pick ${dealPick.has(p.id) ? 'on' : ''}"><input type="checkbox" data-dpick="${esc(p.id)}" ${dealPick.has(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span><small>${money(p.price)}</small></label>`).join('') || '<p class="hint">No items match.</p>';
    $('#dfCount').textContent = `(${dealPick.size} picked)`;
  }
  const drawDealDays = () => { $('#dfDays').innerHTML = DAY_ORDER.map(d => `<button type="button" data-dday="${d}" aria-pressed="${dealDays.has(d)}">${DAY_SHORT[d]}</button>`).join(''); };
  function openDealForm(d) {
    dealEdit = d || null; dealPick = new Set(d?.productIds || []); dealDays = new Set(d?.days || []);
    $('#dealFormTitle').textContent = d ? `Edit: ${d.title}` : 'New deal';
    $('#dfTitle').value = d?.title || ''; $('#dfDesc').value = d?.description || ''; $('#dfPrice').value = d?.pairCents != null ? d.pairCents / 100 : '';
    $('#dfStart').value = d?.startsOn || ''; $('#dfEnd').value = d?.endsOn || ''; $('#dfMax').value = d?.maxPairs ?? '';
    $('#dfChannel').value = d?.channel || 'both'; $('#dfPopup').checked = d ? d.popup : true;
    if (!$('#dfCat').options.length) $('#dfCat').innerHTML = '<option value="">All categories</option>' + Object.entries(CAT).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    $('#dfSearch').value = ''; drawDealPicker(); drawDealDays();
    $('#dealForm').hidden = false; $('#dfTitle').focus();
  }
  $('#dealNew').onclick = () => openDealForm(null);
  $('#dfCancel').onclick = () => { $('#dealForm').hidden = true; dealEdit = null; };
  ['#dfSearch', '#dfCat'].forEach(id => $(id).addEventListener('input', drawDealPicker));
  $('#dfItems').addEventListener('change', e => { const id = e.target.dataset.dpick; if (!id) return; e.target.checked ? dealPick.add(id) : dealPick.delete(id); e.target.closest('.pick').classList.toggle('on', e.target.checked); $('#dfCount').textContent = `(${dealPick.size} picked)`; });
  $('#dfAll').onclick = () => { $$('#dfItems [data-dpick]').forEach(i => dealPick.add(i.dataset.dpick)); drawDealPicker(); };
  $('#dfNone').onclick = () => { dealPick.clear(); drawDealPicker(); };
  $('#dfDays').addEventListener('click', e => { const b = e.target.closest('[data-dday]'); if (!b) return; const n = +b.dataset.dday; dealDays.has(n) ? dealDays.delete(n) : dealDays.add(n); drawDealDays(); });
  $('#dealForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = { title: $('#dfTitle').value, description: $('#dfDesc').value, productIds: [...dealPick], pairPrice: $('#dfPrice').value, days: [...dealDays],
      startsOn: $('#dfStart').value, endsOn: $('#dfEnd').value, maxPairs: $('#dfMax').value, channel: $('#dfChannel').value, popup: $('#dfChannel').value !== 'pos' && $('#dfPopup').checked };
    try {
      const d = await api('/api/staff/deals', { method: dealEdit ? 'PUT' : 'POST', body: dealEdit ? { id: dealEdit.id, ...body } : body });
      toast(`${dealEdit ? 'Saved' : 'Created'}: ${d.title}${d.popup && d.active ? ' · showing as a pop-up on the website' : ''}`);
      $('#dealForm').hidden = true; dealEdit = null; loadDeals(); loadCatalog();
    } catch (err) { fail(err); }
  });
  $('#dealRows').addEventListener('change', async e => {
    const tr = e.target.closest('[data-deal]'); if (!tr) return;
    const f = e.target.matches('[data-deal-active]') ? 'active' : e.target.matches('[data-deal-popup]') ? 'popup' : null; if (!f) return;
    try { await api('/api/staff/deals', { method: 'PUT', body: { id: tr.dataset.deal, [f]: e.target.checked } }); toast(f === 'active' ? (e.target.checked ? 'Deal switched on' : 'Deal switched off') : (e.target.checked ? 'Pop-up on' : 'Pop-up off')); } catch (err) { fail(err); }
    loadDeals(); loadCatalog();
  });
  $('#dealRows').addEventListener('click', async e => {
    const tr = e.target.closest('[data-deal]'); if (!tr) return;
    const d = dealsData.find(x => x.id === tr.dataset.deal);
    if (e.target.closest('[data-deal-edit]')) { openDealForm(d); $('#dealForm').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    if (e.target.closest('[data-deal-del]')) {
      if (!confirm(`Delete "${d.title}"? It stops right away. Past orders keep their discount.`)) return;
      try { await api('/api/staff/deals', { method: 'DELETE', body: { id: d.id } }); toast('Deal deleted'); loadDeals(); loadCatalog(); } catch (err) { fail(err); }
    }
  });

  // ===================================================================== SEASONAL THEMES
  function renderSeasons() {
    const S = settings.seasons, L = settings.seasonList || {};
    if (!S || document.activeElement?.closest?.('.season-box')) return;
    $('#ssMode').innerHTML = `<option value="auto">Automatic, by date</option><option value="off">Off (normal look all year)</option>`
      + Object.entries(L).map(([k, t]) => `<option value="${k}">${t.icon} ${esc(t.name)} now (ignore dates)</option>`).join('');
    $('#ssMode').value = S.mode; $('#ssFx').checked = S.effects !== false;
    const now = settings.season;
    $('#ssNow').textContent = now ? `Now showing: ${now.icon} ${L[now.key]?.name || ''}` : 'Now showing: normal look';
    $('#ssList').innerHTML = Object.entries(L).map(([k, t]) => { const x = S.themes[k] || {}; return `<div class="season-row${x.on ? '' : ' off'}" data-ss="${k}">
      <div class="season-top"><label class="switchrow"><input type="checkbox" class="toggle" data-ss-on ${x.on ? 'checked' : ''}> <b>${t.icon} ${esc(t.name)}</b></label>
        <span class="season-dates"><input data-ss-from value="${esc(x.from || '')}" maxlength="5" inputmode="numeric" aria-label="${esc(t.name)} from (month-day)"> to <input data-ss-to value="${esc(x.to || '')}" maxlength="5" inputmode="numeric" aria-label="${esc(t.name)} to (month-day)"></span>
        <span class="hint">${fmtMD(x.from)} – ${fmtMD(x.to)}</span></div>
      <div class="row3"><div class="field"><label>Banner title</label><input data-ss-title maxlength="80" value="${esc(x.title || '')}"></div>
        <div class="field" style="grid-column:span 2"><label>Banner text</label><input data-ss-text maxlength="160" value="${esc(x.text || '')}"></div></div>
    </div>`; }).join('');
    $('#ssPreview').href = '/?season=' + (S.mode !== 'auto' && S.mode !== 'off' ? S.mode : (now?.key || 'christmas'));
  }
  const fmtMD = (v) => { const m = /^(\d\d)-(\d\d)$/.exec(v || ''); return m ? new Date(2024, m[1] - 1, m[2]).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : '?'; };
  $('#ssList').addEventListener('change', (e) => { const r = e.target.closest('.season-row'); if (r && e.target.matches('[data-ss-on]')) r.classList.toggle('off', !e.target.checked); });
  $('#ssList').addEventListener('click', (e) => { const r = e.target.closest('.season-row'); if (r) $('#ssPreview').href = '/?season=' + r.dataset.ss; });
  $('#ssSave').onclick = async () => {
    const themes = {};
    document.querySelectorAll('#ssList .season-row').forEach((r) => { themes[r.dataset.ss] = { on: r.querySelector('[data-ss-on]').checked, from: r.querySelector('[data-ss-from]').value.trim(), to: r.querySelector('[data-ss-to]').value.trim(), title: r.querySelector('[data-ss-title]').value, text: r.querySelector('[data-ss-text]').value }; });
    document.activeElement?.blur?.();
    if (await saveSettings({ seasons: { mode: $('#ssMode').value, effects: $('#ssFx').checked, themes } }, 'Seasonal themes saved')) { renderSeasons(); window.DDSeason?.refresh(); }
  };

  // ===================================================================== NEWSLETTER SETTINGS
  function renderNewsBox() {
    const N = settings.newsletter || {};
    $('#nwOn').checked = !!N.enabled; $('#nwGate').checked = N.gateCodes !== false;
    if (document.activeElement?.closest?.('.news-box') == null) { $('#nwTitle').value = N.title || ''; $('#nwText').value = N.text || ''; $('#nwButton').value = N.button || ''; $('#nwDelay').value = N.delay || 25; $('#nwCode').value = N.welcomeCode || ''; }
    loadNewsStats();
  }
  async function loadNewsStats() {
    try { const c = await api('/api/staff/subscribers');
      $('#nwStats').innerHTML = `<b>${c.active}</b> subscriber${c.active === 1 ? '' : 's'} · <b>+${c.week}</b> this week${c.unsubscribed ? ` · ${c.unsubscribed} unsubscribed` : ''}`; }
    catch (err) { $('#nwStats').textContent = err.status === 403 ? 'Only staff with the Settings permission can see the list.' : err.message; }
  }
  const saveNews = async () => { if (await saveSettings({ newsletter: { enabled: $('#nwOn').checked, title: $('#nwTitle').value, text: $('#nwText').value, button: $('#nwButton').value, delay: $('#nwDelay').value, welcomeCode: $('#nwCode').value, gateCodes: $('#nwGate').checked } }, 'Newsletter saved')) $('#nwCode').value = settings.newsletter?.welcomeCode || ''; };
  $('#nwSave').onclick = saveNews; $('#nwOn').onchange = saveNews; $('#nwGate').onchange = saveNews;
  $('#nwExport').addEventListener('click', () => setTimeout(loadNewsStats, 1500));
  $('#nwDelBtn').onclick = async () => {
    const e = $('#nwDel').value.trim(); if (!e) return $('#nwDel').focus();
    if (!confirm(`Remove ${e} from the newsletter list completely?`)) return;
    try { await api('/api/staff/subscribers', { method: 'DELETE', body: { email: e } }); $('#nwDel').value = ''; toast('Removed from the list'); loadNewsStats(); } catch (err) { fail(err); }
  };

  // ===================================================================== STAMP CARD SETTINGS
  let loyCatsDraft = null;
  function renderLoyaltyBox() {
    const L = settings.loyalty || {};
    $('#loyOn').checked = !!L.enabled; $('#loyOnline').checked = !!L.online;
    if (document.activeElement?.closest?.('.loyalty-box') == null) { $('#loyName').value = L.name || ''; $('#loyNeeded').value = L.needed || 9; $('#loyMax').value = L.maxCents ? L.maxCents / 100 : ''; $('#loyPerDay').value = L.perDay ?? ''; }
    loyCatsDraft ||= [...(L.cats || [])];
    $('#loyCats').innerHTML = Object.entries(CAT).map(([k, v]) => `<button type="button" data-lcat="${k}" aria-pressed="${loyCatsDraft.includes(k)}">${esc(v)}</button>`).join('');
  }
  $('#loyCats').addEventListener('click', e => { const b = e.target.closest('[data-lcat]'); if (!b) return; const k = b.dataset.lcat; loyCatsDraft = loyCatsDraft.includes(k) ? loyCatsDraft.filter(x => x !== k) : [...loyCatsDraft, k]; renderLoyaltyBox(); });
  const saveLoyalty = async () => { if (await saveSettings({ loyalty: { enabled: $('#loyOn').checked, name: $('#loyName').value, needed: $('#loyNeeded').value, maxPesos: $('#loyMax').value, cats: loyCatsDraft, online: $('#loyOnline').checked, perDay: $('#loyPerDay').value } }, 'Stamp card saved')) { loyCatsDraft = null; loadCatalog(); } };
  $('#loySave').onclick = saveLoyalty; $('#loyOn').onchange = saveLoyalty; $('#loyOnline').onchange = saveLoyalty;
  $('#ladjSave').onclick = async () => {
    try {
      const c = await api('/api/staff/loyalty', { method: 'POST', body: { phone: $('#ladjPhone').value, delta: $('#ladjDelta').value, reason: $('#ladjWhy').value } });
      $('#ladjInfo').textContent = `${c.phone} now has ${c.stamps} stamp${c.stamps === 1 ? '' : 's'}.`; toast('Stamps updated'); $('#ladjDelta').value = ''; $('#ladjWhy').value = '';
    } catch (err) { fail(err); }
  };

  // ===================================================================== CART SUGGESTION SETTINGS
  let upDraft = null, upPickers = [], upOnly = null;
  function renderUpsellBox() {
    const U = settings.upsell || {};
    $('#upOn').checked = U.enabled !== false; $('#upAuto').checked = !!U.auto;
    upOnly ||= [...(U.onlyCats || [])];
    $('#upOnly').innerHTML = Object.entries(CAT).map(([k, v]) => `<button type="button" data-uonly="${k}" aria-pressed="${upOnly.includes(k)}">${esc(v)}</button>`).join('');
    if (upDraft) return;
    upDraft = JSON.parse(JSON.stringify(U.rules || []));
    drawUpRules();
  }
  function drawUpRules() {
    upPickers.forEach((pk, i) => { if (upDraft[i]) upDraft[i].suggestIds = [...pk.set]; });
    $('#upRules').innerHTML = upDraft.map((r, i) => `
      <div class="promo-card up-rule ${r.active === false ? 'off' : ''}" data-ui="${i}">
        <div class="promo-row"><span class="lbl">When the cart has</span><div class="chips">${Object.entries(CAT).map(([k, v]) => `<button type="button" data-ucat="${k}" aria-pressed="${r.whenCats.includes(k)}">${esc(v)}</button>`).join('')}</div></div>
        <div class="promo-row"><span class="lbl">Suggest</span><div class="up-pick" data-upick="${i}" style="flex:1;min-width:0"></div></div>
        <div class="promo-top"><input class="grow" data-utext value="${esc(r.text || '')}" maxlength="60" placeholder="Message (optional), e.g. Perfect with your coffee" aria-label="Message">
          <label class="switchrow sm"><input type="checkbox" class="toggle" data-uactive ${r.active !== false ? 'checked' : ''}> ${r.active !== false ? 'On' : 'Off'}</label>
          <button type="button" class="linkbtn bad" data-urm>Remove</button></div>
      </div>`).join('') || '<p class="hint">No suggestions of your own yet. Tap "+ Add a suggestion", e.g. Iced Coffee → Cookie, Brownie.</p>';
    upPickers = upDraft.map((r, i) => { const pk = itemPicker($(`[data-upick="${i}"]`)); pk.fill(r.suggestIds); return pk; });
  }
  $('#upRules').addEventListener('click', e => {
    const card = e.target.closest('[data-ui]'); if (!card) return;
    const i = +card.dataset.ui, r = upDraft[i];
    const c = e.target.closest('[data-ucat]');
    if (c) { const k = c.dataset.ucat; r.whenCats = r.whenCats.includes(k) ? r.whenCats.filter(x => x !== k) : [...r.whenCats, k]; c.setAttribute('aria-pressed', r.whenCats.includes(k)); }
    if (e.target.closest('[data-urm]')) { upPickers.forEach((pk, j) => { upDraft[j].suggestIds = [...pk.set]; }); upDraft.splice(i, 1); upPickers = []; drawUpRules(); }
  });
  $('#upRules').addEventListener('input', e => { const card = e.target.closest('[data-ui]'); if (!card) return; const r = upDraft[+card.dataset.ui]; if (e.target.matches('[data-utext]')) r.text = e.target.value; if (e.target.matches('[data-uactive]')) r.active = e.target.checked; });
  $('#upAdd').onclick = () => { upPickers.forEach((pk, j) => { upDraft[j].suggestIds = [...pk.set]; }); upDraft.push({ whenCats: [], whenIds: [], suggestIds: [], text: '', active: true }); upPickers = []; drawUpRules(); };
  const saveUpsell = async (rulesToo = true) => {
    upPickers.forEach((pk, j) => { if (upDraft[j]) upDraft[j].suggestIds = [...pk.set]; });
    const body = { enabled: $('#upOn').checked, auto: $('#upAuto').checked, onlyCats: upOnly || [], ...(rulesToo ? { rules: upDraft } : {}) };
    if (await saveSettings({ upsell: body }, 'Suggestions saved')) { if (rulesToo) { upDraft = null; upPickers = []; renderUpsellBox(); } loadCatalog(); }
  };
  $('#upSave').onclick = () => saveUpsell(true);
  $('#upOnly').addEventListener('click', e => { const b = e.target.closest('[data-uonly]'); if (!b) return; const k = b.dataset.uonly; upOnly = upOnly.includes(k) ? upOnly.filter(x => x !== k) : [...upOnly, k]; b.setAttribute('aria-pressed', upOnly.includes(k)); saveUpsell(false); });
  $('#upOn').onchange = () => saveUpsell(false); $('#upAuto').onchange = () => saveUpsell(false);

  // ===================================================================== NIGHTLY SUMMARY
  function renderSummaryBox() {
    const S = settings.summary || {}, I = settings.integration || {};
    $('#sumToggle').checked = !!S.enabled;
    if (document.activeElement !== $('#sumEmails')) $('#sumEmails').value = (S.emails || []).join(', ');
    $('#sumStatus').innerHTML = !I.email ? '⚠️ Email isn\'t connected yet: add <code>RESEND_API_KEY</code> in Vercel (see SETUP.md, "Nightly summary email").'
      : !I.cron ? '⚠️ Add <code>CRON_SECRET</code> in Vercel so the nightly email runs by itself. "Send now" already works.'
      : S.enabled ? '✅ On. The next summary arrives tomorrow around 4–5 AM.' : 'Email is connected. Switch it on to get a summary every night.';
    $('#sumSend').disabled = !I.email;
  }
  const saveSummary = () => saveSettings({ summary: { enabled: $('#sumToggle').checked, emails: $('#sumEmails').value } }, 'Summary settings saved');
  $('#sumToggle').onchange = saveSummary;
  $('#saveSummary').onclick = saveSummary;
  $('#sumSend').onclick = async () => {
    $('#sumSend').disabled = true;
    try { const r = await api('/api/staff/summary', { method: 'POST', body: {} }); toast(`Summary for ${r.date} sent to ${r.to.join(', ')}`); } catch (err) { fail(err); }
    $('#sumSend').disabled = false;
  };

  // ===================================================================== ACTIVITY LOG
  let acPage = 1, acData = null, acTimer;
  const ACT = {
    'product.price': 'Changed price / cost', 'product.edit': 'Edited product', 'product.add': 'Added product', 'product.delete': 'Deleted product', 'product.photo': 'Product photo',
    'addon.price': 'Changed add-on price', 'addon.edit': 'Edited add-on', 'addon.add': 'Added add-on', 'addon.delete': 'Deleted add-on',
    'order.cancel': 'Cancelled order', 'order.void': 'Voided paid order', 'order.refund': 'Refunded order', 'payment.confirm': 'Confirmed GCash/Maya payment', 'payment.reject': 'Rejected payment',
    'pos.discount': 'Gave a discount', 'cash.in': 'Cash in', 'cash.out': 'Cash out', 'shift.open': 'Opened shift', 'shift.close': 'Closed shift', 'shift.reopen': 'Reopened a shift', 'cash.edit': 'Edited cash in/out', 'cash.delete': 'Deleted cash in/out',
    'expense.add': 'Added expense', 'expense.delete': 'Deleted expense', stock: 'Changed stock',
    'settings.ordering': 'Online ordering / payments', 'settings.qr': 'GCash QR', 'settings.delivery': 'Delivery settings', 'settings.hours': 'Opening hours', 'settings.promos': 'Happy hour & promos', 'settings.summary': 'Summary email',
    'report.export': 'Downloaded a report', 'salesreport.open': 'Started a shift sales report', 'salesreport.submit': 'Submitted a shift sales report', 'salesreport.review': 'Reviewed a shift sales report', 'salesreport.reopen': 'Reopened a shift sales report', 'supply.add': 'Added a supply', 'supply.edit': 'Changed a supply', 'supply.move': 'Supply stock', 'settings.loyalty': 'Stamp card settings', 'settings.upsell': 'Cart suggestions', 'loyalty.adjust': 'Changed stamps by hand', 'loyalty.attach': 'Added a stamp to an order', 'attendance.settings': 'Attendance rules', 'attendance.schedule': 'Employee schedule', 'attendance.edit': 'Fixed attendance', 'attendance.delete': 'Deleted attendance', 'dtr.export': 'Downloaded DTR', 'schedule.add': 'Added a schedule', 'schedule.edit': 'Edited a schedule', 'schedule.delete': 'Deleted a schedule', 'schedule.default': 'Changed the default schedule', 'schedule.assign': 'Assigned a schedule', 'schedule.day': 'Changed one day\'s schedule', 'payroll.rate': 'Changed a salary rate', 'payroll.edit': 'Edited payroll', 'payroll.finalize': 'Finalized payroll', 'payroll.reopen': 'Reopened payroll', 'payroll.export': 'Downloaded payroll', 'settings.newsletter': 'Newsletter settings', 'news.export': 'Exported the newsletter list', 'news.remove': 'Removed a newsletter subscriber',
    'deal.add': 'Created Buy 1 Take 1 deal', 'deal.edit': 'Changed Buy 1 Take 1 deal', 'deal.delete': 'Deleted Buy 1 Take 1 deal',
    'code.add': 'Created promo code', 'code.edit': 'Changed promo code', 'code.delete': 'Deleted promo code',
    'user.add': 'Added staff', 'user.edit': 'Edited staff', 'user.delete': 'Deleted staff', 'user.password': 'Changed own password', login: 'Signed in', 'login.failed': 'Failed sign-in',
  };
  const WARN = new Set(['cash.delete', 'order.void', 'order.refund', 'expense.delete', 'product.delete', 'login.failed', 'payment.reject', 'user.delete', 'code.delete']);
  const MONEY_KEYS = new Set(['price', 'cost', 'cents', 'totalCents', 'openingCents', 'countedCents', 'expectedCents', 'overShortCents']);
  const LABEL = { viewOnly: 'View only', delta: 'Stamps',  label: 'Discount', channel: 'Works', maxUses: 'Max uses', startsOn: 'Starts', endsOn: 'Ends', hours: 'Hours', price: 'Price', cost: 'Cost', name: 'Name', cat: 'Category', hot: 'Hot', available: 'Available', low: 'Low-stock alert', grp: 'Applies to', active: 'Active', role: 'Role', username: 'Username', perms: 'Permissions', password: 'Password' };
  const val = (k, v) => (v == null || v === '' ? '—' : MONEY_KEYS.has(k) ? money(v) : k === 'cat' ? CAT[v] || v : k === 'channel' ? CHANNEL[v] || v : typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join(', ') : esc(String(v)));
  function acDetail(e) {
    const d = e.detail || {};
    const mv = m => m ? `${m.kind === 'in' ? 'In +' : 'Out −'}${money(m.cents)} ${esc(m.category || '')}${m.note ? ' · ' + esc(m.note) : ''}` : '—';
    if (e.action === 'cash.edit') return `${mv(d.before)} → <b>${mv(d.after)}</b>`;
    if (e.action === 'cash.delete') return `${mv(d)}${d.reason ? ' · Reason: ' + esc(d.reason) : ''}`;
    if (e.action.startsWith('settings.')) {
      const t = d.to || {};
      if (e.action === 'settings.promos') return (t.promos || []).map(p => `${esc(p.name)} ${p.pct}% ${p.active ? '' : '(off)'}`).join(', ') || 'All promos removed';
      if (e.action === 'settings.hours') return `Hours ${t.hours?.enabled === false ? 'switched off' : 'updated'}${(t.hours?.special || []).length ? ' · special days: ' + t.hours.special.map(x => `${x.date}${x.closed ? ' closed' : ` ${t12(x.open)}–${t12(x.close)}`}`).join(', ') : ''}`;
      if (e.action === 'settings.ordering') return Object.keys(t).filter(k => JSON.stringify(t[k]) !== JSON.stringify(d.from?.[k])).map(k => `${{ accepting: 'Online orders', payOnline: 'PayMongo', payCounter: 'Pay at counter' }[k]}: ${t[k] ? 'on' : 'off'}`).join(', ');
      if (e.action === 'settings.summary') return `${t.summary?.enabled ? 'On' : 'Off'} · ${esc((t.summary?.emails || []).join(', '))}`;
      return 'Updated';
    }
    return Object.entries(d).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => Array.isArray(v) && v.length === 2 && k !== 'perms'
      ? `${LABEL[k] || k}: ${val(k, v[0])} → <b>${val(k, v[1])}</b>`
      : k === 'perms' ? 'Permissions changed' : `${LABEL[k] || ({ totalCents: 'Order total', reason: 'Reason', reference: 'Ref', description: 'For', date: 'Dated', type: 'Type', note: 'Note', customer: 'Customer', openingCents: 'Opening', countedCents: 'Counted', expectedCents: 'Expected', overShortCents: 'Over/short', from: 'From', to: 'To', kb: 'Size (KB)', removed: 'Removed', closedFor: 'For' }[k] || k)}: ${val(k, v)}`).join(' · ');
  }
  async function loadActivity() {
    if (!can('audit')) return;
    const q = new URLSearchParams({ page: acPage });
    for (const [k, id] of [['type', '#acType'], ['user', '#acUser'], ['from', '#acFrom'], ['to', '#acTo'], ['q', '#acQ']]) if ($(id).value) q.set(k, $(id).value);
    try { acData = await api('/api/staff/activity?' + q); } catch (e) { return fail(e); }
    const cur = $('#acUser').value;
    $('#acUser').innerHTML = '<option value="">Everyone</option>' + acData.people.map(p => `<option value="${esc(p.id)}" ${p.id === cur ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    $('#acRows').innerHTML = acData.entries.map(e => `<tr class="${WARN.has(e.action) ? 'warn-row' : ''}">
      <td class="when">${fmtDT(e.at)}</td><td>${esc(e.userName || '—')}</td>
      <td><b>${esc(ACT[e.action] || e.action)}</b>${e.target ? `<br><small>${esc(e.target)}</small>` : ''}</td>
      <td class="ac-detail">${acDetail(e)}</td></tr>`).join('') || '<tr><td colspan="4" class="hint">Nothing recorded for these filters yet.</td></tr>';
    $('#acInfo').textContent = `Page ${acData.page} of ${acData.pages} · ${acData.total} entries`;
    $('#acPrev').disabled = acData.page <= 1; $('#acNext').disabled = acData.page >= acData.pages;
  }
  ['#acType', '#acUser', '#acFrom', '#acTo'].forEach(id => $(id).addEventListener('change', () => { acPage = 1; loadActivity(); }));
  $('#acQ').addEventListener('input', () => { clearTimeout(acTimer); acTimer = setTimeout(() => { acPage = 1; loadActivity(); }, 300); });
  $('#acPrev').onclick = () => { acPage = Math.max(1, acPage - 1); loadActivity(); };
  $('#acNext').onclick = () => { acPage++; loadActivity(); };

  // ===================================================================== USERS
  let usersData = null, editUser = null;
  async function loadUsers() { try { usersData = await api('/api/staff/users'); renderUsers(); } catch (e) { fail(e); } }
  function renderUsers() {
    $('#userRows').innerHTML = usersData.users.map(u => `<tr><td><b>${esc(u.name)}</b>${u.id === me.user.id ? ' <small class="hint">(you)</small>' : ''}${u.mustChangePassword ? ' <small class="att-chip warn" title="Still using the temporary password you gave them">temporary password</small>' : ''}</td><td class="mono">${esc(u.username)}</td>
      <td>${esc(usersData.roles[u.role]?.label || u.role)}</td><td class="perm-chips">${u.perms.map(p => (u.viewOnly || []).includes(p) ? `<span class="ro" title="View only">👁 ${esc(p.replace('_', ' '))}</span>` : `<span>${esc(p.replace('_', ' '))}</span>`).join('')}${u.shiftReport ? '<span class="loc-chip">🧾 shift report</span>' : ''}${u.email ? '<span class="loc-chip">✉️ email</span>' : ''}${(usersData.restrictedLocations || []).filter(l => u.role === 'admin' || (u.locs || []).includes(l.key)).map(l => `<span class="loc-chip">📍 ${esc(l.name)}</span>`).join('')}</td>
      <td>${u.active ? '<span class="pill paid">Active</span>' : '<span class="pill cancelled">Off</span>'}</td><td class="when">${u.lastLogin ? fmtDT(u.lastLogin) : 'never'}</td>
      <td>${me.user.role !== 'admin' && (u.role === 'admin' || u.role === 'subadmin') ? '<small class="hint">Super admin only</small>' : `<button class="linkbtn" type="button" data-edit-user="${esc(u.id)}">Edit</button>`}</td></tr>`).join('');
  }
  function drawPerms(role, list, ro = []) {
    const all = role === 'admin', boss = me.user.role === 'admin';
    $('#udPerms').innerHTML = `<legend>${all ? 'Can do (super admins can do everything)' : 'Can do'}</legend>` + Object.entries(usersData.permLabels).map(([k, v]) => {
      const on = all || list.includes(k);
      return `<label class="perm-row"><input type="checkbox" value="${k}" ${on ? 'checked' : ''} ${all ? 'disabled' : ''}> <span>${esc(v)}</span>${boss && !all ? `<span class="ro-tog" ${on ? '' : 'hidden'}><input type="checkbox" data-ro="${k}" ${ro.includes(k) ? 'checked' : ''} aria-label="View only: ${esc(v)}"> 👁 View only</span>` : ''}</label>`;
    }).join('');
    $('#udRoHint').hidden = !(boss && !all);
  }
  $('#udPerms').addEventListener('change', e => { const i = e.target; if (i.dataset.ro !== undefined) return; const t = i.closest('label')?.querySelector('.ro-tog'); if (t) t.hidden = !i.checked; });
  function openUser(u) {
    editUser = u || null;
    $('#udTitle').textContent = u ? `Edit ${u.name}` : 'Add staff';
    $('#udName').value = u?.name || ''; $('#udUser').value = u?.username || ''; $('#udPass').value = '';
    $('#udPassL').textContent = u ? 'New password (leave empty to keep)' : 'Password';
    $('#udRole').value = u?.role || 'cashier'; $('#udActive').checked = u ? u.active : true;
    drawPerms($('#udRole').value, u ? u.perms : usersData.roles.cashier.perms, u ? u.viewOnly || [] : []);
    // only a super admin can make (or see the option to make) admins
    $$('#udRole option').forEach(o => { o.hidden = o.disabled = (o.value === 'admin' || o.value === 'subadmin') && me.user.role !== 'admin'; });
    // admin-only locations (New Road): only an admin can see and change who may use them
    const RL = usersData.restrictedLocations || [];
    $('#udLocs').hidden = !(me.user.role === 'admin' && RL.length);
    $('#udSr').hidden = me.user.role !== 'admin'; // only an admin hands out shift sales reports
    $('#udEmailBox').hidden = me.user.role !== 'admin'; $('#udEmail').value = u?.email || ''; // payslips go there, so only an admin sets it
    $('#udSrOn').checked = !!(u && (u.role === 'admin' || u.shiftReport)); $('#udSrOn').disabled = u?.role === 'admin';
    $('#udLocList').innerHTML = RL.map(l => `<label><input type="checkbox" value="${esc(l.key)}" ${u && (u.role === 'admin' || (u.locs || []).includes(l.key)) ? 'checked' : ''} ${u?.role === 'admin' ? 'disabled' : ''}> ${esc(l.name)}${u?.role === 'admin' ? ' <small class="hint">(admins always)</small>' : ''}</label>`).join('');
    $('#udDelete').hidden = !u || u.id === me.user.id; $('#udDelete').textContent = 'Delete account'; delete $('#udDelete').dataset.armed;
    $('#udNote').textContent = ''; $('#userDlg').showModal();
  }
  $('#udRole').onchange = () => { const r = usersData.roles[$('#udRole').value]; drawPerms($('#udRole').value, r.perms, r.viewOnly ? r.perms : []); };
  $('#newUserBtn').onclick = () => openUser(null);
  $('#userRows').addEventListener('click', e => { const b = e.target.closest('[data-edit-user]'); if (b) openUser(usersData.users.find(u => u.id === b.dataset.editUser)); });
  $('#udClose').onclick = () => $('#userDlg').close();
  $('#userForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = { name: $('#udName').value, username: $('#udUser').value, role: $('#udRole').value, active: $('#udActive').checked, perms: $$('#udPerms input[value]:checked').map(i => i.value) };
    if (me.user.role === 'admin' && body.role !== 'admin') body.viewOnly = $$('#udPerms input[data-ro]:checked').map(i => i.dataset.ro).filter(k => body.perms.includes(k));
    if ($('#udPass').value) body.password = $('#udPass').value;
    if (!$('#udLocs').hidden) body.locs = [...document.querySelectorAll('#udLocList input:checked:not(:disabled)')].map(i => i.value);
    if (!$('#udSr').hidden && !$('#udSrOn').disabled) body.shiftReport = $('#udSrOn').checked;
    if (!$('#udEmailBox').hidden) body.email = $('#udEmail').value.trim();
    try {
      if (editUser) await api('/api/staff/users', { method: 'PUT', body: { id: editUser.id, ...body } });
      else { if (!body.password) throw new Error('Set a password for the new account.'); await api('/api/staff/users', { method: 'POST', body }); }
      $('#userDlg').close(); toast(editUser ? 'Saved' : `${body.name} can now sign in as ${body.username.toLowerCase()}`); loadUsers();
    } catch (err) { $('#udNote').textContent = err.message; $('#udNote').classList.add('err'); }
  });
  $('#udDelete').onclick = async () => {
    const b = $('#udDelete');
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; return; }
    try { await api('/api/staff/users', { method: 'DELETE', body: { id: editUser.id } }); $('#userDlg').close(); toast('Account deleted. Their past sales keep their name.'); loadUsers(); } catch (err) { $('#udNote').textContent = err.message; }
  };

  // ===================================================================== live updates
  // New data (menu, prices, stock, settings) → refresh quietly. New deployment → reload when idle.
  let firstBuild = null, dataV = null, reloadWanted = false;
  function checkUpdates(d) {
    if (d.v && dataV && d.v !== dataV) { dataV = d.v; loadCatalog(); loadSettings(); }
    else if (d.v) dataV = d.v;
    if (d.build && firstBuild && d.build !== firstBuild) reloadWanted = true;
    maybeReload();
  }
  function maybeReload() {
    if (!reloadWanted) return;
    const busyNow = document.querySelector('dialog[open]') || posBusy || drawer.classList.contains('open') || msgPanel.classList.contains('open')
      || (document.activeElement && document.activeElement.matches('input,textarea,select'));
    if (busyNow && !document.hidden) return;
    location.reload(); // POS ticket is saved and comes back after the reload
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && me) { if (resting) { lastTouch = Date.now(); wakeBoard(); } else refreshBoard(); } });

  setInterval(renderBoard, 30000); // keep "in X min" fresh
  api('/api/staff/login').then(d => d.signedIn ? showApp(d) : showLogin()).catch(showLogin);
})();
