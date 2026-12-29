/**
 * ui/theme-init.js
 * Early Light-first theme initializer shared by Hub, Web Demo, and Extension Popup.
 * External script (zero inline JS) for strict MV3 CSP compliance and zero theme flash.
 */
(function () {
  try {
    var saved = localStorage.getItem('xbh_theme');
    document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
  } catch (_) {
    document.documentElement.dataset.theme = 'light';
  }
})();
