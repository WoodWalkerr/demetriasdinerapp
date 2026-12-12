// Seasonal looks for the website, staff app and portal (Staff → Settings → 🎨 Seasonal themes).
//   mode: 'auto' (by date) · 'off' · a theme key (show that one now, whatever the date)
//   Each theme: on, from / to (MM-DD, may wrap over New Year), banner title + text, link (optional, a #section or /path)
import { TZ } from './time.js';

export const SEASONS = {
  christmas:  { name: 'Christmas',      icon: '🎄' },
  newyear:    { name: 'New Year',       icon: '🎆' },
  valentines: { name: "Valentine's",    icon: '💝' },
  summer:     { name: 'Summer',         icon: '☀️' },
  rainy:      { name: 'Rainy season',   icon: '🌧️' },
  halloween:  { name: 'Halloween',      icon: '🎃' },
};

export const SEASON_DEFAULTS = {
  mode: 'auto', effects: true,
  themes: {
    christmas:  { on: true,  from: '12-01', to: '12-29', title: "Merry Christmas from Demetria's! 🎄", text: 'Cozy holiday drinks are here. Order ahead and skip the line.', link: '#menu' },
    newyear:    { on: true,  from: '12-30', to: '01-06', title: 'Happy New Year! 🎆', text: 'Start the year with your favourite drink.', link: '#menu' },
    valentines: { on: true,  from: '02-07', to: '02-15', title: "Happy Valentine's! 💝", text: 'Treat someone sweet: drinks for two.', link: '#menu' },
    summer:     { on: true,  from: '03-20', to: '05-31', title: 'Summer is here! ☀️', text: 'Ice-cold fruit sodas and frappes to beat the heat.', link: '#menu' },
    rainy:      { on: false, from: '07-01', to: '08-31', title: 'Rainy day? ☔', text: 'Warm up with a hot latte. We deliver!', link: '#menu' },
    halloween:  { on: false, from: '10-25', to: '10-31', title: 'Happy Halloween! 🎃', text: 'Spooky-good drinks all week.', link: '#menu' },
  },
};

const MMDD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export function shapeSeasons(x) {
  const out = { ...SEASON_DEFAULTS, ...(x || {}), themes: {} };
  for (const k of Object.keys(SEASONS)) out.themes[k] = { ...SEASON_DEFAULTS.themes[k], ...((x && x.themes && x.themes[k]) || {}) };
  if (out.mode !== 'auto' && out.mode !== 'off' && !SEASONS[out.mode]) out.mode = 'auto';
  return out;
}

export function checkSeasons(b, cur) {
  const err = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const n = shapeSeasons(cur);
  if (b.mode !== undefined) {
    if (b.mode !== 'auto' && b.mode !== 'off' && !SEASONS[b.mode]) err('Unknown theme.');
    n.mode = b.mode;
  }
  if (typeof b.effects === 'boolean') n.effects = b.effects;
  if (b.themes && typeof b.themes === 'object') {
    for (const [k, t] of Object.entries(b.themes)) {
      if (!SEASONS[k] || !t || typeof t !== 'object') continue;
      const c = { ...n.themes[k] };
      if (typeof t.on === 'boolean') c.on = t.on;
      for (const f of ['from', 'to']) if (t[f] !== undefined) {
        if (!MMDD.test(String(t[f]))) err(`${SEASONS[k].name}: dates are month-day, e.g. 12-01.`);
        c[f] = String(t[f]);
      }
      if (t.title !== undefined) c.title = clean(t.title, 80);
      if (t.text !== undefined) c.text = clean(t.text, 160);
      if (t.link !== undefined) {
        const l = clean(t.link, 120);
        if (l && !/^(#[\w-]+|\/[\w\-/#?=&.]*)$/.test(l)) err(`${SEASONS[k].name}: the button link must be a part of your site, like #menu.`);
        c.link = l;
      }
      if (!c.title) err(`${SEASONS[k].name}: add a banner title.`);
      n.themes[k] = c;
    }
  }
  return n;
}

const todayMMDD = (now = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, month: '2-digit', day: '2-digit' }).formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.month}-${p.day}`;
};
const inRange = (d, from, to) => (from <= to ? d >= from && d <= to : d >= from || d <= to);

/** Which theme shows right now (Manila date), or null. */
export function activeSeason(seasons, now = new Date()) {
  const s = shapeSeasons(seasons);
  if (s.mode === 'off') return null;
  if (s.mode !== 'auto') return s.mode;
  const d = todayMMDD(now);
  // the shortest matching range wins (e.g. Valentine's inside a long summer range)
  const hits = Object.entries(s.themes).filter(([, t]) => t.on && inRange(d, t.from, t.to))
    .map(([k, t]) => [k, t.from <= t.to ? dayNo(t.to) - dayNo(t.from) : 366 - dayNo(t.from) + dayNo(t.to)]);
  hits.sort((a, b) => a[1] - b[1]);
  return hits[0]?.[0] || null;
}
const dayNo = (mmdd) => { const [m, d] = mmdd.split('-').map(Number); return (m - 1) * 31 + d; };

/** What the website / apps need. */
export function publicSeason(seasons, now = new Date()) {
  const s = shapeSeasons(seasons), k = activeSeason(s, now);
  if (!k) return null;
  const t = s.themes[k];
  return { key: k, icon: SEASONS[k].icon, title: t.title, text: t.text, link: t.link || '', effects: s.effects };
}
