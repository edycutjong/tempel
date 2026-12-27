// /pitch: switch to slide mode only when pitch.js is running; otherwise the slides stay stacked and readable.
// The stage is fitted here, at DOMContentLoaded, so the first slide paints before the deck's modules load.
document.documentElement.classList.add("js");
setTimeout(() => { if (!window.__tempelPitch) document.documentElement.classList.remove("js"); }, 4000);
const fitStage = () => {
  const s = document.getElementById("stage");
  if (!s) return;
  // documentElement, never innerWidth: a 1920 px stage makes a phone browser zoom out and lie about innerWidth
  const w = document.documentElement.clientWidth;
  const h = document.documentElement.clientHeight;
  s.style.setProperty("--s", String(Math.min(w / 1920, h / 1080)));
  s.classList.add("fit");
};
// "interactive" = parsing done, before deferred modules run: the cover paints without waiting for pitch.js
if (document.readyState !== "loading") fitStage();
else document.addEventListener("readystatechange", () => { if (document.readyState === "interactive") fitStage(); });
document.addEventListener("DOMContentLoaded", fitStage);
addEventListener("resize", fitStage);
// Later slides wait until the cover has loaded, then load at once so no slide opens with an empty picture.
addEventListener("load", () => document.querySelectorAll("img[loading=lazy]").forEach((i) => { i.loading = "eager"; }));
