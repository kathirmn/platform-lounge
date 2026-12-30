/* global window, document, localStorage */
(function () {
  try {
    var pref = localStorage.getItem('platform-lounge-theme') || 'system';
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themePreference = pref;
  } catch {
    // Storage is blocked: keep the default theme.
  }
})();
