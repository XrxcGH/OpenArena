// Sets data-theme (mode) and data-colors (color theme) from the saved choice before the page paints, so the window never
// flashes. Iris is the default color theme; Graphite only when it was picked.
(function () {
  try {
    var t = localStorage.getItem('openarena.theme');
    var c = localStorage.getItem('openarena.colors');
    document.documentElement.setAttribute('data-theme', t === 'light' ? 'light' : 'dark');
    document.documentElement.setAttribute('data-colors', c === 'graphite' ? 'graphite' : 'iris');
    document.documentElement.style.colorScheme = t === 'light' ? 'light' : 'dark';
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('data-colors', 'iris');
  }
})();
