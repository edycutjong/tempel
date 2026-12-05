// /pitch — the deck's behaviour: fit the 1920 × 1080 stage, navigate, speaker notes, and the live parts.
// Slide 4 runs the product's verifier (/about/desk.js) on six deck images in this browser; slide 7 fetches the
// issuer's live signed revocation list and checks its signature here. Everything else is in the markup.
// No innerHTML: the page runs under require-trusted-types-for 'script'.
// The verifier (desk.js → market, qr, paper-peer) loads on demand, so the first slide never waits for it.
let deskP = null;
const D = () => (deskP ||= import("/about/desk.js"));
let statesP = null;
const S = () => (statesP ||= import("/js/stamp.js").then((m) => m.STATES));

window.__tempelPitch = true;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pad = (n) => String(n).padStart(2, "0");

const stage = $("#stage");
const slides = $$(".slide", stage);
const N = slides.length;
let cur = slides.findIndex((s) => s.classList.contains("on"));
if (cur < 0) cur = 0;

// The stage is fitted by boot.js (documentElement, never innerWidth), before this module loads.

// ---------------------------------------------------------------- navigation
const hooks = {};
let t0 = 0;
function go(i, { force = false } = {}) {
  i = Math.max(0, Math.min(N - 1, i));
  if (i === cur && !force) return;
  const prev = slides[cur];
  prev.classList.remove("on");
  prev.setAttribute("aria-hidden", "true");
  hooks[prev.dataset.live]?.leave?.();
  cur = i;
  const s = slides[i];
  s.classList.add("on");
  s.removeAttribute("aria-hidden");
  $("#count").textContent = `${pad(i + 1)} / ${pad(N)}`;
  if (location.hash !== `#${i + 1}`) history.replaceState(null, "", `#${i + 1}`);
  notes();
  hooks[s.dataset.live]?.enter?.();
  countUp(s);
  if (i >= 2) warm();
}
for (const [i, s] of slides.entries()) if (i !== cur) s.setAttribute("aria-hidden", "true");
$("#prev").addEventListener("click", () => go(cur - 1));
$("#next").addEventListener("click", () => go(cur + 1));
addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const onControl = e.target.closest?.("button, a");
  if (["ArrowRight", "PageDown"].includes(e.key) || (e.key === " " && !onControl)) { e.preventDefault(); go(cur + 1); }
  else if (["ArrowLeft", "PageUp"].includes(e.key)) { e.preventDefault(); go(cur - 1); }
  else if (e.key === "Home") { e.preventDefault(); go(0); }
  else if (e.key === "End") { e.preventDefault(); go(N - 1); }
  else if (e.key === "n" || e.key === "N") toggleNotes();
  else if (e.key === "f" || e.key === "F") full();
});
let touchX = null;
addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; }, { passive: true });
addEventListener("touchend", (e) => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 50) go(cur + (dx < 0 ? 1 : -1));
}, { passive: true });
addEventListener("hashchange", () => { const n = Number(location.hash.slice(1)); if (n >= 1 && n <= N) go(n - 1); });

// ---------------------------------------------------------------- speaker notes + full screen
const np = $("#np");
function notes() {
  const s = slides[cur];
  $("#np-where").textContent = `${pad(cur + 1)} / ${pad(N)} · ${s.dataset.title}`;
  $("#np-next").textContent = slides[cur + 1]?.dataset.title || "end";
  $("#np-text").textContent = $(".notes", s)?.textContent.trim() || "";
}
function toggleNotes() {
  np.hidden = !np.hidden;
  $("#notes-btn").setAttribute("aria-pressed", String(!np.hidden));
  if (!np.hidden && !t0) t0 = Date.now();
  notes();
}
$("#notes-btn").addEventListener("click", toggleNotes);
setInterval(() => {
  if (np.hidden || !t0) return;
  const sec = Math.floor((Date.now() - t0) / 1000);
  $("#np-clock").textContent = `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
}, 1000);
function full() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
$("#full-btn").addEventListener("click", full);
const nav = $(".nav");
let napT = 0;
const wake = () => { nav.classList.add("awake"); clearTimeout(napT); napT = setTimeout(() => nav.classList.remove("awake"), 2500); };
// pointer and touch only: a presenter on a clicker (keys) never sees the controls over a slide
for (const ev of ["mousemove", "touchstart"]) addEventListener(ev, wake, { passive: true });

// ---------------------------------------------------------------- count-ups (final values are in the markup)
const fmt = (n) => n.toLocaleString("en-US");
function countUp(s) {
  if (reduced) return;
  for (const n of $$("[data-count]", s)) {
    const to = Number(n.dataset.count);
    const start = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - start) / 900);
      n.textContent = fmt(Math.round(to * (1 - (1 - k) ** 3)));
      if (k < 1) requestAnimationFrame(step); else n.textContent = fmt(to);
    };
    requestAnimationFrame(step);
  }
}

// ---------------------------------------------------------------- slide 4: six sheets through the real verifier
const desk = $("#desk");
const WORD = { pass: "LULUS", fail: "GAGAL", skip: "—" };
const ORDER = ["F1", "F2", "F3", "C4", "C1", "C1COPY"];
const ALT = {
  C1COPY: "Deck image C1COPY: a simulated second-generation photocopy of the demo card Nasi Uduk Bu Sari (DEMO).",
  C1: "Deck image C1: the original demo card Nasi Uduk Bu Sari (DEMO).",
  F1: "Deck image F1: a forged look-alike of the demo card Sate Ayam Pak Darto (DEMO), signed with another key.",
  F2: "Deck image F2: the genuine C1 kunci code with an isi code whose price was edited.",
  C4: "Deck image C4: the demo card Bakso Pak Min (DEMO), revoked by its issuer.",
  F3: "Deck image F3: an older demo card of Es Teh & Gorengan Mbak Lia (DEMO) that expired.",
};
let token = 0;
const times = [];

async function runSheet(label, my) {
  const [{ SHEETS, check, stampFor }, STATES] = await Promise.all([D(), S()]);
  const sheet = SHEETS.find((s) => s.label === label);
  desk.dataset.run = "1";
  desk.dataset.sheet = label;
  desk.dataset.state = "scanning";
  for (const b of $$("#d-tabs button")) b.setAttribute("aria-pressed", String(b.dataset.sheet === label));
  const img = $("#d-img");
  if (!img.getAttribute("src").endsWith(`/about/media/s-${label}.webp`)) {
    img.src = `/about/media/s-${label}.webp`; // a WebP of the deck image for display; check() decodes the deck PNG itself
    img.alt = ALT[label] || `Deck image ${label}`;
  }
  $("#d-tag").textContent = `${sheet.word} · ${label} · ${sheet.gloss}`;
  for (const li of $$("#d-checks li")) { li.dataset.status = "wait"; $(".st", li).textContent = "…"; $(".dt", li).textContent = ""; }
  $("#d-slot").replaceChildren();
  $("#d-verdict").textContent = "";
  $("#d-verdict").dataset.tone = "";
  $$(".qrbox", desk).forEach((q) => { q.dataset.on = "0"; });
  const scan = $(".scan", desk);
  scan.classList.remove("go");
  void scan.offsetWidth;
  if (!reduced) scan.classList.add("go");
  let r;
  try {
    [r] = await Promise.all([check(label), sleep(reduced ? 0 : 950)]);
  } catch (e) {
    if (my !== token) return null;
    desk.dataset.state = "error";
    $("#d-live").replaceChildren(el("b", null, "NOT CHECKED"), document.createTextNode(` · ${e.message}. The stamp tour at /judge runs the same check.`));
    return null;
  }
  if (my !== token) return null;
  desk.dataset.state = "decoded";
  $(".qrbox.k span", desk).textContent = `KUNCI · ${r.rows[0].status === "pass" ? r.rows[0].detail.split("· ")[1] : "read"}`;
  $(".qrbox.i span", desk).textContent = r.decode.codes > 1 ? "ISI · read" : "ISI · not read";
  $$(".qrbox", desk).forEach((q) => { q.dataset.on = "1"; });
  if (!reduced) await sleep(240);
  const lis = $$("#d-checks li");
  for (const [i, row] of r.rows.entries()) {
    if (my !== token) return null;
    lis[i].dataset.status = row.status;
    $(".st", lis[i]).textContent = WORD[row.status];
    $(".dt", lis[i]).textContent = row.detail;
    if (!reduced) await sleep(130);
  }
  if (my !== token) return null;
  $("#d-slot").replaceChildren(stampFor(r.v, { press: !reduced }));
  if (!reduced) { const sh = $("#d-sheet"); sh.classList.remove("thump"); void sh.offsetWidth; sh.classList.add("thump"); }
  const def = STATES[r.v.state] || STATES.not_a_card;
  const w = def.word.join(" ").replace("- ", "");
  const reason = r.v.state === "revoked" ? ` — "${(r.v.checks.find((c) => c.id === "revocation") || {}).detail}"` : "";
  $("#d-verdict").textContent = `${w} · ${def.gloss}${reason}${r.v.issuer?.name ? ` · ${r.v.issuer.name}` : ""}`;
  $("#d-verdict").dataset.tone = def.tone;
  const em = $(`#d-tabs button[data-sheet="${label}"] .tv`);
  if (em) { em.textContent = w; em.dataset.tone = def.tone; }
  desk.dataset.state = r.v.state;
  return r;
}

async function liveLine(r, n) {
  const { wib } = await D();
  $("#d-live").replaceChildren(
    el("b", null, "LIVE"),
    document.createTextNode(` · ${n} sheet${n === 1 ? "" : "s"} checked in this browser, last at ${wib(r.at)} · ${r.decode.engine} read ${r.decode.codes} code${r.decode.codes === 1 ? "" : "s"} in ${r.decode.ms} ms · verify ${r.verifyMs} ms, with the issuer's live revocation list`),
  );
}

async function tour() {
  const my = ++token;
  times.length = 0;
  for (const em of $$("#d-tabs .tv")) { em.textContent = ""; em.dataset.tone = ""; }
  let done = 0;
  for (const label of ORDER) {
    if (my !== token) return;
    const r = await runSheet(label, my);
    if (!r) return;
    done++;
    await liveLine(r, done);
    if (!reduced && label !== ORDER.at(-1)) await sleep(1000);
  }
  desk.dataset.tour = "done";
}

if (desk) {
  let toured = false;
  hooks.desk = {
    enter() { if (!toured) { toured = true; tour(); } },
    leave() { if (desk.dataset.tour !== "done") { token++; toured = false; } },
  };
  for (const b of $$("#d-tabs button")) {
    b.addEventListener("click", async () => {
      const my = ++token;
      const r = await runSheet(b.dataset.sheet, my);
      if (r) await liveLine(r, 1);
    });
  }
}

// Warm the verifier and the six sheets from slide 3 on, so the tour on slide 4 starts at once; a visitor who
// never leaves the cover never downloads the deck PNGs (C1COPY.png alone is 1.8 MB of simulated toner).
let warmed = false;
function warm() {
  if (warmed) return;
  warmed = true;
  D();
  S();
  for (const l of ORDER) for (const u of [`/about/media/s-${l}.webp`, `/judge/cards/${l}.png`]) { const i = new Image(); i.src = u; }
}

// ---------------------------------------------------------------- slide 6: terminal replay (lines are in the markup)
const term = $("#term");
async function replay() {
  if (!term || reduced) return;
  const my = ++replay.n;
  const lines = $$("li", term);
  term.classList.add("replay");
  lines.forEach((l) => l.classList.remove("on"));
  for (const l of lines) {
    await sleep(l.classList.contains("q") ? 380 : 150);
    if (my !== replay.n) return;
    l.classList.add("on");
  }
  term.classList.remove("replay");
}
replay.n = 0;
hooks.term = { enter: replay, leave() { replay.n++; term?.classList.remove("replay"); } };
$("#term-replay")?.addEventListener("click", replay);

// ---------------------------------------------------------------- slide 7: the issuer's live signed revocation list
let listFetched = false;
hooks.register = {
  async enter() {
    if (listFetched) return;
    listFetched = true;
    try {
      const { liveList, wib } = await D();
      const r = await liveList("5a42fa3a");
      if (!r.ok) throw new Error(r.reason);
      const L = r.list;
      $("#reg-seq").textContent = `#${L.seq}`;
      $("#reg-issued").textContent = `${L.issued_at.slice(0, 16).replace("T", " ")} UTC`;
      $("#reg-next").textContent = L.next_update.slice(0, 10);
      $("#reg-sig").textContent = `${L.sig.slice(0, 18)}…`;
      $("#reg-rows").replaceChildren(...L.revoked.map((x) => {
        const li = el("li");
        li.append(el("code", null, x.card_id), el("span", null, `"${x.reason}"`), el("time", null, `${x.at.slice(0, 16).replace("T", " ")} UTC`));
        return li;
      }));
      $("#reg-live").replaceChildren(el("b", null, "LIVE"), document.createTextNode(` · fetched at ${wib(r.fetchedAt)}; its ECDSA signature was checked in this browser against the pinned key of ${r.issuer} (${r.status})`));
    } catch (e) {
      listFetched = false;
      $("#reg-live").replaceChildren(el("b", null, "RECORDED"), document.createTextNode(` · the live list could not be fetched here (${e.message})`));
    }
  },
};

// ---------------------------------------------------------------- print: every slide, settled
addEventListener("beforeprint", () => { term?.classList.remove("replay"); });

// ---------------------------------------------------------------- start at #n
const start = Number(location.hash.slice(1));
if (start >= 1 && start <= N && start - 1 !== cur) go(start - 1);
else {
  if (location.hash !== `#${cur + 1}`) history.replaceState(null, "", `#${cur + 1}`);
  notes();
  hooks[slides[cur].dataset.live]?.enter?.();
}
