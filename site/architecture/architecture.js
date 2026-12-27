// /architecture.html: run a real card through the diagram.
// The page is complete without this file; it only adds the row of cards under the diagram. A press runs the
// product's own path (site/about/desk.js, site/js/market.js): decode the card image's pixels, verifyCard with the
// pinned issuer keys and the issuer's live signed list, then prepareOrder. prepareOrder only builds the order
// text; nothing is opened or sent. No innerHTML: Trusted Types is enforced.
import { market, stampFor } from "/about/desk.js";
import { Market, httpRevocationFetcher } from "/js/market.js";
import { decodeCodes, loadImage } from "/js/qr.js";
import { STATES } from "/js/stamp.js";

const $ = (s) => document.querySelector(s);
const rows = [...document.querySelectorAll("#rows li")];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const drawn = { alt: $("#card-img").alt, words: rows.map((li) => [...li.querySelector("i").childNodes]) };
const ORDER = ["format", "signature", "validity", "revocation", "digest"];
const NAME = { format: "Format", signature: "Signature", validity: "Dates", revocation: "Revocation", digest: "Contents" };
const FAIL = { unknown_issuer: "unknown", forged: "tampered", expired: "expired", not_yet_valid: "too early", revoked: "revoked" };
const RUN = ["#run", "#w-pass", "#w-llm"]; // needs a verified card
const SEND = ["#band", "#phone", "#w-band", "#w-out"]; // needs an order the code accepts

const dim = (sel, on) => { const e = $(sel); if (e) e.toggleAttribute("data-dim", on); };
const wordOf = (state) => { const s = STATES[state] || STATES.not_a_card; return `${s.word.join(" ").replace("- ", "")} (${s.gloss})`; };
function say(tone, head, text) {
  const b = document.createElement("b");
  b.textContent = head;
  $("#said").dataset.tone = tone;
  $("#said").replaceChildren(b, ` ${text}`);
}

/** The clock for "Stale list": two weeks after the live list says it must be replaced. Read from the list, not fixed here. */
async function afterNextUpdate() {
  const { issuers } = await market();
  const got = await httpRevocationFetcher()(issuers[0]);
  const next = Date.parse((got?.__cached ? got.list : got)?.next_update);
  if (!next) throw new Error("the issuer's live list could not be read");
  return next / 1000 + 14 * 86400;
}

/** A fresh Market per press, so no card is left in a slot; the pinned issuer keys come from the shared one. */
async function verdictFor(label, now) {
  const { issuers } = await market();
  const m = new Market({ issuers, fetchRevocationList: httpRevocationFetcher(), ...(now ? { now: () => now } : {}) });
  const img = await loadImage(`/judge/cards/${label}.png`);
  const { texts } = await decodeCodes(img);
  const text = texts.find((t) => !t.startsWith("B1:"));
  if (!text) throw new Error("no QR code could be read from the card image");
  const { verdict } = await m.loadCard({ text, bundle: texts.find((t) => t.startsWith("B1:")) ?? null });
  let order = null;
  if (verdict.state === "verified") {
    const noonTomorrow = new Date((m.now() + 31 * 3600) * 1000).toISOString().slice(0, 10); // +24 h, in WIB (UTC+7)
    order = m.prepareOrder({ slot: 1, items: [{ item_id: verdict.bundle.m[0][0], qty: 2 }], pickup: `${noonTomorrow}T12:00` });
  }
  return { verdict, order };
}

let turn = 0;
async function show(id) {
  const mine = ++turn;
  const label = id === "STALE" ? "C1" : id;
  for (const b of document.querySelectorAll("#tabs button")) b.setAttribute("aria-pressed", String(b.dataset.card === id));
  say("", "Checking.", "Reading the card's pixels in this browser.");
  let out, clock = null;
  try { if (id === "STALE") clock = await afterNextUpdate(); out = await verdictFor(label, clock); } catch (e) { if (mine === turn) say("bad", "Could not check.", String(e.message || e)); return; }
  if (mine !== turn) return;
  const { verdict: v, order } = out;

  $("#card-img").src = `/judge/cards/${label}.png`;
  $("#card-img").alt = label === "C1" ? drawn.alt : `Deck card ${label}${v.bundle ? `: ${v.bundle.n}` : ""}, checked below.`;
  rows.forEach((li, n) => { li.dataset.st = "skip"; li.classList.remove("tick"); li.querySelector("i").replaceChildren(...drawn.words[n]); });
  $("#stamp").replaceChildren();
  for (const sel of [...RUN, ...SEND, "#w-list", "#w-isi", "#w-mirror"]) dim(sel, true);
  dim("#no", false);
  $("#receipt").toggleAttribute("data-stop", false);
  let failed = null;
  for (const li of rows) {
    const c = v.checks.find((x) => x.id === li.dataset.id);
    if (!c) break;
    const stale = c.id === "revocation" && !c.ok && v.state !== "revoked"; // read anyway; only ordering is refused
    li.dataset.st = c.ok ? "pass" : stale ? "stale" : "fail";
    if (!c.ok) li.querySelector("i").textContent = stale ? c.detail : FAIL[v.state] ?? "refused";
    if (!c.ok && !stale) failed = c;
    if (c.id === "revocation") dim("#w-list", false);
    if (c.id === "digest") dim("#w-isi", false);
    li.classList.add("tick");
    if (!reduced.matches) { await wait(170); if (mine !== turn) return; }
  }

  // The stamp as the product draws it: violet for a full pass, only an outline when the list is not fresh.
  const verified = v.state === "verified";
  const genuine = verified && order.ok;
  const gloss = document.createElement("small");
  const list = v.revocation?.status === "stale" ? "the list is stale" : v.revocation?.cached ? "offline copy of the list" : "the list was not checked";
  gloss.textContent = verified && !genuine ? list : (STATES[v.state] || STATES.not_a_card).gloss;
  $("#stamp").replaceChildren(stampFor(v, { press: false }), gloss);
  if (verified) {
    for (const sel of RUN) dim(sel, false);
    for (const sel of SEND) dim(sel, !order.ok);
    dim("#no", !order.ok);
    $("#receipt").toggleAttribute("data-stop", !order.ok);
  }
  if (genuine) dim("#w-mirror", false); // back to the drawing as published
  if (genuine) say("", `${wordOf(v.state)}.`, `All five checks passed here, just now, against list #${v.revocation.seq}. The order would go to ${order.to}, the number in isi. Nothing was sent.`);
  else if (verified) say("bad", "Read, but no order.", `Tempel's order code says: “${order.reason}”.${id === "STALE" ? ` For this one the clock is set to ${new Date(clock * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}; the card and the list are real.` : ""}`);
  else say("bad", `${wordOf(v.state)}.`, `Stopped at check ${ORDER.indexOf(failed?.id) + 1}, ${NAME[failed?.id]}: “${failed?.detail}”. No agent runs and no order can be made.`);
}

$("#try").hidden = false;
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-card]");
  if (b) show(b.dataset.card);
});
