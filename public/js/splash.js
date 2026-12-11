/* Safety net: the loading screen always goes away (after 7 s at most, or right away if the page script fails),
   so customers can still see the menu even if something goes wrong. */
(function () {
  function bye() { var el = document.getElementById('splash'); if (!el || el.className.indexOf('out') > -1) return; el.className += ' out'; setTimeout(function () { el.remove && el.remove(); }, 800); }
  setTimeout(bye, 7000);
  window.addEventListener('error', function () { setTimeout(bye, 300); });
})();
