// The verification desk shared by /about (hero) and /pitch (attack slide).
// It runs the product's own path on a deck image, in this browser: pixels → site/js/qr.js decodeCodes →
// Market.verify (paper-peer, WebCrypto ECDSA P-256, pinned trust list, live signed revocation list) →
// capBasah stamp. Nothing here is recorded. It keeps no state on the device (no seq/list stores).
// No innerHTML anywhere: the pages run under require-trusted-types-for 'script'.
import { Market, issuersFromTrustList, httpRevocationFetcher, readBounded } from "/js/market.js";
import { decodeCodes, loadImage } from "/js/qr.js";
import { capBasah } from "/js/stamp.js";
import { acceptRevocationList, pointerFromText, wibDate } from "/vendor/paper-peer/index.js";

/** The six deck sheets the desk can check (images in /judge/cards, the same ones /judge uses). */
export const SHEETS = [
  { label: "C1COPY", word: "FOTOKOPI", gloss: "simulated copy, gen 2" },
  { label: "C1", word: "ASLI", gloss: "the original" },
  { label: "F1", word: "STIKER PALSU", gloss: "look-alike, other key" },
  { label: "F2", word: "HARGA DIUBAH", gloss: "price edited" },
  { label: "C4", word: "DICABUT", gloss: "revoked by its issuer" },
  { label: "F3", word: "KEDALUWARSA", gloss: "expired" },
];

/** The verifier's five checks, in the order paper-peer runs them (verify.js). */
export const CHECKS = [
  { id: "format", word: "FORMAT", gloss: "format" },
  { id: "signature", word: "TANDA TANGAN", gloss: "signature" },
  { id: "validity", word: "MASA BERLAKU", gloss: "validity" },
  { id: "revocation", word: "PENCABUTAN", gloss: "revocation" },
  { id: "digest", word: "ISI", gloss: "contents digest" },
];

let marketP = null;
/** One Market per page, built exactly like the app's (site/js/app.js) minus the device stores. */
export function market() {
  marketP ||= (async () => {
    const m = new Market({
      fetchRevocationList: httpRevocationFetcher(),
      fetchBundle: async (url) => readBounded(await fetch(url, { credentials: "omit" })),
    });
    const res = await fetch("/trust/issuers.json", { cache: "no-cache" });
    m.issuers = issuersFromTrustList(res.ok ? await res.json() : null);
    return m;
  })();
  return marketP;
}

const hex = (bytes, n = bytes.length) => [...bytes.slice(0, n)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Decode + verify one deck sheet. Returns the verdict, per-check rows and the measured times. */
export async function check(label) {
  const m = await market();
  const img = await loadImage(`/judge/cards/${label}.png`);
  const d = await decodeCodes(img);
  const kunci = d.texts.find((t) => !/^B1:/.test(t)) || null;
  const isi = d.texts.find((t) => /^B1:/.test(t)) || null;
  const t0 = performance.now();
  const v = kunci ? await m.verify({ text: kunci, bundle: isi }) : { state: "not_a_card", checks: [] };
  const verifyMs = Math.round(performance.now() - t0);
  let pointerBytes = null;
  try { pointerBytes = kunci ? pointerFromText(kunci).bytes.length : null; } catch { pointerBytes = null; }
  return { label, v, rows: rowsFor(v, pointerBytes), decode: { engine: d.engine, ms: d.ms, codes: d.texts.length }, verifyMs, at: new Date() };
}

/** Per-check rows with the verifier's own words. A check the verifier never reached says so. */
export function rowsFor(v, pointerBytes) {
  return CHECKS.map((c) => {
    const r = (v.checks || []).find((x) => x.id === c.id);
    if (!r) return { ...c, status: "skip", detail: "not reached" };
    let detail = r.detail || "";
    if (r.ok) {
      if (c.id === "format") detail = `${v.form === "K" ? "/K/ link" : "T1 text"} · ${pointerBytes ?? "?"} bytes`;
      if (c.id === "signature") detail = `${v.issuer?.class === "pinned" ? "pinned" : v.issuer?.class || "?"} issuer · kid ${v.kid}`;
      if (c.id === "validity") detail = v.exp ? `until ${wibDate(v.exp)} WIB` : "in date";
      if (c.id === "revocation") detail = `list #${v.revocation?.seq ?? "?"} · signed · ${r.detail || "fresh"}`;
      if (c.id === "digest") detail = v.pointer?.digest ? `sha256 ${hex(v.pointer.digest, 4)}… = signed` : "matches";
    } else if (c.id === "revocation" && v.state === "revoked") {
      detail = `listed: "${r.detail}"`;
    }
    return { ...c, status: r.ok ? "pass" : "fail", detail };
  });
}

/** The product's own stamp for this verdict (site/js/stamp.js). */
export function stampFor(v, { press = true } = {}) {
  return capBasah(v, { size: 220, press });
}

/** Fetch an issuer's live signed revocation list and verify its signature here (paper-peer). */
export async function liveList(kid = "5a42fa3a") {
  const m = await market();
  const iss = m.issuers.find((i) => i.kid === kid);
  if (!iss) return { ok: false, reason: "issuer not pinned" };
  const res = await fetch(iss.revocation_url, { cache: "no-store" });
  if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
  const list = await res.json();
  const r = await acceptRevocationList(list, { spki: iss.spki, kidHex: kid, minSeq: iss.min_seq ?? 0 });
  return { ...r, issuer: iss.name, fetchedAt: new Date() };
}

/** "14:02 WIB" for a Date, in Jakarta time whatever the visitor's zone. */
export function wib(date) {
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false }).format(date)} WIB`;
}
