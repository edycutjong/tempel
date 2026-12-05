// Tempel's wiring into the sponsor Engine, driven the way the runtime drives it
// (onLinkRequired once per slot, then onConsent on EVERY later peer call).
import test from "node:test";
import assert from "node:assert/strict";
import { Market, issuersFromTrustList } from "../site/js/market.js";
import { wireEngine } from "../site/js/runtime-wiring.js";
import { generateIssuerKey, exportSpki, b64, kidOf, hex, issueCard, signRevocationList } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "../scripts/demo-sellers.mjs";

const NOW = Date.UTC(2026, 11, 7, 3, 0) / 1000;
const store = new Map();
globalThis.localStorage = { get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null, getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const swMessages = [];
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { ready: Promise.resolve({}), controller: { postMessage: (m, ports) => { swMessages.push(m); ports[0].postMessage({ ok: true, pinned: [] }); } } } } });

test("a revocation published after the link stops the NEXT peer call at the consent gate, with the issuer's reason", async () => {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const trust = { issuers: [{ kid, name: "Test Demo Issuer", spki_b64: b64(spki), mirrors: ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev", "https://kartu-2.edycu.dev", "https://kartu-3.edycu.dev"], revocation_url: "https://x.invalid/r", min_seq: 1 }] };
  const s = DEMO_SELLERS.C1;
  const card = await issueCard({ privateKey: keys.privateKey, spki, bundle: s.bundle, caps: s.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: s.cardId, mirrorIndex: s.mirrorIndex });
  let list = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  let fetches = 0;
  const market = new Market({ issuers: issuersFromTrustList(trust), fetchRevocationList: async () => { fetches++; return list; }, now: () => NOW });
  assert.equal((await market.loadCard({ text: card.t1, bundle: card.b1 })).verdict.state, "verified");

  const engine = { onConsent: async () => "allow" };
  wireEngine(engine, market);
  const url = await engine.onLinkRequired({ reference: "lapak_1" });
  assert.match(url, /^https:\/\/kartu-1\.edycu\.dev\/c\/c1a0000000000001\//);
  assert.equal(await engine.onConsent({ peerLabel: "lapak_1", peerOrigin: "kartu-1.edycu.dev" }), "allow");

  // The issuer revokes on its own list (no sandbox, no refresh from the page).
  list = await signRevocationList(keys.privateKey, { kid, seq: 3, issued_at: "2026-12-07T02:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [{ card_id: s.cardId, at: "2026-12-07T02:00:00Z", reason: "stall closed for good" }] });
  const before = fetches;
  await assert.rejects(engine.onConsent({ peerLabel: "lapak_1", peerOrigin: "kartu-1.edycu.dev" }), /Refused by Tempel: .*DICABUT \(revoked\).*stall closed for good/);
  assert.equal(fetches, before + 1, "one fresh list fetch per peer call");
  assert.ok(swMessages.some((m) => m.type === "revoke" && m.cardId === s.cardId), "the SW is told to answer 410");
});

test("refresh() fetches each issuer's list once per pass, however many of its cards are in hand", async () => {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const trust = { issuers: [{ kid, name: "Test Demo Issuer", spki_b64: b64(spki), mirrors: [], revocation_url: "https://x.invalid/r", min_seq: 1 }] };
  const list = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  let fetches = 0;
  const market = new Market({ issuers: issuersFromTrustList(trust), fetchRevocationList: async () => { fetches++; return list; }, now: () => NOW });
  for (const label of ["C1", "C2", "C3"]) {
    const x = DEMO_SELLERS[label];
    const c = await issueCard({ privateKey: keys.privateKey, spki, bundle: x.bundle, caps: x.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: x.cardId, mirrorIndex: x.mirrorIndex });
    await market.loadCard({ text: c.t1, bundle: c.b1 });
  }
  fetches = 0;
  await market.refresh();
  assert.equal(fetches, 1);
});

test("'Allow this card for this visit' is remembered per CARD (asked once), never per host, and dies with a revocation", async () => {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const trust = { issuers: [{ kid, name: "Test Demo Issuer", spki_b64: b64(spki), mirrors: ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev", "https://kartu-2.edycu.dev", "https://kartu-3.edycu.dev"], revocation_url: "https://x.invalid/r", min_seq: 1 }] };
  let list = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const market = new Market({ issuers: issuersFromTrustList(trust), fetchRevocationList: async () => list, now: () => NOW });
  for (const label of ["C1", "C2"]) {
    const x = DEMO_SELLERS[label];
    const c = await issueCard({ privateKey: keys.privateKey, spki, bundle: x.bundle, caps: x.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: x.cardId, mirrorIndex: x.mirrorIndex });
    await market.loadCard({ text: c.t1, bundle: c.b1 });
  }
  let asked = 0;
  const engine = { onConsent: async () => { asked++; return "card-visit"; } };
  wireEngine(engine, market);
  await engine.onLinkRequired({ reference: "lapak_1" });
  await engine.onLinkRequired({ reference: "lapak_2" });
  assert.equal(await engine.onConsent({ peerLabel: "lapak_1", peerOrigin: "kartu-1.edycu.dev" }), "allow", "the runtime never sees 'always'");
  assert.equal(await engine.onConsent({ peerLabel: "lapak_1", peerOrigin: "kartu-1.edycu.dev" }), "allow");
  assert.equal(asked, 1, "asked once for card 1");
  await engine.onConsent({ peerLabel: "lapak_2", peerOrigin: "kartu-2.edycu.dev" });
  assert.equal(asked, 2, "card 2 is asked on its own");
  list = await signRevocationList(keys.privateKey, { kid, seq: 3, issued_at: "2026-12-07T02:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [{ card_id: DEMO_SELLERS.C1.cardId, at: "2026-12-07T02:00:00Z", reason: "withdrawn" }] });
  await assert.rejects(engine.onConsent({ peerLabel: "lapak_1", peerOrigin: "kartu-1.edycu.dev" }), /DICABUT/);
});

test("a card removed while the consent dialog is open is declined after the dialog", async () => {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const trust = { issuers: [{ kid, name: "Test Demo Issuer", spki_b64: b64(spki), mirrors: ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev"], revocation_url: "https://x.invalid/r", min_seq: 1 }] };
  const list = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const market = new Market({ issuers: issuersFromTrustList(trust), fetchRevocationList: async () => list, now: () => NOW });
  const x = DEMO_SELLERS.C1;
  const c = await issueCard({ privateKey: keys.privateKey, spki, bundle: x.bundle, caps: x.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: x.cardId, mirrorIndex: x.mirrorIndex });
  await market.loadCard({ text: c.t1, bundle: c.b1 });
  const engine = { onConsent: async () => { market.removeCard(1); await new Promise((r) => setTimeout(r, 5)); return "card-visit"; } };
  wireEngine(engine, market);
  await engine.onLinkRequired({ reference: "lapak_1" });
  assert.equal(await engine.onConsent({ peerLabel: "lapak_1", peerOrigin: "kartu-1.edycu.dev" }), "decline");
});

test("a hung revocation endpoint falls through (bounded fetch), so peer calls do not stall", async () => {
  const { httpRevocationFetcher } = await import("../site/js/market.js");
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  const keepAlive = setTimeout(() => {}, 10_000); // Node unrefs AbortSignal.timeout timers
  const t0 = Date.now();
  await assert.rejects(httpRevocationFetcher(hang)({ revocation_url: "https://x.invalid/r" }), /TimeoutError|aborted|timed out/i);
  clearTimeout(keepAlive);
  assert.ok(Date.now() - t0 < 6000);
});
