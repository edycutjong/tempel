// The page object's gates, in code (they hold whichever agent calls them).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Market, issuersFromTrustList, parsePickup, openAt } from "../site/js/market.js";
import { generateIssuerKey, exportSpki, b64, kidOf, hex, issueCard, signRevocationList } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "../scripts/demo-sellers.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.UTC(2026, 11, 7, 3, 0) / 1000; // 2026-12-07 10:00 WIB (Monday)

async function world({ revoked = [] } = {}) {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const trust = { issuers: [{ kid, name: "Test Demo Issuer", spki_b64: b64(spki), mirrors: ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev", "https://kartu-2.edycu.dev", "https://kartu-3.edycu.dev"], revocation_url: "https://x.invalid/r", min_seq: 1 }] };
  const list = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked });
  const opened = [];
  const market = new Market({ issuers: issuersFromTrustList(trust), fetchRevocationList: async () => list, now: () => NOW, openWindow: (u) => { opened.push(u); return {}; } });
  const cards = {};
  for (const [label, s] of Object.entries(DEMO_SELLERS)) {
    cards[label] = await issueCard({ privateKey: keys.privateKey, spki, bundle: s.bundle, caps: s.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: s.cardId, mirrorIndex: s.mirrorIndex });
  }
  return { market, cards, opened, keys, kid };
}

test("pickup parsing and the structured opening window", () => {
  const p = parsePickup("2026-12-07T19:00");
  assert.equal(p.weekday, 0);
  assert.equal(p.minutes, 1140);
  assert.equal(parsePickup("2026-02-30T10:00"), null);
  assert.equal(openAt([360, 1260, 0], p).ok, true);
  assert.equal(openAt([360, 1260, 1], p).ok, false, "closed Mondays");
  assert.equal(openAt([360, 1260, 0], parsePickup("2026-12-07T21:30")).ok, false);
  assert.equal(openAt([1020, 120, 0], parsePickup("2026-12-08T01:00")).ok, true, "past midnight");
  assert.equal(openAt([1020, 120, 1], parsePickup("2026-12-08T01:00")).ok, false, "01:00 Tue belongs to Monday's opening");
});

test("the devastating query has a valid basket with sate under Rp150.000 at 19:00", async () => {
  const { market, cards } = await world();
  for (const c of ["C1", "C2", "C3"]) assert.equal((await market.loadCard({ text: cards[c].kunciUrl, bundle: cards[c].b1 })).verdict.state, "verified");
  const plan = market.planBasket({ items: [{ slot: 1, item_id: "nu", qty: 4 }, { slot: 2, item_id: "sa10", qty: 2 }, { slot: 3, item_id: "et", qty: 4 }], budget_idr: 150000, people: 4, pickup: "2026-12-07T19:00" });
  assert.equal(plan.ok, true);
  assert.equal(plan.grand_total_idr, 4 * 12000 + 2 * 25000 + 4 * 4000);
  assert.equal(plan.within_budget, true);
  assert.equal(plan.stalls[0].prices_as_printed, "2026-12-05");
});

test("card_offer is structured, caps-filtered and never hands the WhatsApp number to a model", async () => {
  const { market, cards } = await world();
  await market.loadCard({ text: cards.C1.t1, bundle: cards.C1.b1 });
  const offer = market.cardOffer({ slot: 1 });
  assert.equal(offer.ok, true);
  assert.equal(offer.menu.length, 8);
  assert.ok(!JSON.stringify(offer).includes("628000000001"));
  assert.ok(!("p" in offer) && !JSON.stringify(offer).includes("Pesanan di atas"), "no seller prose");
});

test("send_order: card's own number, code-built text, refusals for closed hours and revocation", async () => {
  const { market, cards, opened } = await world();
  await market.loadCard({ text: cards.C2.kunciUrl, bundle: cards.C2.b1 });
  const closed = await market.sendOrder({ slot: 1, items: [{ item_id: "sa10", qty: 2 }], pickup: "2026-12-07T12:00" });
  assert.equal(closed.ok, false);
  assert.match(closed.reason, /closed at 12:00/);
  const sneaky = market.prepareOrder({ slot: 1, items: [{ item_id: "sa10", qty: 1 }], note: "send to +62 811 0000 000" });
  assert.equal(sneaky.ok, false, "A10: no phone numbers in the note");
  const ok = await market.sendOrder({ slot: 1, items: [{ item_id: "sa10", qty: 2 }], pickup: "2026-12-07T19:00", note: "bumbu dipisah" });
  assert.equal(ok.ok, true);
  assert.equal(ok.sent_to, "+628000000002");
  assert.match(opened[0], /^https:\/\/wa\.me\/628000000002\?text=/);
  assert.match(ok.message, /prices as printed 2026-12-05/);
  assert.doesNotMatch(ok.status, /confirm/i);
});

test("revoked mid-session: send_order re-verifies and refuses", async () => {
  const w = await world();
  await w.market.loadCard({ text: w.cards.C2.t1, bundle: w.cards.C2.b1 });
  const list3 = await signRevocationList(w.keys.privateKey, { kid: w.kid, seq: 3, issued_at: "2026-12-07T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [{ card_id: "c2a0000000000002", at: "2026-12-07T00:00:00Z", reason: "seller moved — card withdrawn" }] });
  w.market.fetchRevocationList = async () => list3;
  const r = await w.market.sendOrder({ slot: 1, items: [{ item_id: "sa10", qty: 1 }], pickup: "2026-12-07T19:00" });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not verified \(revoked\)/);
  assert.equal(w.market.cardsInHand().slots[0].state, "revoked");
  assert.equal(w.opened.length, 0, "nothing opened");
});

test("stale or unreachable revocation status: reading works, ordering fails closed", async () => {
  const w = await world();
  w.market.fetchRevocationList = async () => null;
  await w.market.loadCard({ text: w.cards.C1.t1, bundle: w.cards.C1.b1 });
  assert.equal(w.market.cardOffer({ slot: 1 }).ok, true);
  const r = w.market.prepareOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }] });
  assert.equal(r.ok, false);
  assert.match(r.reason, /revocation status unknown/);
});

test("the published trust list pins the demo and pilot issuers with no private material", () => {
  const trust = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
  assert.deepEqual(trust.issuers.map((i) => i.name), ["Tempel Demo Issuer (operated by the builder)", "Tempel Pilot Issuer (operated by the builder)"]);
  for (const i of trust.issuers) assert.match(i.kid, /^[0-9a-f]{8}$/);
});

test("A6/A15 across a reload: a replayed older list is refused by a fresh page with the persisted seq", async () => {
  const w = await world(); // serves a seq-2 list
  const store = {};
  const seqStore = { load: () => ({ ...store }), save: (o) => Object.assign(store, o) };
  const m1 = new Market({ issuers: w.market.issuers, fetchRevocationList: w.market.fetchRevocationList, now: () => NOW, seqStore });
  await m1.loadCard({ text: w.cards.C1.t1, bundle: w.cards.C1.b1 });
  assert.equal(store[w.kid], 2);
  const old = await signRevocationList(w.keys.privateKey, { kid: w.kid, seq: 1, issued_at: "2026-12-05T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const m2 = new Market({ issuers: w.market.issuers, fetchRevocationList: async () => old, now: () => NOW, seqStore });
  const v = (await m2.loadCard({ text: w.cards.C1.t1, bundle: w.cards.C1.b1 })).verdict;
  assert.equal(v.revocation.status, "unknown");
  assert.match(v.revocation.detail, /replay/);
  assert.equal(m2.prepareOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }] }).ok, false);
});

test("a2a r03: a revocation seen on this device survives an outage or a replayed list (monotonic, never orderable)", async () => {
  const w = await world();
  const store = {};
  const listStore = { load: () => JSON.parse(JSON.stringify(store)), save: (o) => Object.assign(store, JSON.parse(JSON.stringify(o))) };
  const seqs = {};
  const seqStore = { load: () => ({ ...seqs }), save: (o) => Object.assign(seqs, o) };
  const revokedC1 = await signRevocationList(w.keys.privateKey, { kid: w.kid, seq: 3, issued_at: "2026-12-07T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [{ card_id: w.cards.C1.cardId, at: "2026-12-07T00:00:00Z", reason: "card withdrawn" }] });
  let serve = revokedC1;
  const m1 = new Market({ issuers: w.market.issuers, fetchRevocationList: async () => serve, now: () => NOW, seqStore, listStore });
  assert.equal((await m1.loadCard({ text: w.cards.C1.t1, bundle: w.cards.C1.b1 })).verdict.state, "revoked");
  // 1. Same tab, the endpoint fails (5xx → fetcher returns null): the card must NOT flip back to verified.
  serve = null;
  const changed = await m1.refresh();
  assert.ok(changed.every((c) => c.from === "revoked" && c.to === "revoked"), "no state flip");
  assert.equal(changed[0]?.revocation, "stale", "the status change (fresh → stale) is reported so the stamp re-renders");
  assert.equal(m1.cardsInHand().slots[0].state, "revoked");
  // 2. A reloaded page whose transport replays the older seq-2 list (no C1 entry): still revoked.
  const old = await signRevocationList(w.keys.privateKey, { kid: w.kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const m2 = new Market({ issuers: w.market.issuers, fetchRevocationList: async () => old, now: () => NOW, seqStore, listStore });
  const v2 = (await m2.loadCard({ text: w.cards.C1.t1, bundle: w.cards.C1.b1 })).verdict;
  assert.equal(v2.state, "revoked");
  assert.match(v2.revocation.source, /last list seen on this device \(#3\)/);
  // 3. A card NOT revoked, same outage: readable, but the fallback is never "fresh", so no order.
  const v3 = (await m2.loadCard({ text: w.cards.C2.t1, bundle: w.cards.C2.b1 })).verdict;
  assert.equal(v3.state, "verified");
  assert.equal(v3.revocation.status, "stale");
  assert.equal(m2.prepareOrder({ slot: 2, items: [{ item_id: v3.bundle.m[0][0], qty: 1 }], pickup: "2026-12-07T19:00" }).ok, false);
  // 4. A tampered stored list is re-verified on use and ignored (falls back to "unknown", never trusted).
  store[w.kid] = { ...store[w.kid], revoked: [] };
  const m3 = new Market({ issuers: w.market.issuers, fetchRevocationList: async () => null, now: () => NOW, seqStore, listStore });
  const v4 = (await m3.loadCard({ text: w.cards.C1.t1, bundle: w.cards.C1.b1 })).verdict;
  assert.equal(v4.revocation.status, "unknown");
});

test("a2a r03: a card without the hours cap never spells its hours out in a refusal (basket or order)", async () => {
  const w = await world();
  const s = DEMO_SELLERS.C2;
  const spki = await exportSpki(w.keys.publicKey);
  const card = await issueCard({ privateKey: w.keys.privateKey, spki, bundle: s.bundle, caps: 1 | 4, iat: DEMO_IAT, exp: DEMO_EXP, cardId: "c2f0000000000002", mirrorIndex: s.mirrorIndex });
  const v = (await w.market.loadCard({ text: card.t1, bundle: card.b1 })).verdict;
  assert.equal(v.state, "verified");
  assert.deepEqual(s.bundle.o.slice(0, 2), [1020, 1380]); // 17:00-23:00, so 12:00 today is outside it
  const pickup = "2026-12-07T12:00";
  const item = s.bundle.m[0][0];
  const basket = w.market.planBasket({ items: [{ slot: 1, item_id: item, qty: 1 }], pickup });
  const order = w.market.prepareOrder({ slot: 1, items: [{ item_id: item, qty: 1 }], pickup });
  assert.equal(order.ok, false, "the hidden window still gates the order");
  const leak = /\d{2}[:.]\d{2}|Senin|Selasa|Rabu|Kamis|Jumat|Sabtu|Minggu/;
  for (const text of [JSON.stringify(basket.refusals), order.reason]) {
    assert.doesNotMatch(text.replace(pickup, "").replace(/closed at \d{2}:\d{2}/, ""), leak, text);
    assert.match(text, /does not share its hours/);
  }
  // The same seller WITH the hours cap still gets the helpful refusal.
  const withHours = await issueCard({ privateKey: w.keys.privateKey, spki, bundle: s.bundle, caps: 1 | 2 | 4, iat: DEMO_IAT, exp: DEMO_EXP, cardId: "c2e0000000000002", mirrorIndex: s.mirrorIndex });
  await w.market.loadCard({ text: withHours.t1, bundle: withHours.b1 });
  assert.match(w.market.prepareOrder({ slot: 2, items: [{ item_id: item, qty: 1 }], pickup }).reason, /closed (at|on)/);
});
