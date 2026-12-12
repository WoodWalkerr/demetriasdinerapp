(() => {
  // Seasonal look: html[data-season], a banner on the website, and gentle falling snow / hearts / sparkles.
  const FX = { christmas: ['❄', '❅', '❆'], newyear: ['✦', '✧', '✨'], valentines: ['♥', '♥', '♡'], summer: ['✦', '☀', '✧'], rainy: ['💧', '·', '💧'], halloween: ['🦇', '✦', '🍂'] };
  const site = !/^\/(staff|portal)/.test(location.pathname);
  const calm = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  const store = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch { return null; } return null; };
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let cur = '';

  function clear() {
    document.documentElement.removeAttribute('data-season');
    document.querySelectorAll('.season-banner, .season-fx, .season-chip, .season-deco').forEach((e) => e.remove());
    document.getElementById('fab')?.classList.remove('xmas-fab', 'season-fab');
    cur = '';
  }

  function apply(s) {
    const sig = s ? `${s.key}|${s.title}|${s.text}|${s.effects}` : '';
    if (sig === cur) return;
    clear();
    if (!s || !s.key) return;
    cur = sig;
    document.documentElement.dataset.season = s.key;
    if (!site) { // staff app and portal: a small icon by the logo, no banner or effects (keeps the POS calm)
      document.querySelectorAll('.logo').forEach((l) => { const c = el('span', 'season-chip', esc(s.icon)); c.setAttribute('aria-hidden', 'true'); l.appendChild(c); });
      return;
    }
    if (store('ddSeasonHide') !== sig) {
      const b = el('div', 'season-banner');
      b.setAttribute('role', 'region'); b.setAttribute('aria-label', 'Seasonal message');
      b.innerHTML = `<div class="wrap season-in"><span class="season-ico" aria-hidden="true">${esc(s.icon)}</span>
        <p><b>${esc(s.title)}</b>${s.text ? ` <span>${esc(s.text)}</span>` : ''}</p>
        ${s.link ? `<a class="season-go" href="${esc(s.link)}">Order now →</a>` : ''}
        <button class="season-x" type="button" aria-label="Hide this message">×</button></div>`;
      b.querySelector('.season-x').onclick = () => { store('ddSeasonHide', sig); b.remove(); };
      const header = document.querySelector('header');
      header ? header.parentNode.insertBefore(b, header) : document.body.prepend(b);
    }
    if (s.effects !== false && !calm()) {
      const f = el('div', 'season-fx'); f.setAttribute('aria-hidden', 'true');
      const set = FX[s.key] || FX.newyear, n = s.key === 'christmas' ? (innerWidth < 600 ? 22 : 40) : (innerWidth < 600 ? 12 : 20);
      for (let i = 0; i < n; i++) {
        const p = el('i', '', set[i % set.length]);
        p.style.left = (Math.random() * 100).toFixed(1) + '%';
        p.style.fontSize = (innerWidth < 600 ? 8 + Math.random() * 8 : 10 + Math.random() * 12).toFixed(0) + 'px';
        p.style.animationDuration = (9 + Math.random() * 10).toFixed(1) + 's';
        p.style.animationDelay = (-Math.random() * 18).toFixed(1) + 's';
        p.style.setProperty('--drift', ((Math.random() - 0.5) * 80).toFixed(0) + 'px');
        p.style.opacity = (0.3 + Math.random() * 0.35).toFixed(2);
        f.appendChild(p);
      }
      document.body.appendChild(f);
    }
    if (s.key === 'christmas') christmas(s.effects !== false && !calm());
    else if (PROPS[s.key]) festive(s, s.effects !== false && !calm());
  }

  // ---- Christmas extras on the website: Santa hats on the cats, twinkling lights, snowy hero and footer, festive cart button
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  function hat(parent, d) { // d: {x1, x2, y, peakX, peakY, pom, band}
    const g = svgEl('g', { class: 'season-deco xmas-hat', 'aria-hidden': 'true' });
    g.appendChild(svgEl('path', { d: `M${d.x1} ${d.y} Q${(d.x1 + d.x2) / 2} ${d.peakY - 6} ${d.peakX} ${d.peakY} Q${(d.x1 + d.x2) / 2 + (d.x2 - d.x1) * 0.18} ${d.y - (d.y - d.peakY) * 0.35} ${d.x2} ${d.y} Z`, class: 'xh-red' }));
    g.appendChild(svgEl('rect', { x: d.x1 - d.band * 0.4, y: d.y - d.band * 0.55, width: d.x2 - d.x1 + d.band * 0.8, height: d.band, rx: d.band / 2, class: 'xh-fur' }));
    g.appendChild(svgEl('circle', { cx: d.peakX, cy: d.peakY, r: d.pom, class: 'xh-fur' }));
    parent.appendChild(g);
  }
  function christmas(fx) {
    const logo = document.querySelector('header .logo svg');
    if (logo) hat(logo, { x1: 10, x2: 30, y: 13.5, peakX: 35, peakY: 3, pom: 3, band: 4 });
    const cat = document.querySelector('.stage svg.cup .cat');
    if (cat) hat(cat, { x1: 126, x2: 222, y: 84, peakX: 262, peakY: 26, pom: 13, band: 18 });
    const header = document.querySelector('body > header');
    if (header) {
      const l = el('div', 'season-deco xmas-lights'); l.setAttribute('aria-hidden', 'true');
      const n = Math.max(10, Math.min(28, Math.round(innerWidth / 56)));
      for (let i = 0; i < n; i++) { const b = el('i', 'b' + (i % 4)); b.style.animationDelay = ((i % 5) * 0.37).toFixed(2) + 's'; l.appendChild(b); }
      header.appendChild(l);
    }
    const hero = document.querySelector('.hero');
    if (hero) {
      const g = el('div', 'season-deco xmas-ground'); g.setAttribute('aria-hidden', 'true');
      g.innerHTML = '<svg viewBox="0 0 1200 70" preserveAspectRatio="none"><path d="M0 40 Q80 10 170 32 T360 26 T560 34 T760 22 T960 34 T1200 24 V70 H0 Z"/></svg>';
      hero.appendChild(g);
    }
    const foot = document.querySelector('body > footer');
    if (foot) {
      const f = el('div', 'season-deco xmas-foot', '<svg viewBox="0 0 1200 60" preserveAspectRatio="none" aria-hidden="true"><path d="M0 60 V30 Q150 0 300 26 T600 22 T900 28 T1200 18 V60 Z"/></svg><p>🎄 Merry Christmas and happy holidays from all of us at Demetria\'s! ✨</p>');
      foot.prepend(f);
    }
    const fab = document.getElementById('fab');
    if (fab) fab.classList.add('xmas-fab');
    if (fx) document.querySelector('.season-fx')?.classList.add('xmas-snow');
  }

  // ---- Other seasons: a prop on the cats (static) plus an animated 3D scene behind the hero (motion only)
  const svgHTML = (parent, html, cls) => { const g = svgEl('g', { class: 'season-deco ' + cls, 'aria-hidden': 'true' }); g.innerHTML = html; parent.appendChild(g); return g; };
  const HEART = 'M0 -6 C-4 -14 -16 -10 -14 -1 C-12 6 -4 10 0 16 C4 10 12 6 14 -1 C16 -10 4 -14 0 -6 Z';
  const PROPS = { // drawn in the hero cat's coordinates (ears at y 52, eyes at 157/193, 104)
    newyear: `<path class="p-gold" d="M146 80 L174 18 L202 80 Z"/><path class="p-stripe" d="M155 60 L193 60 L189 68 L159 68 Z M164 40 L184 40 L181 47 L167 47 Z"/><rect class="p-band" x="140" y="76" width="68" height="10" rx="5"/><circle class="p-pom" cx="174" cy="16" r="8"/>`,
    valentines: `<g transform="translate(234 70) rotate(14) scale(1.15)"><path class="p-heart" d="${HEART}"/></g><ellipse class="p-blush" cx="140" cy="118" rx="8" ry="4"/><ellipse class="p-blush" cx="210" cy="118" rx="8" ry="4"/>`,
    summer: `<rect class="p-lens" x="141" y="94" width="32" height="20" rx="8"/><rect class="p-lens" x="177" y="94" width="32" height="20" rx="8"/><path class="p-frame" d="M173 100 Q175 96 177 100 M141 100 L131 96 M209 100 L219 96"/><path class="p-shine" d="M147 99 l8 0 M183 99 l8 0"/>`,
    rainy: `<path class="p-umb" d="M96 64 Q174 -14 252 64 Q232 52 213 64 Q193 52 174 64 Q155 52 135 64 Q116 52 96 64 Z"/><path class="p-umb2" d="M174 25 Q160 40 155 64 M174 25 Q188 40 193 64"/><path class="p-pole" d="M174 16 L174 25"/>`,
    halloween: `<ellipse class="p-witch" cx="174" cy="78" rx="62" ry="11"/><path class="p-witch" d="M140 76 L162 26 Q170 6 200 2 Q182 18 186 36 L208 76 Z"/><rect class="p-hband" x="146" y="62" width="56" height="10" rx="2"/><rect class="p-buckle" x="167" y="60" width="14" height="14" rx="2"/>`,
  };
  const FOOT = { newyear: '🎆 Happy New Year from all of us at Demetria\'s! ✨', valentines: '💝 Sending love from all of us at Demetria\'s!', summer: '☀️ Stay cool this summer, from all of us at Demetria\'s!', rainy: '🌧️ Cozy drinks for rainy days, from all of us at Demetria\'s!', halloween: '🎃 Happy Halloween from all of us at Demetria\'s! 🦇' };
  const R = (a, b) => a + Math.random() * (b - a);

  function scene(key) {
    const sc = el('div', 'season-deco season-scene sc-' + key); sc.setAttribute('aria-hidden', 'true');
    const phone = innerWidth < 700;
    if (key === 'newyear') {
      const now = new Date(Date.now() + 8 * 3600e3), y = now.getUTCFullYear() + (now.getUTCMonth() === 11 ? 1 : 0);
      sc.innerHTML = `<div class="ny-year"><b>${String(y).split('').map((d, i) => `<span style="--i:${i}">${d}</span>`).join('')}</b></div>`;
      const spots = phone ? [[18, 22], [80, 14], [62, 40]] : [[8, 18], [46, 10], [90, 22], [70, 48], [28, 60]];
      spots.forEach(([x, top], k) => {
        const fw = el('div', 'fw fw' + (k % 3)); fw.style.left = x + '%'; fw.style.top = top + '%'; fw.style.animationDelay = (k * 0.7).toFixed(1) + 's';
        for (let i = 0; i < 14; i++) { const r = el('i'); r.style.setProperty('--a', (i * 360 / 14) + 'deg'); r.style.animationDelay = fw.style.animationDelay; fw.appendChild(r); }
        sc.appendChild(fw);
      });
    } else if (key === 'valentines') {
      for (let i = 0; i < (phone ? 7 : 12); i++) {
        const h = el('div', 'vh'); h.style.left = R(2, 96).toFixed(1) + '%'; h.style.setProperty('--s', R(0.6, 1.4).toFixed(2));
        h.style.animationDuration = R(9, 15).toFixed(1) + 's'; h.style.animationDelay = (-R(0, 14)).toFixed(1) + 's';
        h.innerHTML = `<i style="animation-duration:${R(3, 6).toFixed(1)}s"><svg viewBox="-17 -17 34 34"><path d="${HEART}"/></svg></i>`;
        sc.appendChild(h);
      }
    } else if (key === 'summer') {
      sc.innerHTML = '<div class="sun"><i class="rays"></i><i class="core"></i></div><div class="ball-wrap"><div class="ball"><i></i></div><div class="ball-shadow"></div></div>';
    } else if (key === 'rainy') {
      for (let i = 0; i < (phone ? 26 : 50); i++) {
        const d = el('i', 'drop'); d.style.left = R(-10, 105).toFixed(1) + '%';
        d.style.animationDuration = R(0.7, 1.3).toFixed(2) + 's'; d.style.animationDelay = (-R(0, 1.3)).toFixed(2) + 's'; d.style.height = R(18, 38).toFixed(0) + 'px';
        sc.appendChild(d);
      }
      for (let i = 0; i < (phone ? 3 : 6); i++) { const r = el('i', 'ripple'); r.style.left = R(5, 92).toFixed(1) + '%'; r.style.bottom = R(2, 14).toFixed(1) + '%'; r.style.animationDelay = (-R(0, 2.4)).toFixed(1) + 's'; sc.appendChild(r); }
    } else if (key === 'halloween') {
      const bat = '<svg viewBox="-30 -14 60 28"><g class="wl"><path d="M-3 -2 Q-14 -14 -28 -6 Q-22 -2 -24 4 Q-16 0 -12 6 Q-8 0 -3 4 Z"/></g><g class="wr"><path d="M3 -2 Q14 -14 28 -6 Q22 -2 24 4 Q16 0 12 6 Q8 0 3 4 Z"/></g><ellipse rx="5" ry="6"/><path d="M-4 -5 L-3 -10 L-1 -6 M4 -5 L3 -10 L1 -6"/></svg>';
      for (let i = 0; i < (phone ? 4 : 7); i++) {
        const b = el('div', 'bat'); b.style.top = R(4, 55).toFixed(1) + '%'; b.style.setProperty('--s', R(0.7, 1.3).toFixed(2));
        b.style.animationDuration = R(10, 18).toFixed(1) + 's'; b.style.animationDelay = (-R(0, 18)).toFixed(1) + 's';
        b.innerHTML = `<i>${bat}</i>`; sc.appendChild(b);
      }
      sc.insertAdjacentHTML('beforeend', '<div class="pumpkin"><svg viewBox="0 0 120 100"><path class="stem" d="M56 20 Q58 6 68 4 L70 10 Q63 12 63 22 Z"/><ellipse class="pk" cx="34" cy="60" rx="28" ry="36"/><ellipse class="pk" cx="86" cy="60" rx="28" ry="36"/><ellipse class="pk pk2" cx="60" cy="60" rx="30" ry="38"/><path class="face" d="M38 48 L48 38 L54 52 Z M82 48 L72 38 L66 52 Z M58 58 L62 58 L60 64 Z M34 70 Q60 92 86 70 L80 74 L74 70 L67 76 L60 71 L53 76 L46 70 L40 74 Z"/></svg></div>');
    }
    return sc;
  }

  function festive(s, motion) {
    const cat = document.querySelector('.stage svg.cup .cat');
    if (cat) svgHTML(cat, PROPS[s.key], 'sp sp-' + s.key);
    const logo = document.querySelector('header .logo svg');
    if (logo) svgHTML(logo, `<g transform="matrix(.207 0 0 .26 -16.25 -5.5)">${PROPS[s.key]}</g>`, 'sp sp-' + s.key);
    const hero = document.querySelector('.hero');
    if (hero && motion) hero.prepend(scene(s.key));
    const foot = document.querySelector('body > footer');
    if (foot && FOOT[s.key]) foot.prepend(el('p', 'season-deco season-foot', esc(FOOT[s.key])));
    const fab = document.getElementById('fab');
    if (fab) { fab.classList.add('season-fab'); fab.dataset.ico = s.icon || ''; }
  }

  async function refresh() {
    try {
      const pv = new URLSearchParams(location.search).get('season');
      const r = await fetch('/api/menu?season=1' + (pv ? '&preview=' + encodeURIComponent(pv) : ''), { credentials: 'same-origin' });
      if (r.ok) apply((await r.json()).season);
    } catch { /* offline: keep the current look */ }
  }

  window.DDSeason = { apply, refresh };
  // The website gets the theme with the menu (site.js calls apply); a preview link (?season=…) asks for that theme.
  if (!site || new URLSearchParams(location.search).get('season')) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh); else refresh();
    if (!site) setInterval(refresh, 30 * 60e3);
  }
})();
