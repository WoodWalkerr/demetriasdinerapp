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
    document.querySelectorAll('.season-banner, .season-fx, .season-chip').forEach((e) => e.remove());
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
      const set = FX[s.key] || FX.newyear, n = innerWidth < 600 ? 12 : 20;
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
