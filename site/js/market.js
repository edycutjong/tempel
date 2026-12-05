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
  acceptRevocationList, mirrorBaseFor, fromB64, base32Encode,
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

/** Is the stall open at this pickup? Uses ONLY the structured window o = [open, close, closed_wd]. */
export function openAt(o, pickup) {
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
  if (!inside) return { ok: false, reason: `closed at ${hhmm(pickup.minutes)} — ${hoursInWords(o)}` };
  if (closed & (1 << businessDay)) return { ok: false, reason: `closed on ${WD_ID[businessDay]} — ${hoursInWords(o)}` };
  return { ok: true };
}

export class Market {
  /**
   * @param {object} deps
   * @param {Array} deps.issuers verifyCard issuer entries (pinned first)
   * @param {(issuer)=>Promise<object|null>} [deps.fetchRevocationList] returns the raw signed list or null
   * @param {(url)=>Promise<Uint8Array|null>} [deps.fetchBundle] mirror fetch of bundle.tpb
   * @param {()=>number} [deps.now] unix seconds
   * @param {(url)=>any} [deps.openWindow] window.open stand-in
   */
  constructor({ issuers = [], fetchRevocationList = async () => null, fetchBundle = async () => null, now = () => Math.floor(Date.now() / 1000), openWindow = null, seqStore = null } = {}) {
    this.issuers = issuers;
    this.fetchRevocationList = fetchRevocationList;
    this.fetchBundle = fetchBundle;
    this.now = now;
    this.openWindow = openWindow;
    this.slots = new Map();
    // Anti-rollback state (A6/A15) survives reloads: highest seq seen per issuer kid.
    this.seqStore = seqStore;
    this.highestSeq = new Map(Object.entries(seqStore?.load?.() || {}));
    this.listeners = new Set();
    this.version = 0;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _changed() { this.version++; for (const fn of this.listeners) { try { fn(this); } catch (e) { console.error(e); } } }

  /** Revocation for one issuer: fetch, verify signature + anti-rollback; never trust transport. */
  async revocationFor(kidHex, issuer) {
    if (issuer.class !== "pinned") return { status: "unknown", source: "none" };
    let raw = null;
    try { raw = await this.fetchRevocationList(issuer); } catch { raw = null; }
    if (!raw) return { status: "unknown", source: "unreachable" };
    const r = await acceptRevocationList(raw, {
      spki: issuer.spki, kidHex, highestSeq: this.highestSeq.get(kidHex) ?? -1, minSeq: issuer.min_seq ?? 0, now: this.now() * 1000,
    });
    if (!r.ok) return { status: "unknown", source: "rejected", detail: r.reason };
    this.highestSeq.set(kidHex, r.list.seq);
    try { this.seqStore?.save?.(Object.fromEntries(this.highestSeq)); } catch {}
    return { status: r.status, list: r.list, source: "issuer list", asOf: r.list.issued_at, seq: r.list.seq };
  }

  /** Verify a card from its printed/text forms. Never stores anything. */
  async verify({ text, bundle = null }) {
    let parsed;
    try { parsed = pointerFromText(text); } catch (e) { return { state: "not_a_card", reason: e.message, checks: [] }; }
    let bundleBytes = null;
    if (bundle) {
      try { bundleBytes = bundleFromText(bundle); } catch (e) { return { state: "forged", reason: `bundle text: ${e.message}`, checks: [] }; }
    }
    const v0 = await verifyCard(parsed.bytes, { issuers: this.issuers, now: this.now() });
    // Online and no bundle on hand: try the issuer's pinned mirror (the host is untrusted; the digest decides).
    if (!bundleBytes && v0.state === "pointer_valid_bundle_unverified") {
      const iss = this.issuers.find((i) => i.name === v0.issuer?.name && i.class === v0.issuer?.class);
      const base = mirrorBaseFor(v0.pointer, iss);
      if (base) {
        try { bundleBytes = await this.fetchBundle(`${base}/c/${v0.card_id}/bundle.tpb`); } catch { bundleBytes = null; }
      }
    }
    const v = await verifyCard(parsed.bytes, {
      issuers: this.issuers, bundleBytes, now: this.now(),
      revocationFor: (kid, issuer) => this.revocationFor(kid, issuer),
    });
    return { ...v, form: parsed.form, printedHost: parsed.host };
  }

  /** Put a verified (or refused) card into a slot. Refused cards are kept to show WHY. */
  async loadCard({ text, bundle = null, slot = null }) {
    const v = await this.verify({ text, bundle });
    const free = slot ?? SLOTS.find((s) => !this.slots.has(s)) ?? null;
    if (!free || !SLOTS.includes(free)) return { ok: false, reason: "all 3 card slots are full; remove a card first", verdict: v };
    this.slots.set(free, { slot: free, verdict: v, loadedAt: this.now() });
    this._changed();
    return { ok: true, slot: free, verdict: v };
  }

  /** Re-run the whole gate for every card in hand (online revocation check). Returns slots whose state changed. */
  async refresh() {
    const changed = [];
    for (const [slot, e] of this.slots) {
      const v = e.verdict;
      if (!v.pointer) continue;
      const again = await verifyCard(concatPointer(v.pointer), {
        issuers: this.issuers, bundleBytes: v.bundleBytes || null, now: this.now(),
        revocationFor: (kid, issuer) => this.revocationFor(kid, issuer),
      });
      if (again.state !== v.state) changed.push({ slot, from: v.state, to: again.state });
      e.verdict = { ...again, form: v.form, printedHost: v.printedHost };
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
      slots: SLOTS.map((slot) => {
        const e = this.slots.get(slot);
        if (!e) return { slot, state: "empty" };
        const v = e.verdict;
        return {
          slot, state: v.state, card_id: v.card_id ?? null, seller: v.bundle?.n ?? null,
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
  planBasket({ items = [], budget_idr = null, people = null, pickup = null }) {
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
          const open = openAt(v.bundle.o, p);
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
    return {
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
  }

  /** Read-only check used by the confirm dialog AND by sendOrder. Sync: uses the slot's verdict. */
  prepareOrder({ slot, items = [], pickup = null, note = "" }) {
    const r = this._verified(slot);
    if (r.error) return { ok: false, reason: r.error };
    const { v } = r;
    if (!(v.capsBits & CAPS.order_wa)) return { ok: false, reason: "this card does not take WhatsApp orders" };
    if (v.revocation?.status !== "fresh") return { ok: false, reason: `revocation status ${v.revocation?.status || "unknown"} — ordering is refused until the issuer's list is fresh` };
    if (!items.length) return { ok: false, reason: "no items" };
    if (typeof note !== "string" || note.length > NOTE_MAX) return { ok: false, reason: `note must be at most ${NOTE_MAX} characters` };
    if (/https?:|www\.|[a-z0-9-]+\.[a-z]{2,}\/|wa\.me|\d[\d\s-]{6,}\d/i.test(note)) return { ok: false, reason: "the note may not contain links or phone numbers" };
    const p = pickup ? parsePickup(pickup) : null;
    if (pickup && !p) return { ok: false, reason: "pickup must be YYYY-MM-DDTHH:MM (WIB)" };
    if (p) {
      if (p.unix < this.now() - 300) return { ok: false, reason: "pickup time is in the past" };
      const open = openAt(v.bundle.o, p);
      if (!open.ok) return { ok: false, reason: `${v.bundle.n}: ${open.reason}` };
    }
    const plan = this.planBasket({ items: items.map((i) => ({ ...i, slot })), pickup });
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
      to: `+${v.bundle.w}`, wa_link: `https://wa.me/${v.bundle.w}?text=${encodeURIComponent(text)}`,
      message: text, total_idr: block.subtotal_idr, pickup_words: plan.pickup, prices_as_printed: printed,
    };
  }

  /** website_send_order (irreversible). Re-verifies the card online first, then hands off to WhatsApp. */
  async sendOrder(args) {
    const e = this.slots.get(args.slot);
    if (!e) return { ok: false, reason: `slot ${args.slot} is empty` };
    // Fresh re-verify (revocation can land mid-session): re-run the whole gate on the same bytes.
    const v = e.verdict;
    if (v.state === "verified") {
      const again = await verifyCard(v.pointer.body.length ? concatPointer(v.pointer) : null, {
        issuers: this.issuers, bundleBytes: v.bundleBytes, now: this.now(),
        revocationFor: (kid, issuer) => this.revocationFor(kid, issuer),
      });
      e.verdict = again;
      if (again.state !== "verified") this._changed();
    }
    const order = this.prepareOrder(args);
    if (!order.ok) return order;
    let opened = false;
    if (this.openWindow) {
      try { opened = Boolean(this.openWindow(order.wa_link)); } catch { opened = false; }
    }
    return {
      ok: true, sent_to: order.to, seller: order.seller, card_id: order.card_id, message: order.message, wa_link: order.wa_link,
      status: opened ? "WhatsApp opened with the message — the buyer sends it to the seller" : "tap the link to open WhatsApp and send the message",
      never_confirmed: "A WhatsApp message is not a confirmation: the seller replies there.",
    };
  }
}

function concatPointer(p) {
  const out = new Uint8Array(p.body.length + p.sig.length);
  out.set(p.body, 0);
  out.set(p.sig, p.body.length);
  return out;
}
