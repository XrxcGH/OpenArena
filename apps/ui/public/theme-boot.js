// Sets data-theme from the saved choice before the page paints, so the window never flashes.
(function () {
  try {
    var t = localStorage.getItem('openarena.theme');
    document.documentElement.setAttribute('data-theme', t === 'light' ? 'light' : 'dark');
    document.documentElement.style.colorScheme = t === 'light' ? 'light' : 'dark';
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
