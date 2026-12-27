// The page model ("App.page" in the agentify-website pattern): the cards in hand and every
// operation on them. The page's own buttons and the agents' website_* tools call the SAME
// methods, so one set of rules holds for both. Operations refuse bad input with
// {ok:false, reason} and change nothing.
//
// Safety does not depend on which agent calls: the sponsor runtime offers every website_*
// tool to every agent of the top network (runtime/runner.js buildToolTable), so the gates
// that matter (verified card, fresh revocation status, the card's own WhatsApp number, the
// structured opening window) are enforced here, in code.
import {
  CAPS, grantedFacts, hoursInWords, wibDate, hhmm, verifyCard, pointerFromText, bundleFromText,
  acceptRevocationList, mirrorBaseFor, fromB64, base32Encode, b64, hex, sha256, kidOf, importSpki,
  generateIssuerKey, exportSpki, issueCard, signRevocationList, bytesEqual, decodeBundle, parsePointer,
} from "../vendor/paper-peer/index.js";

export const SLOTS = [1, 2, 3];
const NOTE_MAX = 140;
const rupiah = (n) => `Rp${Number(n).toLocaleString("id-ID")}`;
const WD_ID = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];

/** Trust list (pinned issuers) → verifyCard issuer entries. */
export function issuersFromTrustList(trust) {
  return (trust?.issuers || []).map((i) => ({
    kid: i.kid, name: i.name, class: "pinned", spki: fromB64(i.spki_b64), mirrors: i.mirrors || [],
    revocation_url: i.revocation_url, min_seq: i.min_seq ?? 0, scope_note: i.scope_note,
  }));
}

/** Parse "YYYY-MM-DDTHH:MM" as WIB wall time. Returns {date, minutes, weekday(Mon=0), unix} or null. */
export function parsePickup(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(text || ""));
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  if (h > 23 || mi > 59) return null;
  const unix = Date.UTC(y, mo - 1, d, h - 7, mi) / 1000;
  const check = new Date((unix + 7 * 3600) * 1000);
  if (check.getUTCDate() !== d || check.getUTCMonth() !== mo - 1) return null;
  return { date: `${m[1]}-${m[2]}-${m[3]}`, minutes: h * 60 + mi, weekday: (check.getUTCDay() + 6) % 7, unix };
}

/**
 * Is the stall open at this pickup? Uses ONLY the structured window o = [open, close, closed_wd].
 * `share` = the card grants the hours cap. Without it the window still gates the order, but the
 * refusal never spells the hours out. (Whether one proposed pickup is open still answers yes/no —
 * the gate needs the window — so the hours are not printed, not unknowable.)
 */
export function openAt(o, pickup, { share = true } = {}) {
  const [open, close, closed] = o;
  let businessDay = pickup.weekday;
  let inside;
  if (close > open) {
    inside = pickup.minutes >= open && pickup.minutes < close;
  } else {
    // Past midnight: before `close` belongs to the previous day's opening.
    if (pickup.minutes < close) { inside = true; businessDay = (pickup.weekday + 6) % 7; }
    else inside = pickup.minutes >= open;
  }
  const hidden = "not open at that time (this card does not share its hours — ask the seller)";
  if (!inside) return { ok: false, reason: share ? `closed at ${hhmm(pickup.minutes)} — ${hoursInWords(o)}` : hidden };
  if (closed & (1 << businessDay)) return { ok: false, reason: share ? `closed on ${WD_ID[businessDay]} — ${hoursInWords(o)}` : hidden };
  return { ok: true };
}

/**
 * The issuer's live revocation list over HTTP. The Service Worker answers from its offline copy
 * only when the network fails and says so in a header; the copy is then marked so the page and
 * the bridge report "offline copy" and ordering is refused.
 */
export function httpRevocationFetcher(fetchImpl = (...a) => fetch(...a)) {
  return async (issuer) => {
    if (!issuer.revocation_url) return null;
    // Bounded: peer calls now wait on this (consent re-gate), so a hung endpoint must fall through
    // to the last list seen on this device instead of stalling every tool call.
    const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined;
    const res = await fetchImpl(issuer.revocation_url, { cache: "no-store", credentials: "omit", signal });
    if (!res.ok) return null;
    const list = await res.json();
    return res.headers.get("x-tempel-cache") === "offline-copy" ? { __cached: true, list } : list;
  };
}

/** Highest revocation seq seen per kid, kept in localStorage (anti-rollback across reloads). */
// Reading `localStorage` itself throws where storage is blocked (e.g. a third-party frame), so it
// is touched only inside try. Saves MERGE with what is stored, keeping the higher seq per kid, so a
// second tab holding an older value can never lower the floor.
const storageOf = (storage) => { try { return storage === undefined ? globalThis.localStorage : storage; } catch { return null; } };
function mergedStore(storage, key, better) {
  const read = () => { try { return JSON.parse(storageOf(storage)?.getItem(key) || "{}"); } catch { return {}; } };
  return {
    load: read,
    save: (o) => {
      try {
        const merged = read();
        for (const [k, v] of Object.entries(o)) if (!(k in merged) || better(v, merged[k])) merged[k] = v;
        storageOf(storage)?.setItem(key, JSON.stringify(merged));
      } catch { /* storage blocked: min_seq floor and this tab's memory still apply */ }
    },
  };
}
export function localSeqStore(storage = undefined, key = "tempel-revocation-seq-v1") {
  return mergedStore(storage, key, (a, b) => a > b);
}

/**
 * The last ACCEPTED signed list per kid, kept in localStorage. A revocation this device has seen must
 * never be undone by a failing or replayed transport: when the live list is unreachable or rejected,
 * the stored list still applies (re-verified on every use), reported as "stale" so ordering stays refused.
 */
export function localListStore(storage = undefined, key = "tempel-revocation-lists-v1") {
  return mergedStore(storage, key, (a, b) => (a?.seq ?? -1) > (b?.seq ?? -1));
}

/** Read at most `max` bytes of an untrusted body (a mirror's bundle.tpb); null when over. */
export async function readBounded(res, max = 8192) {
  if (!res.ok || !res.body) return null;
  const reader = res.body.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { try { await reader.cancel(); } catch {} return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const NOW_WORDS = (unix) => { const d = new Date((unix + 7 * 3600) * 1000); return `${d.toISOString().slice(0, 16).replace("T", " ")} WIB (${WD_ID[(d.getUTCDay() + 6) % 7]})`; };
const PENDING_TTL_S = 30;

export class Market {
  /**
   * @param {object} deps
   * @param {Array} deps.issuers verifyCard issuer entries (pinned first)
   * @param {(issuer)=>Promise<object|null>} [deps.fetchRevocationList] returns the raw signed list or null
   * @param {(url)=>Promise<Uint8Array|null>} [deps.fetchBundle] mirror fetch of bundle.tpb
   * @param {()=>number} [deps.now] unix seconds
   * @param {(url)=>any} [deps.openWindow] window.open stand-in
   */
  constructor({ issuers = [], fetchRevocationList = async () => null, fetchBundle = async () => null, now = () => Math.floor(Date.now() / 1000), openWindow = null, seqStore = null, listStore = null, issuerStore = null } = {}) {
    this.issuers = issuers; // pinned (the trust list)
    // Imported issuers (Settings → Issuers): SPKI + name, keyed by SHA-256(SPKI), with their imported signed list.
    this.issuerStore = issuerStore;
    this.imported = (() => { try { return issuerStore?.load?.() || []; } catch { return []; } })();
    this.sandbox = null; // the /judge tab issuer (non-extractable key, this tab only)
    this.pending = null; // a held kunci waiting for its isi (mirror unreachable), or a held isi waiting for its kunci
    this.last = { basket: null, receipt: null };
    this.fetchRevocationList = fetchRevocationList;
    this.fetchBundle = fetchBundle;
    this.now = now;
    this.openWindow = openWindow;
    this.slots = new Map();
    // Anti-rollback state (A6/A15) survives reloads: highest seq seen per issuer kid.
    this.seqStore = seqStore;
    this.highestSeq = new Map(Object.entries(seqStore?.load?.() || {}));
    // Revocation is monotonic on this device: the last accepted list per kid (see localListStore).
    this.listStore = listStore;
    this.lastList = new Map(Object.entries((() => { try { return listStore?.load?.() || {}; } catch { return {}; } })()));
    this.listeners = new Set();
    this.version = 0;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  on(type, fn) { (this.events ||= new Map()).set(fn, type); return () => this.events.delete(fn); }
  _emit(type, data) { for (const [fn, t] of this.events || []) if (t === type) { try { fn(data); } catch (e) { console.error(e); } } }
  _changed() { this.version++; for (const fn of this.listeners) { try { fn(this); } catch (e) { console.error(e); } } }

  /** Revocation for one issuer: fetch, verify signature + anti-rollback; never trust transport. */
  async revocationFor(kidHex, issuer) {
    if (issuer.class === "local") return this._listStatus(kidHex, issuer, this.sandbox?.list ?? null, "local (this tab)");
    if (issuer.class === "imported") {
      const imp = this.imported.find((i) => i.spki_sha256 === issuer.spki_sha256);
      return this._listStatus(kidHex, issuer, imp?.list ?? null, imp?.list_imported_at ? `imported ${imp.list_imported_at.slice(0, 10)}` : "imported");
    }
    if (issuer.class !== "pinned") return { status: "unknown", source: "none" };
    let raw = null;
    let cached = false;
    try {
      const got = await this.fetchRevocationList(issuer);
      // The app's fetcher may say the bytes came from the offline cache, not the network.
      if (got && got.__cached) { cached = true; raw = got.list; } else raw = got;
    } catch { raw = null; }
    if (!raw) return this._lastSeen(kidHex, issuer, "unreachable");
    const r = await acceptRevocationList(raw, {
      spki: issuer.spki, kidHex, highestSeq: this.highestSeq.get(kidHex) ?? -1, minSeq: issuer.min_seq ?? 0, now: this.now() * 1000,
    });
    if (!r.ok) return this._lastSeen(kidHex, issuer, "rejected", r.reason);
    this.highestSeq.set(kidHex, r.list.seq);
    try { this.seqStore?.save?.(Object.fromEntries(this.highestSeq)); } catch {}
    this.lastList.set(kidHex, r.list);
    try { this.listStore?.save?.(Object.fromEntries(this.lastList)); } catch {}
    return { status: r.status, list: r.list, source: cached ? "issuer list (offline copy)" : "online", cached, asOf: r.list.issued_at, seq: r.list.seq };
  }

  /**
   * The live list failed (unreachable / rejected): fall back to the last list this device accepted, so a
   * revocation already seen is not undone by an outage or a replay (on this device, while its storage
   * persists). Never "fresh" ⇒ never orderable.
   */
  async _lastSeen(kidHex, issuer, source, detail = undefined) {
    const last = this.lastList.get(kidHex);
    if (!last) return { status: "unknown", source, detail };
    const r = await acceptRevocationList(last, { spki: issuer.spki, kidHex, highestSeq: -1, minSeq: issuer.min_seq ?? 0, now: this.now() * 1000 });
    if (!r.ok) return { status: "unknown", source, detail };
    return { status: "stale", list: r.list, source: `last list seen on this device (#${r.list.seq}); live list ${source}`, cached: true, asOf: r.list.issued_at, seq: r.list.seq, detail };
  }

  /** A held list (sandbox / imported): signature + staleness re-checked on every use. */
  async _listStatus(kidHex, issuer, list, source) {
    if (!list) return { status: "unknown", source: `${source}: no list` };
    const r = await acceptRevocationList(list, { spki: issuer.spki, kidHex, highestSeq: -1, minSeq: 0, now: this.now() * 1000 });
    if (!r.ok) return { status: "unknown", source, detail: r.reason };
    return { status: r.status, list: r.list, source, asOf: r.list.issued_at, seq: r.list.seq };
  }

  /** Every issuer a card may verify against: pinned first, then imported, then this tab's sandbox. */
  trustedIssuers() {
    const imported = this.imported.map((i) => ({ kid: i.kid, name: i.name, class: "imported", spki: fromB64(i.spki_b64), spki_sha256: i.spki_sha256, mirrors: [] }));
    return [...this.issuers, ...imported, ...(this.sandbox ? [this.sandbox.issuer] : [])];
  }

  _saveImported() { try { this.issuerStore?.save?.(this.imported); } catch {} }

  /**
   * Settings → Issuers: import an issuer's public-key file {type:"tempel-issuer", name, spki_b64}.
   * Never from a scanned card. A kid equal to a pinned kid is refused (A16): the 4-byte kid is only a
   * search hint, and a ground collision must not let a second key sit beside a pinned one.
   */
  async importIssuer(file) {
    const f = typeof file === "string" ? safeJson(file) : file;
    if (!f || typeof f.name !== "string" || typeof f.spki_b64 !== "string") return { ok: false, reason: "not an issuer public-key file (needs name and spki_b64)" };
    const name = f.name.trim().slice(0, 80);
    if (!name) return { ok: false, reason: "issuer name is empty" };
    let spki;
    try { spki = fromB64(f.spki_b64); await importSpki(spki); } catch { return { ok: false, reason: "spki_b64 is not a P-256 public key" }; }
    const kid = hex(await kidOf(spki));
    const spkiSha = hex(await sha256(spki));
    const pinned = this.issuers.find((i) => i.kid === kid);
    if (pinned) return { ok: false, reason: `refused: this key's id ${kid} equals the pinned issuer "${pinned.name}" — a colliding key can never be trusted beside it (A16)` };
    if (this.imported.some((i) => i.spki_sha256 === spkiSha)) return { ok: false, reason: "this issuer is already imported" };
    if (/tempel (demo|pilot) issuer/i.test(name)) return { ok: false, reason: "refused: that name belongs to a pinned issuer" };
    const entry = { name: `${name} (imported)`, kid, spki_b64: b64(spki), spki_sha256: spkiSha, imported_at: new Date(this.now() * 1000).toISOString(), list: null, list_imported_at: null };
    this.imported.push(entry);
    this._saveImported();
    this._changed();
    return { ok: true, issuer: { name: entry.name, kid, fingerprint: spkiSha.slice(0, 16) } };
  }

  /** Settings → Issuers: import a signed revocation list for an imported issuer (anti-rollback per issuer). */
  async importRevocationList(file) {
    const list = typeof file === "string" ? safeJson(file) : file;
    if (!list || typeof list.kid !== "string") return { ok: false, reason: "not a revocation list file" };
    if (this.issuers.some((i) => i.kid === list.kid)) return { ok: false, reason: "a pinned issuer's list comes only from its own online source" };
    const candidates = this.imported.filter((i) => i.kid === list.kid);
    if (!candidates.length) return { ok: false, reason: `no imported issuer with id ${list.kid}: import its public-key file first` };
    for (const imp of candidates) {
      const r = await acceptRevocationList(list, { spki: fromB64(imp.spki_b64), kidHex: imp.kid, highestSeq: imp.list?.seq ?? -1, minSeq: 0, now: this.now() * 1000 });
      if (r.ok) {
        imp.list = r.list;
        imp.list_imported_at = new Date(this.now() * 1000).toISOString();
        this._saveImported();
        await this.refresh();
        this._changed();
        return { ok: true, seq: r.list.seq, revoked: r.list.revoked.length, status: r.status };
      }
      if (/replay/.test(r.reason)) return { ok: false, reason: r.reason };
    }
    return { ok: false, reason: "revocation list signature invalid for every imported key with that id" };
  }

  removeIssuer(spkiSha) {
    const before = this.imported.length;
    this.imported = this.imported.filter((i) => i.spki_sha256 !== spkiSha);
    if (before === this.imported.length) return { ok: false, reason: "no such imported issuer" };
    this._saveImported();
    this._changed();
    return { ok: true };
  }

  // ---- /judge sandbox issuer: the judge becomes an issuer in this tab --------------------------

  async createSandboxIssuer() {
    if (this.sandbox) return { ok: true, issuer: this.sandboxInfo() };
    const keys = await generateIssuerKey({ extractable: false }); // non-extractable: it cannot leave this tab
    const spki = await exportSpki(keys.publicKey);
    const kid = hex(await kidOf(spki));
    if (this.issuers.some((i) => i.kid === kid)) return { ok: false, reason: "sandbox key id collided with a pinned issuer; try again" };
    const spkiSha = hex(await sha256(spki));
    this.sandbox = {
      privateKey: keys.privateKey, kid, spkiSha, seq: 0, revoked: [], list: null, cards: [],
      issuer: { kid, name: "Judge sandbox issuer (this tab only)", class: "local", spki, mirrors: [] },
    };
    await this._signSandboxList();
    this._changed();
    return { ok: true, issuer: this.sandboxInfo() };
  }

  sandboxInfo() {
    const s = this.sandbox;
    return s ? { name: s.issuer.name, kid: s.kid, fingerprint: s.spkiSha.slice(0, 16), seq: s.seq, cards: s.cards.map((c) => ({ ...c })), revoked: s.revoked.map((r) => ({ ...r })) } : null;
  }

  async _signSandboxList() {
    const s = this.sandbox;
    s.seq += 1;
    const issued = new Date(this.now() * 1000);
    s.list = await signRevocationList(s.privateKey, {
      kid: s.kid, seq: s.seq, issued_at: issued.toISOString(), next_update: new Date(issued.getTime() + 86400_000).toISOString(), revoked: s.revoked,
    });
  }

  /** Issue a JUDGE SANDBOX copy of a seller bundle with the tab key (bundle on paper, no host). */
  async sandboxIssue(bundle, caps = 15, label = null) {
    if (!this.sandbox) return { ok: false, reason: "create the sandbox issuer first" };
    const iat = this.now() - 60;
    const issued = await issueCard({ privateKey: this.sandbox.privateKey, spki: this.sandbox.issuer.spki, bundle, caps, iat, exp: iat + 7 * 86400 });
    const card = { label, card_id: issued.cardId, kid: issued.kid, seller: bundle.n, kunci_url: issued.kunciUrl, t1: issued.t1, b1: issued.b1, issuer: this.sandbox.issuer.name, iat, exp: iat + 7 * 86400 };
    this.sandbox.cards.push({ card_id: card.card_id, seller: card.seller, label });
    this._changed();
    return { ok: true, card };
  }

  /** The tab issuer revokes one of its cards: re-signs its list (seq+1), then every card in hand is re-checked. */
  async sandboxRevoke(cardId, reason = "card withdrawn by the issuer") {
    const s = this.sandbox;
    if (!s) return { ok: false, reason: "no sandbox issuer in this tab" };
    if (!s.cards.some((c) => c.card_id === cardId)) return { ok: false, reason: "not a card of this sandbox issuer" };
    if (s.revoked.some((r) => r.card_id === cardId)) return { ok: false, reason: "already revoked" };
    s.revoked = [...s.revoked, { card_id: cardId, at: new Date(this.now() * 1000).toISOString(), reason: String(reason).slice(0, 120) }];
    await this._signSandboxList();
    const changed = await this.refresh();
    this._changed();
    return { ok: true, seq: s.seq, changed };
  }

  /** Verify a card from its printed/text forms. Never stores anything. */
  async verify({ text, bundle = null }) {
    let parsed;
    try { parsed = pointerFromText(text); } catch (e) { return { state: "not_a_card", reason: e.message, checks: [] }; }
    let bundleBytes = null;
    let bytesSource = null;
    let isiError = null;
    if (bundle) {
      // An isi text that is not valid base45/deflate never reached a signature: it is UNREADABLE, not
      // tampered. The kunci is still checked on its own (and the mirror tried), so it can never verify
      // from these bytes; a digest mismatch on readable bytes stays "forged" (A3).
      try { bundleBytes = bundleFromText(bundle); bytesSource = "paper"; } catch (e) { isiError = `isi code unreadable: ${e.message}`; }
    }
    const issuers = this.trustedIssuers();
    const v0 = await verifyCard(parsed.bytes, { issuers, now: this.now() });
    // Online and no bundle on hand: try the issuer's pinned mirror (the host is untrusted; the digest decides).
    let mirrorTried = null;
    if (!bundleBytes && v0.state === "pointer_valid_bundle_unverified") {
      const iss = issuers.find((i) => i.kid === v0.issuer?.kid && i.name === v0.issuer?.name && i.class === v0.issuer?.class);
      const base = mirrorBaseFor(v0.pointer, iss);
      if (base) {
        mirrorTried = `${base}/c/${v0.card_id}/bundle.tpb`;
        try { bundleBytes = await this.fetchBundle(mirrorTried); } catch { bundleBytes = null; }
        if (bundleBytes) bytesSource = "mirror";
      }
    }
    const v = await verifyCard(parsed.bytes, {
      issuers, bundleBytes, now: this.now(),
      revocationFor: (kid, issuer) => this.revocationFor(kid, issuer),
    });
    // A revoked card is refused before its bytes are read; when the bytes on hand still hash to the
    // signed digest, its printed name is shown (struck through) so the buyer knows WHICH stall.
    let printedName = null;
    if (v.state === "revoked" && bundleBytes) {
      try {
        if (bytesEqual(await sha256(bundleBytes), v.pointer.digest)) printedName = (await decodeBundle(bundleBytes)).n;
      } catch { printedName = null; }
    }
    if (isiError && v.state === "pointer_valid_bundle_unverified") v.checks.push({ id: "isi", ok: false, detail: isiError });
    return { ...v, form: parsed.form, printedHost: parsed.host, bytesSource: v.state === "verified" ? bytesSource : null, mirrorTried, kunciText: String(text).trim(), isiText: isiError ? null : bundle, printedName, isiError };
  }

  /** Put a verified (or refused) card into a slot. Refused cards are kept to show WHY. A re-scan of a card in hand replaces it. */
  async loadCard({ text, bundle = null, slot = null }) {
    const v = await this.verify({ text, bundle });
    return this._place(v, slot);
  }

  _place(v, slot = null) {
    const same = v.card_id ? [...this.slots.values()].find((e) => e.verdict.card_id === v.card_id && e.verdict.kid === v.kid) : null;
    const free = slot ?? same?.slot ?? SLOTS.find((s) => !this.slots.has(s)) ?? null;
    if (!free || !SLOTS.includes(free)) return { ok: false, reason: "all 3 card slots are full; remove a card first", verdict: v };
    this.slots.set(free, { slot: free, verdict: v, loadedAt: this.now() });
    this._changed();
    return { ok: true, slot: free, verdict: v };
  }

  /**
   * One decoded frame (or a pasted text): every QR text found in it. Pairs the kunci (small code)
   * with the isi (big code). A kunci alone is verified through the issuer's mirror; if no bytes can
   * be had (mirror unreachable, offline) it is held and the viewfinder asks for the isi code.
   * @returns {{kind:"card"|"need_isi"|"need_kunci"|"not_a_card", slot?, verdict?, ok?, reason?}}
   */
  async scan(texts, { slot = null } = {}) {
    const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t || "").trim()).filter(Boolean);
    const isi = list.find((t) => /^B1:/.test(t)) || null;
    // A held half from an earlier frame pairs only with ITS card (same signed digest) and only for
    // PENDING_TTL_S: a camera frame showing card A's big code must never be glued to card B's small one.
    if (this.pending && this.now() - (this.pending.at ?? 0) > PENDING_TTL_S) this.pending = null;
    if (this.pending) {
      const k = this.pending.kunci ?? list.find((t) => { try { pointerFromText(t); return true; } catch { return false; } });
      const i = this.pending.isi ?? isi;
      if (k && i && !(await pairs(k, i))) this.pending = null;
    }
    const kunciTexts = list.filter((t) => { try { pointerFromText(t); return true; } catch { return false; } });
    // Two cards in one frame: take the small code that belongs to the big one in view.
    let kunci = kunciTexts[0] || null;
    if (isi && kunciTexts.length > 1) for (const k of kunciTexts) if (await pairs(k, isi)) { kunci = k; break; }
    if (kunci && (isi || this.pending?.isi)) {
      const r = await this.loadCard({ text: kunci, bundle: isi || this.pending.isi, slot });
      this.pending = null;
      this._changed();
      return { kind: "card", ...r };
    }
    if (kunci) {
      const v = await this.verify({ text: kunci });
      if (v.state === "pointer_valid_bundle_unverified") {
        this.pending = { kunci, verdict: v, at: this.now() };
        this._changed();
        return { kind: "need_isi", verdict: v };
      }
      this.pending = null;
      return { kind: "card", ...this._place(v, slot) };
    }
    if (isi) {
      if (this.pending?.kunci) {
        const r = await this.loadCard({ text: this.pending.kunci, bundle: isi, slot });
        this.pending = null;
        this._changed();
        return { kind: "card", ...r };
      }
      this.pending = { isi, at: this.now() };
      this._changed();
      return { kind: "need_kunci" };
    }
    return { kind: "not_a_card", reason: list.length ? "this code is not a Tempel card" : "no code found" };
  }

  clearPending() { this.pending = null; this._changed(); }

  /** Re-run the whole gate for every card in hand (online revocation check). Returns slots whose state changed. */
  async refresh() {
    const changed = [];
    const issuers = this.trustedIssuers();
    // One revocation fetch per issuer per pass, however many of its cards are in hand.
    const memo = new Map();
    const revocationFor = (kid, issuer) => {
      const k = `${issuer.class}:${kid}:${issuer.spki_sha256 || ""}`;
      if (!memo.has(k)) memo.set(k, this.revocationFor(kid, issuer));
      return memo.get(k);
    };
    for (const [slot, e] of this.slots) {
      const v = e.verdict;
      if (!v.pointer) continue;
      const again = await verifyCard(concatPointer(v.pointer), {
        issuers, bundleBytes: v.bundleBytes || null, now: this.now(), revocationFor,
      });
      if (again.state !== v.state) changed.push({ slot, from: v.state, to: again.state, reason: again.revocation?.entry?.reason ?? null });
      else if ((again.revocation?.status ?? null) !== (v.revocation?.status ?? null) || Boolean(again.revocation?.cached) !== Boolean(v.revocation?.cached)) changed.push({ slot, from: v.state, to: again.state, revocation: again.revocation?.status ?? null });
      e.verdict = { ...again, form: v.form, printedHost: v.printedHost, bytesSource: again.state === "verified" ? v.bytesSource : null, kunciText: v.kunciText, isiText: v.isiText, printedName: again.state === "revoked" ? (v.bundle?.n ?? v.printedName ?? null) : null };
    }
    if (changed.length) this._changed();
    return changed;
  }

  removeCard(slot) {
    if (!this.slots.delete(slot)) return { ok: false, reason: `slot ${slot} is empty` };
    this._changed();
    return { ok: true };
  }

  /** website_cards_in_hand */
  cardsInHand() {
    return {
      version: this.version,
      now_wib: NOW_WORDS(this.now()), // the model has no clock: pickup dates are built from this
      slots: SLOTS.map((slot) => {
        const e = this.slots.get(slot);
        if (!e) return { slot, state: "empty" };
        const v = e.verdict;
        return {
          slot, state: v.state, card_id: v.card_id ?? null, seller: v.bundle?.n ?? (v.printedName ? `${v.printedName} (as printed; refused)` : null),
          link: v.pointer ? `https://tempel.edycu.dev/K/${base32Encode(concatPointer(v.pointer))}` : null,
          issuer: v.issuer?.name ?? null, caps: v.caps ?? [],
          expires: v.exp ? new Date(v.exp * 1000).toISOString().slice(0, 10) : null,
          revocation_as_of: v.revocation?.asOf ?? null, revocation_status: v.revocation?.status ?? "unknown",
          reason: v.state === "verified" ? null : (v.revocation?.entry?.reason || v.reason || v.checks?.find((c) => !c.ok)?.detail || null),
        };
      }),
    };
  }

  _verified(slot) {
    const e = this.slots.get(slot);
    if (!e) return { error: `slot ${slot} is empty` };
    if (e.verdict.state !== "verified") return { error: `the card in slot ${slot} is not verified (${e.verdict.state})` };
    return { entry: e, v: e.verdict };
  }

  /** website_card_offer — structured fields only, filtered by the card's caps; no seller prose. */
  cardOffer({ slot }) {
    const r = this._verified(slot);
    if (r.error) return { ok: false, reason: r.error };
    const { v } = r;
    const facts = grantedFacts(v.bundle, v.capsBits, v.iat);
    delete facts.whatsapp; // the number is used by send_order only, never handed to a model
    if (v.capsBits & CAPS.hours) facts.hours_window = { open: hhmm(v.bundle.o[0]), close: hhmm(v.bundle.o[1]), closed_weekdays_mask: v.bundle.o[2] };
    return { ok: true, slot, card_id: v.card_id, can_order_on_whatsapp: Boolean(v.capsBits & CAPS.order_wa), ...facts };
  }

  /** website_plan_basket — pure code: integer totals, budget, opening-window check. */
  planBasket({ items = [], budget_idr = null, people = null, pickup = null }, { publish = true } = {}) {
    const refusals = [];
    const stalls = new Map();
    const p = pickup ? parsePickup(pickup) : null;
    if (pickup && !p) return { ok: false, reason: "pickup must be YYYY-MM-DDTHH:MM (WIB)" };
    for (const line of items) {
      const r = this._verified(line.slot);
      if (r.error) { refusals.push({ slot: line.slot, item_id: line.item_id, reason: r.error }); continue; }
      const { v } = r;
      if (!(v.capsBits & CAPS.offer)) { refusals.push({ slot: line.slot, reason: "this card does not share its menu" }); continue; }
      const item = v.bundle.m.find(([id]) => id === line.item_id);
      if (!item) { refusals.push({ slot: line.slot, item_id: line.item_id, reason: "no such item on this card" }); continue; }
      if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > 50) { refusals.push({ slot: line.slot, item_id: line.item_id, reason: "quantity must be 1-50" }); continue; }
      if (!stalls.has(line.slot)) {
        const block = { slot: line.slot, seller: v.bundle.n, prices_as_printed: wibDate(v.iat), lines: [], subtotal_idr: 0 };
        if (p) {
          const open = openAt(v.bundle.o, p, { share: Boolean(v.capsBits & CAPS.hours) });
          if (!open.ok) { block.closed = open.reason; refusals.push({ slot: line.slot, reason: `${v.bundle.n}: ${open.reason}` }); }
        }
        stalls.set(line.slot, block);
      }
      const block = stalls.get(line.slot);
      const lineTotal = item[2] * line.qty;
      block.lines.push({ item_id: item[0], name: item[1], qty: line.qty, price_idr: item[2], total_idr: lineTotal });
      block.subtotal_idr += lineTotal;
    }
    const stallList = [...stalls.values()];
    const grand = stallList.filter((s) => !s.closed).reduce((n, s) => n + s.subtotal_idr, 0);
    const basket = {
      ok: refusals.length === 0,
      stalls: stallList,
      grand_total_idr: grand,
      grand_total_text: rupiah(grand),
      budget_idr,
      within_budget: budget_idr == null ? null : grand <= budget_idr,
      people,
      pickup: p ? `${WD_ID[p.weekday]} ${p.date} ${hhmm(p.minutes)} WIB` : null,
      refusals,
      note: "Prices are as printed on each card on its issue date, not live prices.",
    };
    if (publish) { this.last.basket = basket; this._emit("basket", basket); }
    return basket;
  }

  /** Read-only check used by the confirm dialog AND by sendOrder. Sync: uses the slot's verdict. */
  prepareOrder({ slot, items = [], pickup = null, note = "" }) {
    const r = this._verified(slot);
    if (r.error) return { ok: false, reason: r.error };
    const { v } = r;
    if (!(v.capsBits & CAPS.order_wa)) return { ok: false, reason: "this card does not take WhatsApp orders" };
    if (v.revocation?.status !== "fresh") return { ok: false, reason: `revocation status ${v.revocation?.status || "unknown"} — ordering is refused until the issuer's list is fresh` };
    if (v.revocation?.cached) return { ok: false, reason: "offline: the revocation list is an offline copy — ordering needs a connection" };
    if (!items.length) return { ok: false, reason: "no items" };
    if (typeof note !== "string" || note.length > NOTE_MAX) return { ok: false, reason: `note must be at most ${NOTE_MAX} characters` };
    // Digit runs are tested with separators removed, so "0811.0000.000" or "(0811) 0000-000" is caught too.
    if (/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(note)) return { ok: false, reason: "the note must be one plain line" };
    if (/https?:|www\.|[a-z0-9-]+\.[a-z]{2,}\/|wa\.me|\b[a-z0-9-]+\.(?:com|net|org|id|io|co|me|ly|gl|app|link|xyz|info|biz|site|online|shop|store|to|tv|cc|my|sg|gg)\b/i.test(note) || /\d{7,}/.test(note.replace(/[\s.()\-\/+_]/g, ""))) return { ok: false, reason: "the note may not contain links or phone numbers" };
    // A pickup is required: the card's own structured hours are the only check on when to come.
    if (!pickup) return { ok: false, reason: "pickup time is required (YYYY-MM-DDTHH:MM, WIB) — it is checked against the hours on the card" };
    const p = parsePickup(pickup);
    if (!p) return { ok: false, reason: "pickup must be YYYY-MM-DDTHH:MM (WIB)" };
    if (p.unix < this.now() - 300) return { ok: false, reason: `pickup time is in the past (now is ${NOW_WORDS(this.now())})` };
    // G: without the preorder cap a card takes same-day orders only (pickup within 24 h).
    if (!(v.capsBits & CAPS.preorder) && p.unix > this.now() + 24 * 3600) return { ok: false, reason: `this card does not take pre-orders: pickup must be within 24 hours (now is ${NOW_WORDS(this.now())})` };
    const open = openAt(v.bundle.o, p, { share: Boolean(v.capsBits & CAPS.hours) });
    if (!open.ok) return { ok: false, reason: `${v.bundle.n}: ${open.reason}` };
    const plan = this.planBasket({ items: items.map((i) => ({ ...i, slot })), pickup }, { publish: false });
    if (!plan.ok) return { ok: false, reason: plan.refusals.map((x) => x.reason).join("; ") };
    const block = plan.stalls[0];
    const printed = wibDate(v.iat);
    const lines = block.lines.map((l) => `- ${l.qty}× ${l.name} @${rupiah(l.price_idr)} = ${rupiah(l.total_idr)}`);
    const text = [
      `Halo ${v.bundle.n}, saya mau pesan (lewat Tempel, kartu ${v.card_id}):`,
      ...lines,
      `Total: ${rupiah(block.subtotal_idr)}`,
      p ? `Ambil: ${WD_ID[p.weekday]} ${p.date} jam ${hhmm(p.minutes)} WIB` : null,
      `Harga sesuai kartu tercetak ${printed} / prices as printed ${printed}.`,
      note ? `Catatan: ${note}` : null,
    ].filter(Boolean).join("\n");
    return {
      ok: true, slot, seller: v.bundle.n, card_id: v.card_id, issuer: v.issuer?.name,
      to: `+${v.bundle.w}`, wa_link: `https://wa.me/${v.bundle.w}?text=${encodeURIComponent(text).replace(/\(/g, "%28").replace(/\)/g, "%29")}`, // a raw ")" in "(DEMO)" ends a Markdown link early
      message: text, total_idr: block.subtotal_idr, pickup_words: plan.pickup, prices_as_printed: printed,
    };
  }

  /** The confirm dialog records exactly what it showed for these args (see sendOrder `shown`). */
  noteShown(args, order) { (this.shownMap ||= new Map()).set(JSON.stringify(args), { card_id: order.card_id, to: order.to, message: order.message }); }
  takeShown(args) { const k = JSON.stringify(args); const s = this.shownMap?.get(k) ?? null; this.shownMap?.delete(k); return s; }

  /**
   * website_send_order (irreversible). Re-verifies the card online first, then hands off to WhatsApp.
   * `shown` (from takeShown) binds the send to what the buyer approved: if the slot now holds another
   * card, or the message/number differ, nothing is sent. Omit it only for callers with no dialog.
   */
  async sendOrder(args, { shown = undefined } = {}) {
    const e = this.slots.get(args.slot);
    if (!e) return { ok: false, reason: `slot ${args.slot} is empty` };
    // Fresh re-verify (revocation can land mid-session): re-run the whole gate on the same bytes.
    const v = e.verdict;
    if (v.state === "verified") {
      const again = await verifyCard(v.pointer.body.length ? concatPointer(v.pointer) : null, {
        issuers: this.trustedIssuers(), bundleBytes: v.bundleBytes, now: this.now(),
        revocationFor: (kid, issuer) => this.revocationFor(kid, issuer),
      });
      e.verdict = { ...again, form: v.form, printedHost: v.printedHost, bytesSource: again.state === "verified" ? v.bytesSource : null, kunciText: v.kunciText, isiText: v.isiText };
      if (again.state !== "verified") this._changed();
    }
    const order = this.prepareOrder(args);
    if (!order.ok) return order;
    if (shown !== undefined && (!shown || shown.card_id !== order.card_id || shown.to !== order.to || shown.message !== order.message)) {
      return { ok: false, reason: "the order changed after it was shown to the buyer (another card in that slot, or a different message) — nothing was sent; ask again" };
    }
    let opened = false;
    if (this.openWindow) {
      try { opened = Boolean(this.openWindow(order.wa_link)); } catch { opened = false; }
    }
    const receipt = {
      ok: true, sent_to: order.to, seller: order.seller, card_id: order.card_id, message: order.message, wa_link: order.wa_link,
      status: opened ? "WhatsApp opened with the message — the buyer sends it to the seller" : "tap the link to open WhatsApp and send the message",
      never_confirmed: "A WhatsApp message is not a confirmation: the seller replies there.",
    };
    this.last.receipt = { ...receipt, opened, at: this.now(), prices_as_printed: order.prices_as_printed, total_idr: order.total_idr };
    this._emit("receipt", this.last.receipt);
    return receipt;
  }
}

function safeJson(text) { try { return JSON.parse(text); } catch { return null; } }

/** Do this kunci and this isi belong to the same card (isi bytes hash to the kunci's signed digest)? */
async function pairs(kunciText, isiText) {
  try {
    const p = parsePointer(pointerFromText(kunciText).bytes);
    return bytesEqual(await sha256(bundleFromText(isiText)), p.digest);
  } catch { return false; }
}

export function concatPointer(p) {
  const out = new Uint8Array(p.body.length + p.sig.length);
  out.set(p.body, 0);
  out.set(p.sig, p.body.length);
  return out;
}
