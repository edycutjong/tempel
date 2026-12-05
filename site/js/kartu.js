// /kartu — the card maker. The issuer key is created in this tab (extractable only so it can be
// backed up: "export or lose this issuer"), cards are signed with paper-peer's issueCard (the same
// library the verifier uses) and printed from the same A5 renderer the deck and the sandbox use.
import { renderSheet } from "./sheet.js";
import { qrMatrix } from "./qr.js";
import {
  generateIssuerKey, exportSpki, importPrivateJwk, exportPrivateJwk, kidOf, sha256, hex, b64,
  validateBundle, encodeBundle, issueCard, signRevocationList, bundleToText, CAPS, MAX_BUNDLE_BYTES,
} from "../vendor/paper-peer/index.js";

// The isi QR cap: the largest bundle the decode-matrix simulation still read after photocopy
// generations (evidence/decode-matrix.json, labelled simulation). Hard cap here.
// = evidence/decode-matrix.json "kartu_cap_bytes" (a test keeps the two equal).
export const KARTU_CAP_BYTES = Math.min(MAX_BUNDLE_BYTES, 530);

const $ = (s) => document.querySelector(s);
const el = (tag, text, cls, attrs) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};
const DAYS = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];
const CAP_LABELS = [["offer", "Menu + prices"], ["hours", "Hours"], ["order_wa", "WhatsApp orders"], ["location", "Location"], ["preorder", "Pre-orders"]];
const PINNED = /tempel (demo|pilot) issuer/i;

const state = { issuer: null, cards: [], revoked: [], seq: 0, current: null, bundle: null, bytes: null };

function msg(sel, text, tone = "") { const m = $(sel); m.textContent = text; m.dataset.tone = tone; }

function download(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
  const a = el("a", null, null, { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------------------------------------------------------------- issuer key

async function setIssuer(name, privateKey, publicKey, extra = {}) {
  const spki = await exportSpki(publicKey);
  const kid = hex(await kidOf(spki));
  const pinned = await fetch("/trust/issuers.json").then((r) => r.json()).catch(() => ({ issuers: [] }));
  if (pinned.issuers.some((i) => i.kid === kid)) throw new Error("this key's id collides with a pinned issuer; create another key");
  state.issuer = { name, privateKey, spki, kid, fp: hex(await sha256(spki)).slice(0, 16) };
  state.cards = extra.cards || [];
  state.revoked = extra.revoked || [];
  state.seq = extra.seq || 0;
  $("#issuer-none").hidden = true;
  $("#issuer-have").hidden = false;
  $("#issuer-fp").textContent = `${name} · kid ${kid} · fingerprint ${state.issuer.fp}`;
  renderIssued();
  refresh();
}

async function createIssuer() {
  const name = $("#issuer-name").value.trim();
  if (!name) return msg("#issuer-msg", "Give the issuer a name first.", "bad");
  if (PINNED.test(name)) return msg("#issuer-msg", "That name belongs to a pinned issuer.", "bad");
  const keys = await generateIssuerKey({ extractable: true });
  await setIssuer(name.slice(0, 60), keys.privateKey, keys.publicKey);
  msg("#issuer-msg", "Issuer key created in this tab. Export the backup now.");
}

async function loadIssuer(file) {
  try {
    const f = JSON.parse(await file.text());
    if (f.type !== "tempel-issuer-key" || !f.jwk) throw new Error("not a Tempel issuer key backup");
    const privateKey = await importPrivateJwk(f.jwk, { extractable: true });
    const pub = { kty: f.jwk.kty, crv: f.jwk.crv, x: f.jwk.x, y: f.jwk.y };
    const publicKey = await crypto.subtle.importKey("jwk", pub, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    await setIssuer(f.name, privateKey, publicKey, f);
    msg("#issuer-msg", `Loaded ${f.name} with ${state.cards.length} card(s) and list #${state.seq}.`);
  } catch (e) {
    msg("#issuer-msg", `Could not load: ${e.message}`, "bad");
  }
}

async function exportKey() {
  const jwk = await exportPrivateJwk(state.issuer.privateKey);
  download(`tempel-issuer-${state.issuer.kid}-KEEP-SECRET.json`, { type: "tempel-issuer-key", name: state.issuer.name, kid: state.issuer.kid, spki_b64: b64(state.issuer.spki), jwk, cards: state.cards, revoked: state.revoked, seq: state.seq });
}
const publicFile = () => ({ type: "tempel-issuer", name: state.issuer.name, kid: state.issuer.kid, spki_b64: b64(state.issuer.spki) });

async function signedList() {
  state.seq += 1;
  const now = new Date();
  return signRevocationList(state.issuer.privateKey, { kid: state.issuer.kid, seq: state.seq, issued_at: now.toISOString(), next_update: new Date(now.getTime() + 30 * 86400e3).toISOString(), revoked: state.revoked });
}

// ---------------------------------------------------------------- form → bundle

function minutes(v) { const [h, m] = String(v).split(":").map(Number); return h * 60 + m; }

function menuRow(name = "", price = "") {
  const row = el("div", null, "k-item");
  const n = el("input", null, null, { type: "text", maxlength: "32", "aria-label": "Item name", value: name });
  const p = el("input", null, null, { type: "number", min: "0", step: "500", "aria-label": "Price in rupiah", value: String(price) });
  const x = el("button", "×", "btn btn-small btn-ghost", { type: "button", "aria-label": "Remove item" });
  x.addEventListener("click", () => { row.remove(); refresh(); });
  row.append(n, p, x);
  return row;
}

function readBundle() {
  const f = $("#seller");
  const closed = [...document.querySelectorAll("#f-days input")].reduce((m, c, i) => m | (c.checked ? 1 << i : 0), 0);
  const m = [...document.querySelectorAll("#f-menu .k-item")].map((row, i) => {
    const [n, p] = row.querySelectorAll("input");
    return [`m${i + 1}`, n.value.trim(), Number(p.value)];
  }).filter(([, n]) => n);
  const b = { t: 1, n: f.n.value.trim(), o: [minutes(f.open.value), minutes(f.close.value), closed], w: f.w.value.trim(), lang: "id,en", cur: "IDR", m };
  if (f.g.value.trim()) b.g = f.g.value.trim();
  if (f.l.value.trim()) b.l = f.l.value.trim();
  if (f.p.value.trim()) b.p = f.p.value.trim();
  return b;
}
const readCaps = () => [...document.querySelectorAll("#f-caps input")].reduce((m, c) => m | (c.checked ? CAPS[c.value] : 0), 0);

let seqRefresh = 0;
async function refresh() {
  const my = ++seqRefresh;
  let bundle, bytes;
  try {
    bundle = readBundle();
    if (PINNED.test(bundle.n)) throw new Error("bundle: name may not claim a pinned issuer");
    validateBundle(bundle);
    bytes = await encodeBundle(bundle);
  } catch (e) {
    if (my !== seqRefresh) return;
    msg("#form-msg", e.message.replace(/^bundle: /, "Fix: "), "bad");
    $("#issue").disabled = true;
    return;
  }
  if (my !== seqRefresh) return;
  const isiText = bundleToText(bytes);
  const v = qrMatrix(isiText).version;
  $("#meter").max = KARTU_CAP_BYTES;
  $("#meter").value = bytes.length;
  $("#meter-text").textContent = `isi ${bytes.length} B / cap ${KARTU_CAP_BYTES} B · QR v${v}`;
  const over = bytes.length > KARTU_CAP_BYTES;
  msg("#form-msg", over ? `Too big: ${bytes.length} B > ${KARTU_CAP_BYTES} B, the largest big code that still decoded after 2 simulated photocopies (jsQR, 1280 px photo — evidence/decode-matrix.json). Shorten the policy or the menu.` : state.issuer ? "Ready to sign." : "Create or load an issuer key to sign this card.", over ? "bad" : "");
  $("#issue").disabled = over || !state.issuer;
  state.bundle = bundle;
  state.bytes = bytes;
  if (!state.current || state.current.dirty !== false) {
    // Unsigned preview: the kunci slot shows a placeholder that is not a card.
    preview({ bundle, kunci: "HTTPS://TEMPEL.EDYCU.DEV/K/PREVIEWNOTSIGNED", isi: isiText, card_id: "— not signed —", issuer: state.issuer?.name || "— no issuer yet —", iat: Math.floor(Date.now() / 1000), exp: null, caps: readCaps(), band: "PREVIEW", ghost: true }, false);
  }
}

function preview(input, signed) {
  const svg = renderSheet({ ...input, band: signed ? input.band : "PREVIEW · not signed" });
  svg.id = "print-sheet";
  $("#sheet-holder").replaceChildren(svg);
  $("#preview-label").textContent = signed ? `Signed card ${input.card_id} — print at 100% on A5` : "Preview — not signed yet";
  $("#print").disabled = !signed;
}

async function issue() {
  const caps = readCaps();
  const days = Math.max(1, Math.min(400, Number($("#f-days-valid").value) || 180));
  const iat = Math.floor(Date.now() / 1000) - 60;
  const exp = iat + days * 86400;
  const issued = await issueCard({ privateKey: state.issuer.privateKey, spki: state.issuer.spki, bundle: state.bundle, caps, iat, exp });
  const card = { card_id: issued.cardId, seller: state.bundle.n, kunci_url: issued.kunciUrl, t1: issued.t1, b1: issued.b1, iat, exp, caps };
  state.cards.push(card);
  state.current = { ...card, dirty: false };
  preview({ bundle: state.bundle, kunci: card.kunci_url, isi: card.b1, card_id: card.card_id, issuer: state.issuer.name, iat, exp, caps, band: null, ghost: true }, true);
  renderIssued();
  msg("#form-msg", `Signed ${card.card_id}. Print it, and export your key backup so you can revoke it later.`, "ok");
}

function renderIssued() {
  $("#issued").replaceChildren(...state.cards.map((c) => {
    const li = el("li");
    const r = state.revoked.find((x) => x.card_id === c.card_id);
    li.append(el("span", `${c.seller} · ${c.card_id}`, "console-card"));
    if (r) li.append(el("span", `DICABUT — "${r.reason}"`, "console-revoked"));
    else {
      const b = el("button", "Revoke", "btn btn-small btn-danger", { type: "button" });
      b.addEventListener("click", async () => {
        state.revoked = [...state.revoked, { card_id: c.card_id, at: new Date().toISOString(), reason: ($("#revoke-why").value.trim() || "card withdrawn by the issuer").slice(0, 120) }];
        const list = await signedList();
        download(`tempel-revocations-${state.issuer.kid}-seq${list.seq}.json`, list);
        msg("#issuer-msg", `Revoked ${c.card_id}: signed list #${list.seq} downloaded. Buyers import it in Settings → Issuers (or host it yourself).`);
        renderIssued();
      });
      li.append(b);
    }
    return li;
  }));
}

// ---------------------------------------------------------------- boot

function init() {
  $("#f-days").replaceChildren(el("span", "Closed on:", "k-days-label"), ...DAYS.map((d, i) => {
    const lab = el("label", null, "k-day");
    const c = el("input", null, null, { type: "checkbox", value: String(i) });
    lab.append(c, document.createTextNode(` ${d}`));
    return lab;
  }));
  $("#f-caps").replaceChildren(...CAP_LABELS.map(([k, label]) => {
    const lab = el("label", null, "k-day");
    const c = el("input", null, null, { type: "checkbox", value: k });
    c.checked = true;
    lab.append(c, document.createTextNode(` ${label}`));
    return lab;
  }));
  for (const [n, p] of [["Gado-gado", 15000], ["Ketoprak", 14000], ["Lontong sayur", 12000], ["Es teh manis", 4000]]) $("#f-menu").append(menuRow(n, p));
  $("#add-item").addEventListener("click", () => { if (document.querySelectorAll("#f-menu .k-item").length < 12) { $("#f-menu").append(menuRow()); refresh(); } });
  $("#seller").addEventListener("input", () => { if (state.current) state.current.dirty = true; refresh(); });
  $("#issuer-create").addEventListener("click", createIssuer);
  $("#issuer-load").addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) loadIssuer(f); e.target.value = ""; });
  $("#export-key").addEventListener("click", exportKey);
  $("#export-pub").addEventListener("click", () => download(`tempel-issuer-${state.issuer.kid}.public.json`, publicFile()));
  $("#export-list").addEventListener("click", async () => download(`tempel-revocations-${state.issuer.kid}-seq${state.seq + 1}.json`, await signedList()));
  $("#issue").addEventListener("click", () => issue().catch((e) => msg("#form-msg", e.message, "bad")));
  $("#print").addEventListener("click", () => window.print());
  window.__kartu = { state, publicFile, signedList, issue, createIssuer };
  refresh();
  document.body.dataset.ready = "1";
}
init();
