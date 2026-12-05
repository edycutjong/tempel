// Runs before first paint (classic script, CSP script-src 'self'): marks the page as scripted so the
// recorded desk results stay hidden until this browser has re-checked the sheet. If the page module
// never starts (blocked or unsupported), the recorded, settled page comes back after 4 s.
document.documentElement.classList.add("js");
setTimeout(() => { if (!window.__tempelAbout) document.documentElement.classList.remove("js"); }, 4000);
