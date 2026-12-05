// The trust decision where it actually runs — the page's Market and the cross-site bridge — for the
// adversarial cases the library tests cover only at library level: A7 (bad list signature), A12
// (stale list), A14 (kunci only through the bridge), plus the order gate (pickup required,
// phone numbers with any separators refused) and the SW offline-copy header.
import test from "node:test";
import assert from "node:assert/strict";
import { Market, httpRevocationFetcher, localSeqStore } from "../site/js/market.js";
import { BridgeActions } from "../site/bridge/bridge-actions.js";
import { generateIssuerKey, exportSpki, kidOf, hex, issueCard, signRevocationList } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "../scripts/demo-sellers.mjs";

const NOW = Date.UTC(2026, 11, 7, 3, 0) / 1000; // 2026-12-07 10:00 WIB (Monday)
const PICKUP = "2026-12-07T19:00";

async function world({ nextUpdate = "2027-01-31T00:00:00Z", signer = null } = {}) {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const listKey = signer || keys.privateKey;
  const list = await signRevocationList(listKey, { kid, seq: 3, issued_at: "2026-12-06T00:00:00Z", next_update: nextUpdate, revoked: [] });
  const issuers = [{ kid, name: "Paths Issuer", class: "pinned", spki, mirrors: [], revocation_url: "https://issuer.example/list", min_seq: 1 }];
  const card = await issueCard({ privateKey: keys.privateKey, spki, bundle: DEMO_SELLERS.C1.bundle, caps: 31, iat: DEMO_IAT, exp: DEMO_EXP });
  return { keys, spki, kid, list, issuers, card };
}

test("A7 in Market: a list signed by another key is rejected — card readable, revocation unknown, ordering refused", async () => {
  const other = await generateIssuerKey();
  const w = await world({ signer: other.privateKey });
  const m = new Market({ issuers: w.issuers, fetchRevocationList: async () => w.list, now: () => NOW });
  const v = (await m.loadCard({ text: w.card.kunciUrl, bundle: w.card.b1 })).verdict;
  assert.equal(v.state, "verified", "reading never needs the list");
  assert.equal(v.revocation.status, "unknown");
  assert.equal(v.revocation.source, "rejected");
  const r = m.prepareOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }], pickup: PICKUP });
  assert.equal(r.ok, false);
  assert.match(r.reason, /revocation status unknown/);
});

test("A12 in Market: a stale list (now > next_update) reads but never orders", async () => {
  const w = await world({ nextUpdate: "2026-12-06T12:00:00Z" });
  const m = new Market({ issuers: w.issuers, fetchRevocationList: async () => w.list, now: () => NOW });
  const v = (await m.loadCard({ text: w.card.kunciUrl, bundle: w.card.b1 })).verdict;
  assert.equal(v.state, "verified");
  assert.equal(v.revocation.status, "stale");
  const r = m.prepareOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }], pickup: PICKUP });
  assert.equal(r.ok, false);
  assert.match(r.reason, /revocation status stale/);
});

test("order gate: pickup is required, and phone numbers with any separators are refused in the note", async () => {
  const w = await world();
  const m = new Market({ issuers: w.issuers, fetchRevocationList: async () => w.list, now: () => NOW });
  await m.loadCard({ text: w.card.kunciUrl, bundle: w.card.b1 });
  const items = [{ item_id: "nu", qty: 1 }];
  const none = m.prepareOrder({ slot: 1, items });
  assert.equal(none.ok, false);
  assert.match(none.reason, /pickup time is required/);
  for (const note of ["0811.0000.000", "(0811) 0000-000", "+62 811 0000 000", "0811/0000/000", "08 11 00 00 000", "wa.me/62811"]) {
    assert.equal(m.prepareOrder({ slot: 1, items, pickup: PICKUP, note }).ok, false, note);
  }
  for (const note of ["bumbu dipisah", "2 bungkus, sambal 1", "jam 7 ya"]) {
    assert.equal(m.prepareOrder({ slot: 1, items, pickup: PICKUP, note }).ok, true, note);
  }
});

test("httpRevocationFetcher marks the Service Worker's offline copy; the Market then refuses to order", async () => {
  const w = await world();
  const fake = (header) => async () => ({ ok: true, json: async () => w.list, headers: { get: (k) => (k === "x-tempel-cache" ? header : null) } });
  const online = new Market({ issuers: w.issuers, fetchRevocationList: httpRevocationFetcher(fake(null)), now: () => NOW });
  const v1 = (await online.loadCard({ text: w.card.kunciUrl, bundle: w.card.b1 })).verdict;
  assert.equal(v1.revocation.source, "online");
  assert.equal(online.prepareOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }], pickup: PICKUP }).ok, true);
  const offline = new Market({ issuers: w.issuers, fetchRevocationList: httpRevocationFetcher(fake("offline-copy")), now: () => NOW });
  const v2 = (await offline.loadCard({ text: w.card.kunciUrl, bundle: w.card.b1 })).verdict;
  assert.equal(v2.revocation.cached, true);
  assert.equal(v2.revocation.source, "issuer list (offline copy)");
  assert.match(offline.prepareOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }], pickup: PICKUP }).reason, /offline copy/);
});

test("localSeqStore survives a blocked storage (min_seq floor still applies) and round-trips", () => {
  const blocked = localSeqStore({ getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } });
  assert.deepEqual(blocked.load(), {});
  assert.doesNotThrow(() => blocked.save({ a: 1 }));
  const mem = new Map();
  const s = localSeqStore({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) });
  s.save({ "5a42fa3a": 5 });
  assert.deepEqual(s.load(), { "5a42fa3a": 5 });
});

test("A14 through the bridge: verify_card with the kunci only is pointer_valid_bundle_unverified; with the bundle, verified; a replayed list is refused", async () => {
  const w = await world();
  const store = new Map();
  const seq = localSeqStore({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  let served = w.list;
  const original = BridgeActions.makeMarket;
  BridgeActions.makeMarket = async () => new Market({ issuers: w.issuers, fetchRevocationList: async () => served, seqStore: seq, fetchBundle: async () => null, now: () => NOW });
  try {
    const kunciOnly = await BridgeActions.verifyCard({ text: w.card.t1 });
    assert.equal(kunciOnly.state, "pointer_valid_bundle_unverified");
    assert.equal(kunciOnly.seller, null);
    assert.deepEqual(kunciOnly.checks.find((c) => c.id === "digest"), { id: "digest", ok: false, detail: "no bytes" });
    const full = await BridgeActions.verifyCard({ text: w.card.kunciUrl, bundle: w.card.b1 });
    assert.equal(full.state, "verified");
    assert.equal(full.seller, DEMO_SELLERS.C1.bundle.n);
    assert.equal(full.revocation.offline_copy, false);
    // A fresh bridge call (new Market) with an older, validly signed list: refused via the persisted seq.
    served = await signRevocationList(w.keys.privateKey, { kid: w.kid, seq: 2, issued_at: "2026-12-05T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
    const replay = await BridgeActions.verifyCard({ text: w.card.kunciUrl, bundle: w.card.b1 });
    assert.equal(replay.revocation.status, "unknown");
  } finally {
    BridgeActions.makeMarket = original;
  }
});
