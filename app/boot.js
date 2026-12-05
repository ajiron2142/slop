// Runs before the first paint (a plain script, not a module): switches on the saved theme so the page
// doesn't flash the default one while main.js loads the settings.
(function () {
  var theme = localStorage.getItem('theme');
  var link = theme && document.querySelector('link[data-theme="' + theme + '"]');
  if (!link) return;
  link.media = 'all';
  document.documentElement.dataset.theme = theme;
})();
