// Applies the saved (or system) colour theme before the page paints, to avoid a flash of the wrong theme.
// Kept as a separate file so the Content Security Policy can forbid inline scripts.
try {
  var t = localStorage.getItem('theme');
  if (t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.classList.add('dark');
} catch (e) {}
