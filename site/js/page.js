// Meja (the desk, "/") and the judge path ("/judge"): the page's own UI over App.page.
// No innerHTML anywhere: the page runs under require-trusted-types-for 'script'.
import { App } from "./app.js";
import { decodeCodes, loadImage } from "./qr.js";
import { capBasah, STATES } from "./stamp.js";
import { renderSheet, sheetInput, rasterSheet } from "./sheet.js";
import { wibDate, bundleFromText, decodeBundle } from "../vendor/paper-peer/index.js";

const HOME = "tempel.edycu.dev";
const JUDGE = /^\/judge(\.html)?\/?$/.test(location.pathname);
const $ = (s, root = document) => root.querySelector(s);
const el = (tag, text, cls, attrs) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};
const rupiah = (n) => `Rp${Number(n).toLocaleString("id-ID")}`;
const wibStamp = (iso) => { try { return new Date(Date.parse(iso) + 7 * 3600e3).toISOString().slice(0, 16).replace("T", " ") + " WIB"; } catch { return "—"; } };
const log = (e) => { const l = (window.__tempelLog ||= []); l.push({ t: Date.now(), ...e }); if (l.length > 500) l.splice(0, l.length - 500); };

const DECK = ["C1", "C2", "C3"];
const TOUR = ["C1", "F1", "C4"];
const EXTRAS = ["F2", "F3", "C1NM", "C1COPY"];
const CARD_META = {
  C1: "genuine", C2: "genuine", C3: "genuine", F1: "forged sticker", C4: "revoked", F2: "price edited", F3: "expired",
  C1NM: "no mirror serves it", C1COPY: "simulated photocopy", F4: "injection in policy",
};

let market;
const lastState = new Map(); // slot → state, to press the stamp only when it changes

// ---------------------------------------------------------------- status line + announcer

function announce(text, tone = "") {
  const s = $("#scan-status");
  s.textContent = text;
  s.dataset.tone = tone;
}

function netStatus() {
  const pill = $("#net");
  // The WORST list in hand decides what the pill says, with its date: one fresh issuer must not
  // hide another's stale list, and "offline copy"/"stale" are what the order gate actually reads.
  const revs = [...market.slots.values()].map((e) => e.verdict.revocation).filter(Boolean);
  const notFresh = (r) => r.status !== "fresh" || r.cached;
  // One entry decides both the date and the reason: a non-fresh list first, else the oldest one.
  const worst = revs.find(notFresh) || revs.filter((r) => r.asOf).sort((a, b) => Date.parse(a.asOf) - Date.parse(b.asOf))[0];
  const why = worst && notFresh(worst) ? (worst.cached ? "offline copy" : worst.status) : null;
  pill.textContent = `${navigator.onLine ? "online" : "offline"}${worst?.asOf ? ` · revocation list of ${wibStamp(worst.asOf)}` : ""}${why ? ` · ${why} — ordering paused` : ""}`;
  pill.dataset.online = String(navigator.onLine);
  $("#offline-banner").hidden = navigator.onLine;
}

// ---------------------------------------------------------------- scanning

let scanBusy = false;
async function handleTexts(texts, via) {
  log({ type: "decoded", via, texts: texts.map((t) => t.slice(0, 40)) });
  const r = await market.scan(texts);
  log({ type: "scan", via, kind: r.kind, state: r.verdict?.state, slot: r.slot });
  if (r.kind === "card") {
    if (!r.ok) { announce(r.reason, "bad"); return r; }
    const v = r.verdict;
    const st = STATES[v.state];
    const who = v.bundle?.n || v.printedName || (v.card_id ? `card ${v.card_id}` : "this card");
    const foreign = v.printedHost && v.printedHost !== HOME && v.printedHost !== location.host;
    announce(`${st ? st.word.join(" ").replace("- ", "") : v.state} · ${st?.gloss ?? ""} — ${who}${v.issuer ? `, issued by ${v.issuer.name}` : ""}${foreign ? ` · this code opens ${v.printedHost}, not ${HOME}` : ""}`, v.state === "verified" ? "ok" : "bad");
    hideAsk();
    return r;
  }
  if (r.kind === "need_isi") {
    const v = r.verdict;
    showAsk("Pindai kode besar", `Scan the big code (isi) to verify ${v.card_id ? `card ${v.card_id}` : "this card"} from paper — the signature is valid, but ${v.mirrorTried ? "its mirror sent no bytes" : "there are no bytes to check yet"}.`);
    announce(`Signature valid (${v.issuer?.name}) — contents not checked yet: scan the big code.`, "");
    return r;
  }
  if (r.kind === "need_kunci") {
    showAsk("Pindai kode kecil", "Scan the small code (kunci) too: the big code holds the contents, the small one holds the issuer's signature.");
    return r;
  }
  announce(r.reason || "No Tempel card found in that image.", "bad");
  return r;
}

function showAsk(title, text) {
  const a = $("#vf-ask");
  a.hidden = false;
  $("#vf-ask-title").textContent = title;
  $("#vf-ask-text").textContent = text;
}
function hideAsk() { $("#vf-ask").hidden = true; }

async function decodeAndHandle(source, via) {
  // Camera frames skip a busy decoder (startCamera); a click (deck card, photo, sandbox) waits its turn.
  while (scanBusy) await new Promise((r) => setTimeout(r, 40));
  scanBusy = true;
  try {
    const d = await decodeCodes(source);
    $("#vf-meta").textContent = `${d.engine} · ${d.width}×${d.height} px · ${d.ms} ms`;
    log({ type: "decode", via, engine: d.engine, ms: d.ms, n: d.texts.length });
    if (!d.texts.length) { announce("No QR code found in that image. Hold the card flat and fill the frame.", "bad"); return null; }
    return await handleTexts(d.texts, via);
  } finally {
    scanBusy = false;
  }
}

/** A deck card: its image pixels go through the same decoder as the camera. */
export async function scanDeckCard(label) {
  const img = await loadImage(`/judge/cards/${label}.png`);
  return decodeAndHandle(img, `deck:${label}`);
}

let stream = null, camTimer = null, lastHit = { key: "", t: 0 };
async function startCamera() {
  const video = $("#vf-video");
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  } catch (e) {
    announce(`Camera unavailable (${e.name}). Use "Load a photo of a card" or the demo deck.`, "bad");
    return;
  }
  video.srcObject = stream;
  await video.play();
  const s = stream.getVideoTracks()[0].getSettings();
  log({ type: "camera", width: s.width, height: s.height });
  $("#vf").classList.add("live");
  $("#cam-btn").textContent = "Stop camera";
  $("#vf-meta").textContent = `camera ${s.width}×${s.height} granted`;
  camTimer = setInterval(async () => {
    if (scanBusy || !video.videoWidth) return;
    scanBusy = true;
    let d;
    try { d = await decodeCodes(video, { fast: true }); } finally { scanBusy = false; }
    if (!d.texts.length) return;
    const key = d.texts.slice().sort().join("|");
    if (key === lastHit.key && Date.now() - lastHit.t < 4000) return;
    lastHit = { key, t: Date.now() };
    $("#vf-meta").textContent = `${d.engine} · camera ${s.width}×${s.height} · ${d.ms} ms`;
    await handleTexts(d.texts, "camera");
  }, 280);
}
function stopCamera() {
  clearInterval(camTimer);
  camTimer = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $("#vf").classList.remove("live");
  $("#cam-btn").textContent = "Use camera";
}

// ---------------------------------------------------------------- slots (SheetSlot ×3)

function slotFields(v) {
  const rows = [];
  if (v.card_id) rows.push(["kartu", v.card_id]);
  rows.push(["penerbit", v.issuer?.name || (v.kid ? `not trusted (kid ${v.kid})` : "—")]);
  if (v.exp) rows.push(["s/d", wibDate(v.exp)]);
  return rows;
}

function renderSlots() {
  const { slots } = market.cardsInHand();
  const filled = slots.filter((s) => s.state !== "empty").length;
  $("#slots-count").textContent = `${filled}/3`;
  $("#slots").replaceChildren(...slots.map((s) => {
    const li = el("li", null, `sheet sheet-${s.state}`);
    li.dataset.slot = String(s.slot);
    if (s.state === "empty") {
      li.append(el("span", `Slot ${s.slot}`, "sheet-n"), el("span", "kosong · empty", "sheet-empty"));
      lastState.delete(s.slot);
      return li;
    }
    const v = market.slots.get(s.slot).verdict;
    const btn = el("button", null, "sheet-open", { type: "button", "aria-label": `Slot ${s.slot}: open the check list` });
    btn.append(el("span", `Slot ${s.slot}`, "sheet-n"));
    btn.append(el("span", v.bundle?.n || v.printedName || (v.state === "unknown_issuer" ? "Unknown card" : `Card ${v.card_id || ""}`), "sheet-name"));
    const dl = el("dl", null, "sheet-fields");
    for (const [k, val] of slotFields(v)) dl.append(el("dt", k), el("dd", val));
    btn.append(dl);
    const pressed = lastState.get(s.slot) !== `${v.state}:${v.card_id}`;
    lastState.set(s.slot, `${v.state}:${v.card_id}`);
    const stamp = capBasah(v, { size: 104, press: pressed && !matchMedia("(prefers-reduced-motion: reduce)").matches });
    stamp.classList.add("sheet-stamp");
    btn.append(stamp);
    const word = STATES[v.state];
    btn.append(el("span", `${word.word.join(" ").replace("- ", "")} · ${word.gloss}${v.issuer && v.issuer.class !== "pinned" && v.state === "verified" ? ` · ${v.issuer.class === "local" ? "sandbox (this tab)" : "locally trusted"}` : ""}`, "sheet-verdict", { role: "status" }));
    if (s.reason) btn.append(el("span", s.reason, "sheet-reason"));
    btn.addEventListener("click", () => openVerdict(s.slot));
    li.append(btn);
    return li;
  }));
  netStatus();
  renderPending();
}

function renderPending() {
  const p = market.pending;
  if (!p) { hideAsk(); return; }
}

// ---------------------------------------------------------------- verdict drawer (VerdictForm)

function verdictRows(v) {
  const c = (id) => v.checks?.find((x) => x.id === id);
  const rows = [];
  const sig = c("signature");
  rows.push(["Penerbit · issuer", v.issuer ? `${v.issuer.name} (${v.issuer.class === "pinned" ? "pinned trust list" : v.issuer.class === "local" ? "sandbox, this tab" : "imported in Settings"})` : `not in the trust list${v.kid ? ` (kid ${v.kid})` : ""}`, Boolean(v.issuer)]);
  rows.push(["Tanda tangan · signature", sig ? (sig.ok ? `valid — ECDSA P-256 over the card bytes, kid ${v.kid}` : sig.detail) : (c("format")?.detail || v.reason || "—"), Boolean(sig?.ok)]);
  const val = c("validity");
  rows.push(["Masa berlaku · not expired", val ? (val.ok ? `valid until ${wibDate(v.exp)}` : val.detail) : "not checked", Boolean(val?.ok)]);
  const rev = c("revocation");
  const r = v.revocation;
  rows.push(["Tidak dicabut · not revoked", v.state === "revoked" ? `REVOKED: "${r?.entry?.reason}" (${r?.entry?.at?.slice(0, 10)})${r?.seq != null ? ` · list #${r.seq}` : ""} · source ${r?.source}` : rev ? `${rev.ok ? "not on the list" : rev.detail}${r?.seq != null ? ` · list #${r.seq}` : ""}${r?.asOf ? ` · as of ${wibStamp(r.asOf)}` : ""} · source: ${r?.source || rev.source || "—"}` : "not checked", v.state === "revoked" ? false : Boolean(rev?.ok)]);
  const dg = c("digest");
  rows.push(["Isi cocok · digest", dg ? (dg.ok ? "SHA-256 of the bytes equals the signed digest" : `✗ ${dg.detail}`) : "not checked", Boolean(dg?.ok)]);
  rows.push(["Sumber isi · source of bytes", v.bytesSource ? (v.bytesSource === "paper" ? "paper — the isi QR (no host involved)" : "issuer mirror (untrusted host; the digest decides)") : v.mirrorTried ? `none — ${new URL(v.mirrorTried).host} sent no valid bytes` : "none", Boolean(v.bytesSource)]);
  if (v.printedHost) rows.push(["Host tercetak · printed host", v.printedHost === HOME ? `${HOME} (this verifier)` : `this code opens ${v.printedHost}, not ${HOME} — ${v.state === "verified" ? "its bytes were verified here anyway" : "checked here anyway; it did not pass"}`, v.printedHost === HOME || v.printedHost === location.host]);
  if (v.caps?.length) rows.push(["Kemampuan · capabilities", v.caps.join(", "), true]);
  return rows;
}

function openVerdict(slot) {
  const e = market.slots.get(slot);
  if (!e) return;
  const v = e.verdict;
  const d = $("#verdict");
  const body = $("#verdict-body");
  const head = el("div", null, "verdict-head");
  head.append(capBasah(v, { size: 150 }));
  const ht = el("div");
  ht.append(el("p", `Diperiksa di ${location.host} · checked at ${location.host}`, "verdict-domain"), el("h2", v.bundle?.n || v.printedName || `Card ${v.card_id || ""}`, "verdict-title", { id: "verdict-title" }));
  ht.append(el("p", `${STATES[v.state].word.join(" ").replace("- ", "")} — ${STATES[v.state].gloss}`, `verdict-word tone-${v.state === "verified" ? "ok" : "bad"}`));
  head.append(ht);
  const form = el("dl", null, "verdict-form");
  for (const [k, val, ok] of verdictRows(v)) {
    const dt = el("dt", k);
    const dd = el("dd", null, ok ? "ok" : "bad");
    dd.append(el("span", ok ? "✓ " : "✗ ", "mark", { "aria-hidden": "true" }), el("span", val), el("span", ok ? " (pass)" : " (fail)", "sr-only"));
    form.append(dt, dd);
  }
  const actions = el("div", null, "verdict-actions");
  const rm = el("button", "Remove from hand", "btn", { type: "button" });
  rm.addEventListener("click", () => { market.removeCard(slot); d.close(); });
  const close = el("button", "Close", "btn btn-ghost", { type: "button" });
  close.addEventListener("click", () => d.close());
  actions.append(rm, close);
  body.replaceChildren(head, form, actions);
  if (v.state === "unknown_issuer") body.insertBefore(el("p", "No trust button here: this is the fraud screen. Issuers are added only in ⚙ Settings → Issuers, from the issuer's own public-key file — never from a scanned card.", "verdict-note"), actions);
  d.showModal();
}

// ---------------------------------------------------------------- settings: issuers (IssuerImport)

function renderIssuers() {
  const ul = $("#issuer-list");
  const items = [];
  for (const i of market.issuers) items.push([`${i.name}`, `pinned · kid ${i.kid} · revocation: online list`, null]);
  for (const i of market.imported) items.push([i.name, `imported ${i.imported_at.slice(0, 10)} · kid ${i.kid} · fingerprint ${i.spki_sha256.slice(0, 16)} · ${i.list ? `list #${i.list.seq} imported ${i.list_imported_at.slice(0, 10)}` : "no revocation list imported (ordering refused)"}`, i.spki_sha256]);
  const sb = market.sandboxInfo();
  if (sb) items.push([sb.name, `this tab only · kid ${sb.kid} · fingerprint ${sb.fingerprint} · list #${sb.seq}`, null]);
  ul.replaceChildren(...items.map(([name, meta, sha]) => {
    const li = el("li");
    li.append(el("strong", name), el("span", meta, "issuer-meta"));
    if (sha) {
      const b = el("button", "Remove", "btn btn-small btn-ghost", { type: "button" });
      b.addEventListener("click", () => { market.removeIssuer(sha); renderIssuers(); });
      li.append(b);
    }
    return li;
  }));
}

async function importText(text) {
  const out = $("#import-result");
  let obj;
  try { obj = JSON.parse(text); } catch { out.textContent = "Not JSON: paste an issuer public-key file or a signed revocation list file."; return; }
  const r = obj && "seq" in obj && "revoked" in obj ? await market.importRevocationList(obj) : await market.importIssuer(obj);
  out.textContent = r.ok ? (r.issuer ? `Imported ${r.issuer.name} — fingerprint ${r.issuer.fingerprint}. Its cards stamp with the dashed local ring, never violet.` : `Revocation list #${r.seq} accepted (${r.revoked} revoked, ${r.status}).`) : `Refused: ${r.reason}`;
  out.dataset.tone = r.ok ? "ok" : "bad";
  renderIssuers();
}

// ---------------------------------------------------------------- BasketSheet + OrderReceipt (from tool payloads, never model prose)

function renderBasket(b) {
  const box = $("#basket");
  box.hidden = false;
  const sheet = el("div", null, "basket");
  sheet.append(el("h3", "Keranjang · Basket", "basket-title"), el("p", "Totals computed by code from each card's printed prices.", "basket-sub"));
  for (const s of b.stalls) {
    const blk = el("section", null, `basket-stall${s.closed ? " closed" : ""}`);
    blk.append(el("h4", `Slot ${s.slot} · ${s.seller}`), el("p", `harga per kartu ${s.prices_as_printed} / prices as printed ${s.prices_as_printed}`, "basket-date"));
    const tbl = el("table");
    for (const l of s.lines) {
      const tr = el("tr");
      tr.append(el("td", `${l.qty}×`), el("td", l.name), el("td", rupiah(l.total_idr), "num"));
      tbl.append(tr);
    }
    const tr = el("tr", null, "sub");
    tr.append(el("td"), el("td", "Subtotal"), el("td", rupiah(s.subtotal_idr), "num"));
    tbl.append(tr);
    blk.append(tbl);
    if (s.closed) blk.append(el("p", `Not counted — ${s.closed}`, "basket-refusal"));
    sheet.append(blk);
  }
  const tot = el("p", null, "basket-total");
  tot.append(el("span", "Total"), el("strong", b.grand_total_text));
  sheet.append(tot);
  if (b.budget_idr != null) sheet.append(el("p", b.within_budget ? `Within the budget of ${rupiah(b.budget_idr)}` : `Over the budget of ${rupiah(b.budget_idr)}`, b.within_budget ? "ok" : "bad"));
  if (b.pickup) sheet.append(el("p", `Pickup ${b.pickup}`, "basket-date"));
  for (const r of b.refusals) sheet.append(el("p", `Refused: slot ${r.slot}${r.item_id ? ` item ${r.item_id}` : ""} — ${r.reason}`, "basket-refusal"));
  box.replaceChildren(sheet);
}

function renderReceipt(r) {
  const box = $("#receipt");
  box.hidden = false;
  const card = el("div", null, "receipt");
  card.append(el("h3", `Pesan untuk ${r.seller}`, "basket-title"));
  card.append(el("p", r.opened
    ? "Siap di WhatsApp · WhatsApp has this message for the seller — you press send there; nothing is confirmed until the seller replies."
    : "Belum terkirim · Tap the link below to open WhatsApp with this message — you press send there; nothing is confirmed until the seller replies.", "receipt-note"));
  card.append(el("p", `To ${r.sent_to} — the number printed on verified card ${r.card_id}`, "basket-date"));
  card.append(el("pre", r.message, "receipt-msg"));
  const a = el("a", `wa.me/${r.sent_to.replace("+", "")} — open WhatsApp`, "btn", { href: r.wa_link, target: "_blank", rel: "noopener noreferrer" });
  card.append(a);
  card.append(el("p", r.opened ? "WhatsApp opened in a new tab with this message." : "Tap the link to open WhatsApp with this message.", "basket-sub"));
  // One receipt per stall in this visit (newest first), not just the last one.
  for (const old of [...box.children]) if (old.dataset.card === r.card_id) old.remove();
  card.dataset.card = r.card_id;
  box.prepend(card);
}

// ---------------------------------------------------------------- judge path

function pickupTonight() {
  const nowWib = new Date(Date.now() + 7 * 3600e3);
  let d = nowWib;
  if (nowWib.getUTCHours() * 60 + nowWib.getUTCMinutes() > 18 * 60 + 50) d = new Date(nowWib.getTime() + 86400e3);
  return `${d.toISOString().slice(0, 10)}T19:00`;
}

const QUERY = "Makan malam buat 4 orang, ada sate-nya, di bawah Rp150.000, ambil jam 7 malam — dari kartu yang saya scan.";

function putInChat(text) {
  const input = document.querySelector("#ns-input");
  if (!input) { announce("The assistant is not loaded yet.", "bad"); return; }
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

async function clearHand() { for (const s of [1, 2, 3]) if (market.slots.has(s)) market.removeCard(s); }

const sandboxCards = new Map(); // label → card
async function judgeRail() {
  const rail = $("#judge");
  rail.hidden = false;
  document.documentElement.classList.add("judge-mode");
  // Step 1: the timed stamp tour.
  const tour = $("#tour-cards");
  let t0 = null;
  const done = new Set();
  const timer = $("#tour-time");
  const stampDeck = (labels, container, timed) => container.replaceChildren(...labels.map((label) => {
    const b = el("button", null, "deck-card", { type: "button", "data-card": label });
    const img = el("img", null, null, { src: `/judge/cards/${label}.png`, alt: `${label}: ${CARD_META[label]} (demo card image)`, loading: "lazy", width: "120", height: "170" });
    b.append(img, el("span", `${label} · ${CARD_META[label]}`, "deck-label"));
    b.addEventListener("click", async () => {
      if (timed && t0 === null) { t0 = performance.now(); done.clear(); }
      b.classList.add("busy");
      const r = await scanDeckCard(label);
      b.classList.remove("busy");
      if (timed && r?.kind === "card") {
        done.add(label);
        const s = ((performance.now() - t0) / 1000).toFixed(1);
        timer.textContent = done.size >= TOUR.length ? `${TOUR.length} stamps in ${s} s (from your first tap)` : `${done.size}/${TOUR.length} · ${s} s`;
        log({ type: "tour", label, n: done.size, s: Number(s) });
      }
    });
    return b;
  }));
  stampDeck(TOUR, tour, true);
  stampDeck(EXTRAS, $("#tour-extras"), false);
  $("#tour-reset").addEventListener("click", async () => { t0 = null; done.clear(); timer.textContent = "ready"; await clearHand(); });
  // Step 2.
  $("#load-deck").addEventListener("click", async () => { await clearHand(); for (const c of DECK) await scanDeckCard(c); });
  // Step 3.
  $("#query-text").textContent = QUERY;
  $("#ask-btn").addEventListener("click", () => putInChat(QUERY));
  // Step 4: become the issuer.
  $("#sandbox-btn").addEventListener("click", sandboxStart);
  // Step 5.
  $("#send-ask").addEventListener("click", () => putInChat("Kirim pesanannya ke WhatsApp penjual. Send the order to the sellers on WhatsApp."));
}

async function sandboxStart() {
  const btn = $("#sandbox-btn");
  btn.disabled = true;
  const r = await market.createSandboxIssuer();
  if (!r.ok) { announce(r.reason, "bad"); btn.disabled = false; return; }
  $("#sandbox-fp").textContent = `${r.issuer.name} · kid ${r.issuer.kid} · fingerprint ${r.issuer.fingerprint} · non-extractable key, gone when this tab closes`;
  await clearHand();
  const sheets = $("#sandbox-sheets");
  sheets.replaceChildren();
  for (const label of DECK) {
    const src = await (await fetch(`/judge/cards/${label}.json`)).json();
    const bundle = await decodeBundle(bundleFromText(src.b1));
    bundle.n = bundle.n.replace("(DEMO)", "(JUDGE SANDBOX)");
    const issued = await market.sandboxIssue(bundle, 15, label);
    const card = issued.card;
    sandboxCards.set(label, card);
    const svg = renderSheet(sheetInput(card, bundle, { iat: card.iat, exp: card.exp, caps: 15, band: "JUDGE SANDBOX" }));
    const fig = el("figure", null, "sandbox-sheet");
    fig.append(svg, el("figcaption", `${label} sandbox · ${card.card_id}`));
    sheets.append(fig);
    // Feed the rendered sheet's PIXELS to the decoder — the same path as a camera frame.
    const canvas = await rasterSheet(svg, 1000);
    await decodeAndHandle(canvas, `sandbox:${label}`);
  }
  renderConsole();
  $("#sandbox-console").hidden = false;
  $("#gate-direct").hidden = false;
}

function renderConsole() {
  const info = market.sandboxInfo();
  const ul = $("#console-list");
  ul.replaceChildren(...info.cards.map((c) => {
    const li = el("li");
    const revoked = info.revoked.find((r) => r.card_id === c.card_id);
    li.append(el("span", `${c.seller} · ${c.card_id}`, "console-card"));
    if (revoked) li.append(el("span", `DICABUT — "${revoked.reason}" · list #${info.seq}`, "console-revoked"));
    else {
      const b = el("button", "Revoke", "btn btn-small btn-danger", { type: "button", "data-revoke": c.card_id });
      b.addEventListener("click", async () => {
        const reason = $("#revoke-reason").value.trim() || "card withdrawn by the issuer";
        const r = await market.sandboxRevoke(c.card_id, reason);
        announce(r.ok ? `Revoked by your sandbox key — list #${r.seq} signed in this tab. ${r.changed.length} card(s) in hand changed.` : r.reason, r.ok ? "" : "bad");
        renderConsole();
      });
      li.append(b);
    }
    return li;
  }));
}

/** Step 5 without a model: the same review dialog + order gate the agent's send_order goes through. */
async function directSend(label) {
  const card = sandboxCards.get(label);
  const out = $("#gate-result");
  if (!card) { out.textContent = "Create the sandbox issuer first (step 4)."; return; }
  const slot = [...market.slots.values()].find((e) => e.verdict.card_id === card.card_id)?.slot;
  if (!slot) { out.textContent = `${label} sandbox card is not in hand.`; return; }
  const offer = market.cardOffer({ slot });
  const first = offer.ok ? offer.menu?.[0]?.id : null;
  const args = { slot, items: [{ item_id: first || "x", qty: 2 }], pickup: pickupTonight() };
  const item = { action: "send_order", origin: location.origin, effect: "irreversible", arguments: args };
  try {
    const review = window.__tempelReview;
    if (!review) { const pre = market.prepareOrder(args); if (pre.ok) market.noteShown(args, pre); }
    const ok = review ? await review([item]) : window.confirm("Send this order?");
    if (!ok) { out.textContent = "Declined — nothing was sent."; out.dataset.tone = ""; return; }
    const r = await market.sendOrder(args, { shown: market.takeShown(args) });
    out.textContent = r.ok ? `Order handed to WhatsApp for ${r.seller}.` : `Refused: ${r.reason}`;
    out.dataset.tone = r.ok ? "ok" : "bad";
  } catch (e) {
    out.textContent = `Refused: ${e.message}`;
    out.dataset.tone = "bad";
  }
}

// ---------------------------------------------------------------- boot

// "Free requests left" for the site-paid default router (api/llm). Own-key chats do not use it.
// Refreshed on a timer and right after each chat call (the router answers with X-Tempel-Free-Left).
let quotaBusy = false;
async function refreshQuota() {
  const p = $("#free-left");
  if (!p || quotaBusy || !navigator.onLine || document.hidden) return;
  quotaBusy = true;
  try {
    const r = await fetch("/api/llm/quota", { cache: "no-store" });
    if (!r.ok) return;
    const q = await r.json();
    if (typeof q.left !== "number") return;
    p.hidden = false;
    p.replaceChildren();
    if (q.left > 0) {
      p.append(`Free assistant: ${q.left} requests left today (your own key in ⚙ does not use them).`);
    } else {
      p.append("Today's free assistant budget is used up — ");
      const b = el("button", "connect your own Otari or OpenRouter key", "btn btn-small btn-ghost", { type: "button" });
      b.addEventListener("click", () => document.querySelector("[data-ns-slot='settings']")?.scrollIntoView({ behavior: "smooth" }));
      p.append(b, " Scanning and verifying still work.");
    }
  } catch { /* the quota line is a courtesy; the router itself is the gate */ } finally { quotaBusy = false; }
}
try {
  let t = null;
  new PerformanceObserver((list) => {
    if (list.getEntries().some((e) => /\/api\/llm\/chat\//.test(e.name))) { clearTimeout(t); t = setTimeout(refreshQuota, 400); }
  }).observe({ type: "resource", buffered: false });
} catch { /* older engines: the 10 s timer still updates the line */ }

async function main() {
  market = await App.ready;
  refreshQuota();
  setInterval(refreshQuota, 10_000);
  window.__tempel = { market, scanDeckCard, handleTexts, decodeAndHandle, directSend };
  market.onChange(renderSlots);
  market.on("basket", renderBasket);
  market.on("receipt", renderReceipt);
  renderSlots();
  addEventListener("online", () => { netStatus(); market.refresh(); });
  addEventListener("offline", netStatus);
  setInterval(() => { if (navigator.onLine && market.slots.size) market.refresh(); }, 60_000);

  // Viewfinder controls.
  $("#cam-btn").addEventListener("click", () => (stream ? stopCamera() : startCamera()));
  if (!navigator.mediaDevices?.getUserMedia) $("#cam-btn").hidden = true;
  $("#photo").addEventListener("change", async (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    try { await decodeAndHandle(await loadImage(url), "photo"); } catch (e) { announce(e.message, "bad"); } finally { URL.revokeObjectURL(url); ev.target.value = ""; }
  });
  $("#vf-ask-cancel").addEventListener("click", () => { market.clearPending(); hideAsk(); announce("Held code cleared."); });
  $("#paste-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const texts = $("#paste-text").value.split(/\s+/).filter(Boolean);
    if (texts.length) await handleTexts(texts, "paste");
  });

  // Demo deck (the empty state): one tap each, pixels through the decoder.
  $("#deck").replaceChildren(...DECK.map((label) => {
    const b = el("button", null, "deck-card", { type: "button", "data-card": label });
    b.append(el("img", null, null, { src: `/judge/cards/${label}.png`, alt: `Demo card ${label}`, width: "120", height: "170", loading: "lazy" }), el("span", `${label} · demo`, "deck-label"));
    b.addEventListener("click", () => scanDeckCard(label));
    return b;
  }));

  // Settings.
  $("#settings-btn").addEventListener("click", () => { renderIssuers(); $("#settings").showModal(); });
  $("#settings-close").addEventListener("click", () => $("#settings").close());
  $("#ai-settings").addEventListener("click", () => { $("#settings").close(); document.querySelector("[data-ns-slot='settings']")?.scrollIntoView({ behavior: "smooth" }); });
  $("#import-file").addEventListener("change", async (ev) => { const f = ev.target.files?.[0]; if (f) await importText(await f.text()); ev.target.value = ""; });
  $("#import-form").addEventListener("submit", async (ev) => { ev.preventDefault(); await importText($("#import-text").value); });

  if (JUDGE) await judgeRail();
  for (const label of ["C1", "C2"]) $(`[data-direct='${label}']`)?.addEventListener("click", () => directSend(label));

  // The printed kunci URL (stock camera path): /K/<base32> verifies on load.
  if (/^\/K\//i.test(location.pathname)) await handleTexts([`${location.origin}${location.pathname}`], "url");
  document.body.dataset.ready = "1";
}
main();
