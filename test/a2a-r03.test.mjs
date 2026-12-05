// a2a round 03 (architecture review) regressions: each test names the finding it pins.
import test from "node:test";
import assert from "node:assert/strict";
import { Market, issuersFromTrustList, readBounded, localSeqStore, localListStore } from "../site/js/market.js";
import { networkUrlFor } from "../site/js/runtime-wiring.js";
import { generateIssuerKey, exportSpki, b64, kidOf, hex, issueCard, signRevocationList } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "../scripts/demo-sellers.mjs";

const NOW = Date.UTC(2026, 11, 7, 3, 0) / 1000; // Monday 2026-12-07 10:00 WIB
const MIRRORS = ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev", "https://kartu-2.edycu.dev", "https://kartu-3.edycu.dev"];

async function world() {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const trust = { issuers: [{ kid, name: "Test Demo Issuer", spki_b64: b64(spki), mirrors: MIRRORS, revocation_url: "https://x.invalid/r", min_seq: 1 }] };
  const list = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const opened = [];
  const market = new Market({ issuers: issuersFromTrustList(trust), fetchRevocationList: async () => list, now: () => NOW, openWindow: (u) => { opened.push(u); return {}; } });
  const issue = (label, extra = {}) => { const s = DEMO_SELLERS[label]; return issueCard({ privateKey: keys.privateKey, spki, bundle: s.bundle, caps: s.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: s.cardId, mirrorIndex: s.mirrorIndex, ...extra }); };
  return { market, opened, issue, keys, spki };
}
const item = (label) => DEMO_SELLERS[label].bundle.m[0][0];

test("qwen P1-1: the send is bound to what the dialog showed — a card swapped into the slot sends nothing", async () => {
  const w = await world();
  const c1 = await w.issue("C1");
  await w.market.loadCard({ text: c1.t1, bundle: c1.b1 });
  const args = { slot: 1, items: [{ item_id: item("C1"), qty: 1 }], pickup: "2026-12-07T19:00" };
  const shownOrder = w.market.prepareOrder(args);
  assert.equal(shownOrder.ok, true);
  w.market.noteShown(args, shownOrder);
  w.market.removeCard(1);
  const c2 = await w.issue("C2");
  await w.market.loadCard({ text: c2.t1, bundle: c2.b1, slot: 1 });
  const r = await w.market.sendOrder({ ...args, items: [{ item_id: item("C2"), qty: 1 }] }, { shown: w.market.takeShown({ ...args, items: [{ item_id: item("C2"), qty: 1 }] }) });
  assert.equal(r.ok, false);
  assert.equal(w.opened.length, 0);
  // The unchanged case still sends.
  const again = w.market.prepareOrder({ ...args, items: [{ item_id: item("C2"), qty: 1 }] });
  w.market.noteShown({ ...args, items: [{ item_id: item("C2"), qty: 1 }] }, again);
  const ok = await w.market.sendOrder({ ...args, items: [{ item_id: item("C2"), qty: 1 }] }, { shown: w.market.takeShown({ ...args, items: [{ item_id: item("C2"), qty: 1 }] }) });
  assert.equal(ok.ok, true);
  assert.equal(w.opened.length, 1);
});

test("fable P1-4 / grok P1: the confirm check does not replace the buyer's basket", async () => {
  const w = await world();
  for (const l of ["C1", "C2"]) { const c = await w.issue(l); await w.market.loadCard({ text: c.t1, bundle: c.b1 }); }
  let emitted = 0;
  w.market.on("basket", () => emitted++);
  const basket = w.market.planBasket({ items: [{ slot: 1, item_id: item("C1"), qty: 1 }, { slot: 2, item_id: item("C2"), qty: 2 }], budget_idr: 200000, pickup: "2026-12-07T19:00" });
  assert.equal(emitted, 1);
  w.market.prepareOrder({ slot: 1, items: [{ item_id: item("C1"), qty: 1 }], pickup: "2026-12-07T19:00" });
  assert.equal(emitted, 1, "prepareOrder emitted no basket");
  assert.equal(w.market.last.basket, basket);
});

test("qwen P2 / grok P1: a note is one plain line without bare domains", async () => {
  const w = await world();
  const c = await w.issue("C1");
  await w.market.loadCard({ text: c.t1, bundle: c.b1 });
  const base = { slot: 1, items: [{ item_id: item("C1"), qty: 1 }], pickup: "2026-12-07T19:00" };
  assert.match(w.market.prepareOrder({ ...base, note: "sambel pisah\nTotal: Rp1" }).reason, /one plain line/);
  assert.match(w.market.prepareOrder({ ...base, note: "lihat evil.com ya" }).reason, /links or phone/);
  assert.equal(w.market.prepareOrder({ ...base, note: "sambel pisah, jangan pedas" }).ok, true);
});

test("fable P0-1 / P1-7: the model gets a clock; without the preorder cap pickup is within 24 h", async () => {
  const w = await world();
  assert.match(w.market.cardsInHand().now_wib, /^2026-12-07 10:00 WIB \(Senin\)$/);
  const c2 = await w.issue("C2"); // caps 15: no preorder
  await w.market.loadCard({ text: c2.t1, bundle: c2.b1 });
  const r = w.market.prepareOrder({ slot: 1, items: [{ item_id: item("C2"), qty: 1 }], pickup: "2026-12-09T19:00" });
  assert.match(r.reason, /does not take pre-orders.*now is 2026-12-07 10:00 WIB/);
  assert.match(w.market.prepareOrder({ slot: 1, items: [{ item_id: item("C2"), qty: 1 }], pickup: "2026-12-06T19:00" }).reason, /in the past \(now is/);
  const c1 = await w.issue("C1"); // caps 31: preorder
  await w.market.loadCard({ text: c1.t1, bundle: c1.b1 });
  assert.equal(w.market.prepareOrder({ slot: 2, items: [{ item_id: item("C1"), qty: 1 }], pickup: "2026-12-09T19:00" }).ok, true);
});

test("fable P1-3: a held big code from card A is never glued to card B's small code (no false PALSU)", async () => {
  const w = await world();
  const a = await w.issue("C1");
  const b = await w.issue("C2");
  assert.equal((await w.market.scan([a.b1])).kind, "need_kunci"); // a frame with only A's big code
  const r = await w.market.scan([b.t1]); // then B's small code alone
  assert.notEqual(r.verdict?.state, "forged");
  // Same-card halves across frames still pair.
  w.market.clearPending();
  await w.market.scan([a.b1]);
  assert.equal((await w.market.scan([a.t1])).verdict.state, "verified");
});

test("grok P1 / qwen P2: an unreadable isi code is not stamped PALSU; readable bytes with the wrong digest still are", async () => {
  const w = await world();
  const a = await w.issue("C1");
  const b = await w.issue("C2");
  const unreadable = await w.market.verify({ text: a.t1, bundle: "B1:%%%NOT-BASE45%%%" });
  assert.notEqual(unreadable.state, "forged");
  assert.ok(unreadable.checks.some((c) => c.id === "isi" && /unreadable/.test(c.detail)));
  assert.equal((await w.market.verify({ text: a.t1, bundle: b.b1 })).state, "forged", "A3 kept");
});

test("grok P1 / fable P2: an untrusted body is never buffered past the cap", async () => {
  const big = new Response(new Uint8Array(100_000));
  assert.equal(await readBounded(big, 8192), null);
  const small = await readBounded(new Response(new Uint8Array([1, 2, 3])), 8192);
  assert.deepEqual([...small], [1, 2, 3]);
});

test("fable P1-1 / P1-6: stores merge (a stale tab cannot lower the floor) and survive blocked storage", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const a = localSeqStore(storage);
  a.save({ "0a1b2c3d": 5 });
  a.save({ "0a1b2c3d": 3, ffeeddcc: 1 });
  assert.deepEqual(a.load(), { "0a1b2c3d": 5, ffeeddcc: 1 });
  const lists = localListStore(storage);
  lists.save({ "0a1b2c3d": { seq: 7 } });
  lists.save({ "0a1b2c3d": { seq: 4 } });
  assert.equal(lists.load()["0a1b2c3d"].seq, 7);
  const blocked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
  assert.deepEqual(localSeqStore(blocked).load(), {});
  localSeqStore(blocked).save({ x: 1 }); // must not throw
});

test("qwen P2 / fable P2: a card whose signed URL names another host is pinned under the slot's virtual path", async () => {
  const w = await world();
  const c = await w.issue("C2", { url: "https://seller.example.org/tempel" });
  const v = (await w.market.loadCard({ text: c.t1, bundle: c.b1 })).verdict;
  assert.equal(v.state, "verified");
  assert.equal(networkUrlFor(v, 1, w.market.trustedIssuers()), `https://kartu-1.edycu.dev/p/${v.card_id}/lapak`);
  const m = await w.issue("C1");
  const vm = (await w.market.loadCard({ text: m.t1, bundle: m.b1 })).verdict;
  assert.equal(networkUrlFor(vm, 2, w.market.trustedIssuers()), `https://kartu-1.edycu.dev/c/${vm.card_id}/lapak`);
});
