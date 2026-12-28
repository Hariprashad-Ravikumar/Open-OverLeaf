// Sets the theme before the first paint.
try {
  const t = localStorage.getItem('ool.theme');
  const dark = t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
} catch {}
