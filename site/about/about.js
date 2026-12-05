// /about — the landing page's behaviour. Every value it writes comes from a computation in this browser
// (desk.js) or is already in the markup as a labelled recording. The markup alone (no JS, print,
// screenshots) shows the settled, recorded page. No innerHTML: Trusted Types is enforced.
import { SHEETS, check, stampFor, wib, liveList } from "/about/desk.js";
import { STATES } from "/js/stamp.js";
import { pointerFromText } from "/vendor/paper-peer/index.js";

window.__tempelAbout = true;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const WORD = { pass: "LULUS", fail: "GAGAL", skip: "—" };
const ALT = {
  C1COPY: "Deck image C1COPY: a simulated second-generation photocopy of the demo card Nasi Uduk Bu Sari (DEMO).",
  C1: "Deck image C1: the original demo card Nasi Uduk Bu Sari (DEMO).",
  F1: "Deck image F1: a forged look-alike of the demo card Sate Ayam Pak Darto (DEMO), signed with another key.",
  F2: "Deck image F2: the genuine C1 kunci code with an isi code whose price was edited.",
  C4: "Deck image C4: the demo card Bakso Pak Min (DEMO), revoked by its issuer.",
  F3: "Deck image F3: an older demo card of Es Teh & Gorengan Mbak Lia (DEMO) that expired.",
};

// ---------------------------------------------------------------- the desk (hero)
const desk = $("#desk");
let token = 0;

function paintRow(li, row) {
  li.dataset.status = row.status;
  $(".st", li).textContent = WORD[row.status];
  $(".dt", li).textContent = row.detail;
}

async function run(label) {
  if (!desk) return;
  const my = ++token;
  const sheet = SHEETS.find((s) => s.label === label);
  desk.dataset.run = "1";
  desk.dataset.sheet = label;
  desk.dataset.state = "scanning";
  for (const b of $$(".tabs button", desk)) b.setAttribute("aria-pressed", String(b.dataset.sheet === label));
  const img = $("#sheet-img");
  if (!img.getAttribute("src").endsWith(`/about/media/s-${label}.webp`)) {
    img.src = `/about/media/s-${label}.webp`; // a WebP of the deck image for display; check() decodes the deck PNG itself
    img.alt = ALT[label] || `Deck image ${label}`;
  }
  $("#sheet-tag").textContent = `${sheet.word} · ${label} · ${sheet.gloss}`;
  for (const li of $$("#checks li")) { li.dataset.status = "wait"; $(".st", li).textContent = "…"; $(".dt", li).textContent = ""; }
  $("#stamp-slot").replaceChildren();
  $("#verdict").textContent = "";
  $("#verdict").dataset.tone = "";
  $("#live").replaceChildren(el("b", null, "CHECKING"), document.createTextNode(" · decoding the sheet's pixels in this browser…"));
  $$(".qrbox", desk).forEach((q) => { q.dataset.on = "0"; });
  const scan = $(".scan", desk);
  scan.classList.remove("go");
  void scan.offsetWidth; // restart the sweep
  if (!reduced) scan.classList.add("go");

  let r;
  try {
    [r] = await Promise.all([check(label), sleep(reduced ? 0 : 950)]);
  } catch (e) {
    if (my !== token) return;
    desk.dataset.state = "error";
    $("#live").replaceChildren(el("b", null, "NOT CHECKED"), document.createTextNode(` · ${e.message}. The stamp tour at /judge runs the same check.`));
    return;
  }
  if (my !== token) return;
  desk.dataset.state = "decoded";
  $(".qrbox.k span", desk).textContent = `KUNCI · ${r.rows[0].status === "pass" ? r.rows[0].detail.split("· ")[1] : "read"}`;
  $(".qrbox.i span", desk).textContent = r.decode.codes > 1 ? "ISI · read" : "ISI · not read";
  $$(".qrbox", desk).forEach((q) => { q.dataset.on = "1"; });
  if (!reduced) await sleep(260);
  const lis = $$("#checks li");
  for (const [i, row] of r.rows.entries()) {
    if (my !== token) return;
    paintRow(lis[i], row);
    if (!reduced) await sleep(140);
  }
  if (my !== token) return;
  $("#stamp-slot").replaceChildren(stampFor(r.v, { press: !reduced }));
  if (!reduced) { const sh = $(".sheet", desk); sh.classList.remove("thump"); void sh.offsetWidth; sh.classList.add("thump"); }
  const def = STATES[r.v.state] || STATES.not_a_card;
  const reason = r.v.state === "revoked" ? ` — "${(r.v.checks.find((c) => c.id === "revocation") || {}).detail}"` : "";
  $("#verdict").textContent = `${def.word.join(" ").replace("- ", "")} · ${def.gloss}${reason}${r.v.issuer?.name ? ` · ${r.v.issuer.name}` : ""}`;
  $("#verdict").dataset.tone = def.tone;
  $("#live").replaceChildren(
    el("b", null, "LIVE"),
    document.createTextNode(` · checked in this browser at ${wib(r.at)} · ${r.decode.engine} read ${r.decode.codes} code${r.decode.codes === 1 ? "" : "s"} in ${r.decode.ms} ms · verify ${r.verifyMs} ms, including the issuer's live revocation list`),
  );
  desk.dataset.state = r.v.state;
  const tab = $(`.tabs button[data-sheet="${label}"] .tv`, desk);
  if (tab) tab.textContent = def.word.join(" ").replace("- ", "");
}

if (desk) {
  for (const b of $$(".tabs button", desk)) b.addEventListener("click", () => run(b.dataset.sheet));
  $("#desk-again")?.addEventListener("click", () => run(desk.dataset.sheet || "C1COPY"));
  let started = false;
  const io = new IntersectionObserver((es) => {
    if (started || !es.some((e) => e.isIntersecting)) return;
    started = true;
    io.disconnect();
    run("C1COPY");
  }, { threshold: 0.35 });
  io.observe($(".sheet", desk));
  // Warm the other sheets once the page is idle, so a tab press checks at once.
  (window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => {
    for (const s of SHEETS.slice(1)) for (const u of [`/about/media/s-${s.label}.webp`, `/judge/cards/${s.label}.png`]) { const i = new Image(); i.src = u; }
  });
}

// ---------------------------------------------------------------- 120 bytes, field by field
const bytes = $("#bytes-grid");
if (bytes) {
  const readout = $("#field-readout");
  const show = (f) => {
    bytes.dataset.active = f || "";
    for (const b of $$(".legend button")) b.setAttribute("aria-pressed", String(b.dataset.f === f));
    const src = f ? $(`.legend button[data-f="${f}"]`) : null;
    readout.replaceChildren(el("b", null, src ? src.dataset.name : "FIELD"), document.createTextNode(src ? ` · ${src.dataset.v} — ${src.dataset.m}` : " · point at a field"));
  };
  for (const b of $$(".legend button")) {
    b.addEventListener("mouseenter", () => show(b.dataset.f));
    b.addEventListener("focus", () => show(b.dataset.f));
    b.addEventListener("click", () => show(b.dataset.f));
  }
  bytes.addEventListener("mouseover", (e) => { const c = e.target.closest(".b"); if (c) show(c.dataset.f); });
  // Re-parse C1's kunci here and compare with the table the generator wrote.
  fetch("/judge/cards/C1.json").then((r) => r.json()).then((c1) => {
    const live = [...pointerFromText(c1.kunci_url).bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
    const table = $$(".b", bytes).map((x) => x.textContent).join("");
    $("#bytes-live").replaceChildren(el("b", null, live === table ? "LIVE" : "MISMATCH"),
      document.createTextNode(live === table ? ` · re-parsed from C1's kunci in this browser: all ${live.length / 2} bytes match this table` : " · the table differs from C1's kunci — please report it"));
  }).catch(() => {});
}

// ---------------------------------------------------------------- the live revocation list
const reg = $("#register");
if (reg) {
  const io = new IntersectionObserver(async (es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    io.disconnect();
    try {
      const r = await liveList("5a42fa3a");
      if (!r.ok) throw new Error(r.reason);
      const L = r.list;
      $("#reg-seq").textContent = `#${L.seq}`;
      $("#reg-issued").textContent = `${L.issued_at.slice(0, 16).replace("T", " ")} UTC`;
      $("#reg-next").textContent = `${L.next_update.slice(0, 10)}`;
      $("#reg-sig").textContent = `${L.sig.slice(0, 18)}…`;
      const ol = $("#reg-rows");
      ol.replaceChildren(...L.revoked.map((x) => {
        const li = el("li");
        li.append(el("code", null, x.card_id), el("span", null, `"${x.reason}"`), el("time", null, `${x.at.slice(0, 16).replace("T", " ")} UTC`));
        return li;
      }));
      $("#reg-live").replaceChildren(el("b", null, "LIVE"), document.createTextNode(` · fetched at ${wib(r.fetchedAt)}; its ECDSA signature was checked in this browser against the pinned key of ${r.issuer} (${r.status})`));
    } catch (e) {
      $("#reg-live").replaceChildren(el("b", null, "RECORDED"), document.createTextNode(` · the live list could not be fetched here (${e.message})`));
    }
  }, { threshold: 0.2 });
  io.observe(reg);
}

// ---------------------------------------------------------------- receipts count up (final values are in the markup)
const fmt = (n) => n.toLocaleString("en-US");
for (const n of $$("[data-count]")) {
  if (reduced) break;
  const to = Number(n.dataset.count);
  const io = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    io.disconnect();
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 900);
      n.textContent = fmt(Math.round(to * (1 - (1 - k) ** 3)));
      if (k < 1) requestAnimationFrame(step); else n.textContent = fmt(to);
    };
    requestAnimationFrame(step);
  }, { threshold: 0.6 });
  io.observe(n);
}

// ---------------------------------------------------------------- terminal replay (lines are in the markup)
const term = $("#term");
if (term) {
  const lines = $$("li", term);
  const play = async () => {
    if (reduced) return;
    term.classList.add("replay");
    lines.forEach((l) => l.classList.remove("on"));
    for (const l of lines) { await sleep(l.classList.contains("q") ? 420 : 170); l.classList.add("on"); }
    term.classList.remove("replay");
  };
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); play(); } }, { threshold: 0.35 });
  io.observe(term);
  $("#term-replay")?.addEventListener("click", play);
}

// ---------------------------------------------------------------- print: everything open and settled
addEventListener("beforeprint", () => {
  for (const d of $$("details")) d.open = true;
  term?.classList.remove("replay");
});
