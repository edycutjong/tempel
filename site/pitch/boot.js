// /pitch: switch to slide mode only when pitch.js is running; otherwise the slides stay stacked and readable.
document.documentElement.classList.add("js");
setTimeout(() => { if (!window.__tempelPitch) document.documentElement.classList.remove("js"); }, 4000);
