// Light / dark toggle in the top-right corner.
// It starts from the system setting and follows it if the system changes. Once the
// toggle is used, that choice is remembered on this device and wins over the system.
// (index.html's <head> applies the same rule before the page draws, so it never flashes.)
(() => {
  const KEY = 'lanchat.theme';
  const media = matchMedia('(prefers-color-scheme: dark)');
  const button = document.getElementById('theme-toggle');

  function savedTheme() {
    try {
      const t = localStorage.getItem(KEY);
      return t === 'light' || t === 'dark' ? t : null;
    } catch { return null; }
  }
  const currentTheme = () => savedTheme() || (media.matches ? 'dark' : 'light');

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    const dark = theme === 'dark';
    button.setAttribute('aria-checked', String(dark));
    button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }

  apply(currentTheme());

  button.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(KEY, next); } catch { /* still switch for this visit */ }
    apply(next);
  });

  // System changed (e.g. automatic dark mode at sunset): follow it unless a choice was made.
  media.addEventListener('change', () => { if (!savedTheme()) apply(currentTheme()); });

  // Keep other open tabs in step.
  window.addEventListener('storage', (e) => { if (e.key === KEY) apply(currentTheme()); });
})();
