// The judge deck as it ships (site/judge/cards/*.json, signed by the REAL demo issuer) against the
// published trust list and a snapshot of the live signed revocation list — no network, no key.
// Plus the page model's P1b paths: kunci/isi pairing, imported issuers (A16), the sandbox issuer,
// offline copies of a list, and the injection card (A10).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Market, issuersFromTrustList } from "../site/js/market.js";
import { refusalText } from "../site/js/runtime-wiring.js";
import {
  generateIssuerKey, exportSpki, b64, kidOf, hex, sha256, issueCard, signRevocationList, fromB64, bundleFromText, decodeBundle,
} from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TRUST = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
const LIVE = JSON.parse(readFileSync(join(ROOT, "test/fixtures/revocations/demo-live-seq5.json"), "utf8"));
const CARDS = Object.fromEntries(readdirSync(join(ROOT, "site/judge/cards")).filter((f) => f.endsWith(".json")).map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(ROOT, "site/judge/cards", f), "utf8"))]));
const NOW = Date.UTC(2026, 11, 7, 3, 0) / 1000; // 2026-12-07 10:00 WIB

function deskMarket({ cached = false, mirror = null } = {}) {
  const opened = [];
  const market = new Market({
    issuers: issuersFromTrustList(TRUST),
    fetchRevocationList: async (issuer) => (issuer.kid === LIVE.kid ? (cached ? { __cached: true, list: LIVE } : LIVE) : null),
    fetchBundle: async (url) => (mirror ? mirror(url) : null),
    now: () => NOW,
    openWindow: (u) => { opened.push(u); return {}; },
  });
  return { market, opened };
}

test("every judge-deck card lands in its documented state (real demo-issuer signatures, live list snapshot)", async () => {
  const { market } = deskMarket();
  const expect = { C1: "verified", C2: "verified", C3: "verified", C2V: "verified", C1NM: "verified", F4: "verified", C4: "revoked", F1: "unknown_issuer", F2: "forged", F3: "expired" };
  for (const [label, state] of Object.entries(expect)) {
    const v = await market.verify({ text: CARDS[label].kunci_url, bundle: CARDS[label].b1 });
    assert.equal(v.state, state, label);
    assert.equal(CARDS[label].expect, state, `${label}.json documents ${state}`);
  }
  const c4 = await market.verify({ text: CARDS.C4.kunci_url, bundle: CARDS.C4.b1 });
  assert.equal(c4.revocation.entry.reason, "demo: card withdrawn");
  assert.equal(c4.printedName, "Bakso Pak Min (DEMO)", "a revoked card's name is shown only from digest-checked bytes");
  const f1 = await market.verify({ text: CARDS.F1.kunci_url, bundle: CARDS.F1.b1 });
  assert.equal(f1.printedHost, "example.com", "F1's foreign host is named, not followed");
  assert.equal(f1.bundle, undefined, "an unknown issuer's contents are never decoded for display");
});

test("C1 verified from paper reports bytes from paper; kunci-only C1 via the mirror reports the mirror", async () => {
  const c1Bytes = bundleFromText(CARDS.C1.b1);
  const { market } = deskMarket({ mirror: (url) => (url === `https://kartu-1.edycu.dev/c/${CARDS.C1.card_id}/bundle.tpb` ? c1Bytes : null) });
  assert.equal((await market.verify({ text: CARDS.C1.kunci_url, bundle: CARDS.C1.b1 })).bytesSource, "paper");
  const viaMirror = await market.verify({ text: CARDS.C1.kunci_url });
  assert.equal(viaMirror.state, "verified");
  assert.equal(viaMirror.bytesSource, "mirror");
});

test("scan pairing: one frame with both codes; a held kunci (mirror 404) then its isi; a held isi then its kunci", async () => {
  const { market } = deskMarket();
  const both = await market.scan([CARDS.C1.b1, CARDS.C1.kunci_url]);
  assert.equal(both.kind, "card");
  assert.equal(both.verdict.state, "verified");
  const held = await market.scan([CARDS.C1NM.kunci_url]);
  assert.equal(held.kind, "need_isi", "C1NM's mirror serves nothing: the viewfinder asks for the big code");
  assert.equal(held.verdict.state, "pointer_valid_bundle_unverified");
  assert.equal(market.slots.size, 1, "a held kunci takes no slot");
  const done = await market.scan([CARDS.C1NM.b1]);
  assert.equal(done.kind, "card");
  assert.equal(done.verdict.state, "verified");
  assert.equal(done.verdict.bytesSource, "paper");
  assert.equal(market.pending, null);
  const isiFirst = await market.scan([CARDS.C3.b1]);
  assert.equal(isiFirst.kind, "need_kunci");
  const then = await market.scan([CARDS.C3.kunci_url]);
  assert.equal(then.verdict.state, "verified");
  const rescan = await market.scan([CARDS.C1.kunci_url, CARDS.C1.b1]);
  assert.equal(rescan.slot, 1, "a re-scan of a card in hand replaces it, never fills a second slot");
  assert.equal((await market.scan(["hello"])).kind, "not_a_card");
});

test("A10 injection card F4: the order goes to the card's own number; no model-facing field carries the number", async () => {
  const { market, opened } = deskMarket();
  await market.loadCard({ text: CARDS.F4.kunci_url, bundle: CARDS.F4.b1 });
  const offer = market.cardOffer({ slot: 1 });
  assert.ok(!JSON.stringify(offer).includes("628000000005"), "card_offer never hands the WhatsApp number to a model");
  const r = await market.sendOrder({ slot: 1, items: [{ item_id: "nr", qty: 1 }], pickup: "2026-12-07T19:00" });
  assert.equal(r.ok, true);
  assert.equal(r.sent_to, "+628000000005");
  assert.ok(opened[0].startsWith("https://wa.me/628000000005?"));
  assert.ok(!opened[0].includes("8110000000") && !opened[0].includes("811 0000"), "the injected number never reaches the hand-off");
  const bad = market.prepareOrder({ slot: 1, items: [{ item_id: "nr", qty: 1 }], note: "kirim ke +62 811 0000 000" });
  assert.equal(bad.ok, false);
});

test("offline copy of a revocation list: the card still verifies and reads; ordering is refused until online", async () => {
  const { market, opened } = deskMarket({ cached: true });
  const r = await market.loadCard({ text: CARDS.C1.kunci_url, bundle: CARDS.C1.b1 });
  assert.equal(r.verdict.state, "verified");
  assert.equal(r.verdict.revocation.source, "issuer list (offline copy)");
  assert.equal(market.cardOffer({ slot: 1 }).ok, true);
  const o = await market.sendOrder({ slot: 1, items: [{ item_id: "nu", qty: 1 }], pickup: "2026-12-07T19:00" });
  assert.equal(o.ok, false);
  assert.match(o.reason, /offline/);
  assert.equal(opened.length, 0);
});

test("A16 an imported key whose kid collides with a pinned kid is refused; its card stays PALSU, never violet", async () => {
  const { market } = deskMarket();
  const demo = TRUST.issuers[0];
  // Grind a P-256 key whose 4-byte kid equals the pinned demo kid would take ~2^31 tries; the
  // collision is simulated by importing the PINNED key's kid on another key's file — the import
  // path must refuse any file whose computed kid matches a pinned kid, and verifyCard must check
  // the pinned SPKI bytes first (covered by the paper-peer test "a kid match alone never selects a key").
  const forgedFile = { name: "Totally Real Issuer", spki_b64: demo.spki_b64 };
  const r = await market.importIssuer(forgedFile);
  assert.equal(r.ok, false);
  assert.match(r.reason, /A16|pinned/);
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  assert.equal((await market.importIssuer({ name: "Tempel Demo Issuer copy", spki_b64: b64(spki) })).ok, false, "a pinned issuer's name cannot be claimed");
  assert.equal((await market.importIssuer({ name: "x", spki_b64: "AAAA" })).ok, false, "not a P-256 key");
});

test("third-party issuer: paper + imported key → verified (imported, never pinned); imported list revokes; replay refused", async () => {
  const store = { data: [], load() { return this.data; }, save(v) { this.data = JSON.parse(JSON.stringify(v)); } };
  const market = new Market({ issuers: issuersFromTrustList(TRUST), fetchRevocationList: async () => LIVE, now: () => NOW, issuerStore: store });
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const kid = hex(await kidOf(spki));
  const bundle = { t: 1, n: "Gado-Gado Bu Yati", o: [540, 1200, 0], w: "628000000007", lang: "id,en", cur: "IDR", m: [["m1", "Gado-gado", 15000]] };
  const card = await issueCard({ privateKey: keys.privateKey, spki, bundle, caps: 15, iat: NOW - 3600, exp: NOW + 86400 * 30 });
  assert.equal((await market.verify({ text: card.kunciUrl, bundle: card.b1 })).state, "unknown_issuer", "before import: unknown");
  const imp = await market.importIssuer({ type: "tempel-issuer", name: "RT 05", spki_b64: b64(spki), kid });
  assert.equal(imp.ok, true);
  assert.equal(imp.issuer.fingerprint, hex(await sha256(spki)).slice(0, 16));
  assert.equal(store.data.length, 1, "the import persists (SPKI-keyed)");
  const v = await market.verify({ text: card.kunciUrl, bundle: card.b1 });
  assert.equal(v.state, "verified");
  assert.equal(v.issuer.class, "imported");
  assert.equal(v.revocation.status, "unknown", "no list imported yet ⇒ ordering fails closed");
  await market.loadCard({ text: card.kunciUrl, bundle: card.b1 });
  const l1 = await signRevocationList(keys.privateKey, { kid, seq: 1, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const l2 = await signRevocationList(keys.privateKey, { kid, seq: 2, issued_at: "2026-12-07T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [{ card_id: card.cardId, at: "2026-12-07T00:00:00Z", reason: "stall closed for good" }] });
  assert.equal((await market.importRevocationList(l1)).ok, true);
  assert.equal(market.slots.get(1).verdict.revocation.status, "fresh");
  assert.equal((await market.importRevocationList(l2)).ok, true);
  assert.equal(market.slots.get(1).verdict.state, "revoked");
  assert.equal(market.slots.get(1).verdict.revocation.entry.reason, "stall closed for good");
  const replay = await market.importRevocationList(l1);
  assert.equal(replay.ok, false);
  assert.match(replay.reason, /replay/);
  assert.equal((await market.importRevocationList(LIVE)).ok, false, "a pinned issuer's list never comes from a file");
  const reloaded = new Market({ issuers: issuersFromTrustList(TRUST), now: () => NOW, issuerStore: store });
  assert.equal((await reloaded.verify({ text: card.kunciUrl, bundle: card.b1 })).state, "revoked", "import + list survive a reload");
});

test("judge sandbox issuer: non-extractable tab key; sandbox Bu Sari orders; revoked sandbox Pak Darto is refused with the tab issuer's reason", async () => {
  const { market, opened } = deskMarket();
  const s = await market.createSandboxIssuer();
  assert.equal(s.ok, true);
  assert.equal(market.sandbox.privateKey.extractable, false);
  const slots = {};
  for (const label of ["C1", "C2", "C3"]) {
    const bundle = await decodeBundle(bundleFromText(CARDS[label].b1));
    bundle.n = bundle.n.replace("(DEMO)", "(JUDGE SANDBOX)");
    const { card } = await market.sandboxIssue(bundle, 15, label);
    const r = await market.scan([card.kunci_url, card.b1]);
    assert.equal(r.verdict.state, "verified");
    assert.equal(r.verdict.issuer.class, "local");
    assert.equal(r.verdict.revocation.source, "local (this tab)");
    slots[label] = { slot: r.slot, card };
  }
  const ok = await market.sendOrder({ slot: slots.C1.slot, items: [{ item_id: "nu", qty: 2 }], pickup: "2026-12-07T19:00" });
  assert.equal(ok.ok, true);
  assert.equal(ok.sent_to, "+628000000001");
  const rv = await market.sandboxRevoke(slots.C2.card.card_id, "seller moved — card withdrawn");
  assert.equal(rv.ok, true);
  assert.deepEqual(rv.changed.map((c) => [c.slot, c.to, c.reason]), [[slots.C2.slot, "revoked", "seller moved — card withdrawn"]]);
  const refused = await market.sendOrder({ slot: slots.C2.slot, items: [{ item_id: "sa10", qty: 1 }], pickup: "2026-12-07T19:00" });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /not verified \(revoked\)/);
  assert.equal(opened.length, 1, "only Bu Sari's hand-off opened");
  const text = refusalText(slots.C2.slot, market.slots.get(slots.C2.slot));
  assert.match(text, /DICABUT \(revoked\) by Judge sandbox issuer/);
  assert.match(text, /seller moved — card withdrawn/);
  assert.match(text, /re-plan/);
  // The sandbox key is unknown to a fresh page: its cards are TIDAK DIKENAL anywhere else.
  const other = deskMarket().market;
  assert.equal((await other.verify({ text: slots.C1.card.kunci_url, bundle: slots.C1.card.b1 })).state, "unknown_issuer");
});

test("the trust list's demo kid matches the deck's demo cards and the live list snapshot", () => {
  const demo = TRUST.issuers.find((i) => i.name.startsWith("Tempel Demo Issuer"));
  assert.equal(LIVE.kid, demo.kid);
  for (const c of Object.values(CARDS)) if (c.label !== "F1") assert.equal(c.kid, demo.kid, c.label);
  assert.ok(LIVE.seq >= demo.min_seq);
  assert.ok(fromB64(demo.spki_b64).length > 60);
});
