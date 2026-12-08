// "Install the app" for the staff screens and the employee portal (Android: one tap · iPhone: Share → Add to Home Screen).
// <script src="/js/install.js" data-app="Staff" defer>  ·  any element with [data-install] opens it
(() => {
  const app = document.currentScript?.dataset.app || 'Staff', home = location.pathname.startsWith('/portal') ? '/portal' : '/staff';
  const UA = navigator.userAgent;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /android/i.test(UA), isPhone = isIOS || isAndroid || /mobile/i.test(UA);
  const inApp = /FBAN|FBAV|FB_IAB|FBIOS|Messenger|Instagram|Line\/|TikTok|; wv\)/i.test(UA);
  const safari = isIOS && !/CriOS|EdgiOS|FxiOS|OPiOS/i.test(UA), samsung = /SamsungBrowser/i.test(UA);
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  let evt = null;
  document.documentElement.classList.toggle('is-app', standalone);
  const can = () => !standalone && (isPhone || !!evt);
  const show = () => document.querySelectorAll('[data-install]').forEach((b) => { b.hidden = !can(); });

  // the "how to" window (made here so both pages share it)
  const dlg = document.createElement('dialog');
  dlg.className = 'inst-dlg'; dlg.setAttribute('aria-labelledby', 'instTitle');
  dlg.innerHTML = `<div class="dlg"><div class="qr-head"><h3 id="instTitle">📲 Install ${app === 'Portal' ? 'the portal' : 'the staff app'}</h3><button class="x" type="button" data-inst-x aria-label="Close">×</button></div>
    <p class="hint">Opens straight from your home screen, full screen, no typing the address or searching on Google.</p><ol class="inst-steps"></ol>
    <p class="hint inst-note">You'll sign in once inside the app.</p><button class="btn" type="button" data-inst-x>Got it</button></div>`;
  addEventListener('DOMContentLoaded', () => document.body.appendChild(dlg));
  const share = '<b>Share</b> <span aria-hidden="true">⬆︎</span>';
  const steps = () => inApp ? [`This page is open inside another app. Open it in ${isIOS ? 'Safari' : 'Chrome'} first (⋯ menu → <b>Open in browser</b>), then tap Install again.`]
    : isIOS && !safari ? ['On iPhone, use <b>Safari</b>: open this page in Safari, then:', `Tap ${share} → <b>Add to Home Screen</b> → <b>Add</b>.`]
    : isIOS ? [`Tap ${share} at the bottom of the screen (top right on iPad).`, 'Scroll down and tap <b>Add to Home Screen</b> ➕.', `Tap <b>Add</b>. "${app === 'Portal' ? 'D. Portal' : 'D. Staff'}" is now on your home screen.`]
    : samsung ? ['Tap the <b>≡</b> menu at the bottom right.', 'Tap <b>Add page to</b> → <b>Home screen</b> (or <b>Install</b>).', 'Tap <b>Add</b>.']
    : isAndroid ? ['Tap the <b>⋮</b> menu at the top right of Chrome.', 'Tap <b>Install app</b> (or <b>Add to Home screen</b>).', 'Tap <b>Install</b>.']
    : ['Open this page on your phone or tablet, then tap <b>📲 Install</b>.', 'iPhone: Safari → Share → <b>Add to Home Screen</b>. Android: Chrome → ⋮ → <b>Install app</b>.'];
  async function open() {
    if (evt) { const e = evt; evt = null; e.prompt(); await e.userChoice.catch(() => null); show(); return; }
    dlg.querySelector('.inst-steps').innerHTML = steps().map((s) => `<li>${s}</li>`).join('');
    dlg.showModal();
  }
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); evt = e; show(); });
  addEventListener('appinstalled', () => { evt = null; store.set(`dd-inst-${home}`, '1'); show(); });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-install]')) { e.preventDefault(); open(); }
    if (e.target.closest('[data-inst-x]')) dlg.close();
    if (e.target.closest('[data-inst-later]')) { store.set(`dd-inst-later-${home}`, String(Date.now())); document.querySelectorAll('.inst-bar').forEach((b) => { b.hidden = true; }); }
  });
  // phones: a small reminder bar once, then again a week after "Not now"
  addEventListener('DOMContentLoaded', () => {
    show();
    const later = Number(store.get(`dd-inst-later-${home}`) || 0);
    if (isPhone && !standalone && Date.now() - later > 7 * 864e5) document.querySelectorAll('.inst-bar').forEach((b) => { b.hidden = false; });
  });
})();
