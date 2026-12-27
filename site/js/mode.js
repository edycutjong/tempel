// Runs before first paint (classic script): /judge is the same document as /, so its layout is chosen here.
// Choosing it later, in page.js, made the whole page jump once.
if (/^\/judge(\.html)?\/?$/.test(location.pathname)) document.documentElement.classList.add("judge-mode");
