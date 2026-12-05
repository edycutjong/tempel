// Second-origin consumer (consumer/tetangga, deployed at tetangga.edycu.dev): drift, conformance,
// the verifier on Tempel's real demo cards (real issuer key, real signed revocation list fixture),
// the Service-Worker-pin linker gate, and the page's hard rules (CSP, no HTML sinks, CORS list).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { consumerCards } from "../scripts/sync-consumer-vendor.mjs";
import { CardChecker, seqStore, issuersFromTrustList } from "../consumer/tetangga/vendor/../js/verifier.js";
import { wireLinker, SLOT, MIRROR_HOST, networkUrlFor, purgeStoredLinks, refusalText } from "../consumer/tetangga/js/linker.js";
import { Noticeboard } from "../consumer/tetangga/js/page.js";
import { SiteData } from "../consumer/tetangga/js/site-data.js";
import { expandBundle, decodeBundle, bundleFromText, parsePointer, pointerFromText } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = join(ROOT, "consumer/tetangga");
const read = (p) => readFileSync(p, "utf8");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const TRUST = read(join(ROOT, "site/trust/issuers.json"));
const LIST = read(join(ROOT, "test/fixtures/revocations/demo-live-seq5.json"));
const NOW = Date.UTC(2026, 11, 6, 12) / 1000;
const cards = JSON.parse(read(join(T, "demo/cards.json")));

/** A fetch stand-in: Tempel's real trust list and the real signed demo list (seq 5), or whatever a test overrides. */
function fakeFetch({ trust = TRUST, list = LIST, listStatus = 200, trustStatus = 200 } = {}) {
  const calls = [];
  const f = async (url) => {
    calls.push(String(url));
    const u = String(url);
    if (u.endsWith("/trust/issuers.json")) return new Response(trustStatus === 200 ? trust : "no", { status: trustStatus });
    if (u.includes("/api/trust/revocations/")) return new Response(listStatus === 200 ? list : "no", { status: listStatus });
    throw new Error(`unexpected fetch ${u}`);
  };
  f.calls = calls;
  return f;
}
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i], get length() { return m.size; } }; };
const checker = (o = {}) => new CardChecker({ fetchImpl: o.fetchImpl || fakeFetch(o), now: () => NOW, seqs: seqStore(mem()) });
const check = (c, name, opts) => c.check({ kunci: cards[name].kunci_url, isi: cards[name].b1 }, opts);

// ---- drift ----
test("consumer runtime is a real copy, byte-identical to the sponsor runtime (site/runtime, vendor/agentify-website/runtime)", () => {
  assert.ok(!lstatSync(join(T, "runtime")).isSymbolicLink(), "a symlink would not deploy");
  for (const other of [join(ROOT, "site/runtime"), join(ROOT, "vendor/agentify-website/runtime")]) {
    const a = walk(join(T, "runtime")).map((p) => relative(join(T, "runtime"), p)).sort();
    const b = walk(other).map((p) => relative(other, p)).sort();
    assert.deepEqual(a, b, "no file added or removed");
    for (const f of a) assert.equal(sha(join(T, "runtime", f)), sha(join(other, f)), f);
  }
});

test("consumer vendor/paper-peer equals packages/paper-peer/src (run node scripts/sync-consumer-vendor.mjs)", () => {
  const src = join(ROOT, "packages/paper-peer/src");
  assert.deepEqual(readdirSync(join(T, "vendor/paper-peer")).sort(), readdirSync(src).sort());
  for (const f of readdirSync(src)) assert.equal(sha(join(T, "vendor/paper-peer", f)), sha(join(src, f)), f);
});

test("consumer demo/cards.json equals Tempel's judge cards C1, F2 and C4 (the printed texts the board shows)", () => {
  assert.deepEqual(cards, consumerCards());
  assert.equal(cards.c1.expect, "verified");
  assert.equal(cards.c1.mirror, `https://${MIRROR_HOST}`);
});

test("consumer has no symlink anywhere (Vercel would not follow it out of the folder)", () => {
  for (const p of walk(T)) assert.ok(!lstatSync(p).isSymbolicLink(), p);
});

// ---- sponsor conformance ----
test("sponsor build_network.mjs --check: tetangga conforms (0 errors; the one warning is the stall link slot)", () => {
  const out = execFileSync(process.execPath, [join(ROOT, "vendor/agentify-website/scripts/build_network.mjs"), join(T, "tetangga.hocon"), "--manifest", join(T, "agent-manifest.json"), "--check"], { encoding: "utf8" });
  assert.match(out, /^OK/m);
  assert.doesNotMatch(out, /^ERROR/m);
  assert.deepEqual(out.split("\n").filter((l) => l.startsWith("WARNING")).map((w) => w.slice(0, 40)), ["WARNING: link_slots makes the chat ask t"]);
  assert.match(out, /Partner tools: pasar -> https:\/\/tempel\.edycu\.dev\/pasar \("Tempel"\)/);
});

test("manifest: Tempel is an allowed peer, the network is closed, BYOK only (no publisher-funded router)", () => {
  const m = JSON.parse(read(join(T, "agent-manifest.json")));
  assert.deepEqual(m.allowed_peers, ["https://tempel.edycu.dev"]);
  assert.equal(m.peer_policy.mode, "closed");
  assert.equal(m.llm_router.publisher_funded, undefined, "Tempel's capped router answers only Tempel's origin; tetangga is BYOK");
  assert.ok(!m.llm_router.base_url.includes("tempel.edycu.dev"));
  const net = JSON.parse(read(join(T, "tetangga.network.json")));
  const front = net.tools[0];
  assert.deepEqual(front.tools, ["https://tempel.edycu.dev/pasar", SLOT]);
  assert.equal(net.link_labels["https://tempel.edycu.dev/pasar"], "Tempel");
  assert.ok(net.link_slots[SLOT], "the stall slot exists and links.json never binds it");
  assert.deepEqual(JSON.parse(read(join(T, "links.json"))).networks.tetangga, {});
});

// ---- hard rules of the page ----
test("no HTML sink, eval or document.write in this site's own code (Trusted Types)", () => {
  const own = [...walk(join(T, "js")), join(T, "site.js"), join(T, "site-actions.js"), join(T, "sw.js"), ...walk(join(T, "bridge")).filter((f) => f.endsWith(".js"))];
  for (const f of own) {
    const src = read(f).replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/, f);
  }
});

test("vercel.json: strict CSP with Trusted Types, CORS * only on public agent files", () => {
  const cfg = JSON.parse(read(join(T, "vercel.json")));
  const page = cfg.headers.find((h) => h.source.startsWith("/((?!bridge/)")).headers;
  const csp = page.find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /require-trusted-types-for 'script'/);
  assert.match(csp, /trusted-types agentify-website tetangga/);
  assert.doesNotMatch(csp, /unsafe-eval|script-src[^;]*unsafe-inline/);
  assert.match(csp, /frame-src 'self' https:\/\/tempel\.edycu\.dev/); // Tempel's bridge frame
  assert.match(csp, /connect-src 'self' https:\/\/tempel\.edycu\.dev https:\/\/kartu-1\.edycu\.dev/);
  // Vercel serves every static file with Access-Control-Allow-Origin: * unless a header rule overrides it, so
  // everything that is not a public agent file is pinned to this site's own origin.
  const allow = (h) => h.headers.find((x) => x.key === "Access-Control-Allow-Origin")?.value;
  const star = cfg.headers.filter((h) => allow(h) === "*").map((h) => h.source);
  assert.deepEqual(star.sort(), ["/(agent-manifest.json|tetangga.network.json|tetangga.hocon|links.json|agent-mcp.json)", "/.well-known/(.*)", "/bridge/(.*)", "/runtime/(.*)"].sort());
  const own = cfg.headers.filter((h) => allow(h) === "https://tetangga.edycu.dev");
  assert.equal(own.length, 1);
  for (const publicPath of ["agent-manifest.json", "tetangga.network.json", "links.json", ".well-known/nsdeploy.json", "bridge/bridge-actions.js", "runtime/engine.js"]) assert.doesNotMatch(`/${publicPath}`, new RegExp(`^${own[0].source}$`), publicPath);
  for (const privatePath of ["index.html", "sw.js", "demo/cards.json", "js/verifier.js", "vendor/paper-peer/index.js"]) assert.match(`/${privatePath}`, new RegExp(`^${own[0].source}$`), privatePath);
  const bridge = cfg.headers.find((h) => h.source === "/bridge/(.*)").headers.find((h) => h.key === "Content-Security-Policy").value;
  assert.match(bridge, /frame-ancestors \*/);
});

test("the bridge shares one read with every site and it returns only public facts", async () => {
  const defs = [];
  await (await import("../consumer/tetangga/bridge/bridge-actions.js")).registerActions({ register: (d) => defs.push(d) });
  assert.deepEqual(defs.map((d) => [d.name, d.effect, d.availability, d.callerOrigins]), [["get_site_state", "read", "bridge", ["*"]]]);
  const out = await defs[0].execute({});
  assert.deepEqual(Object.keys(out).sort(), ["neighbourhood", "note", "notices", "tempel_page"]);
  assert.ok(!JSON.stringify(out).includes("B1:") && !JSON.stringify(out).includes("T1:"));
});

// ---- the verifier on Tempel's real demo cards ----
test("verifier: C1 with its printed bundle → verified; digest equal; revocation fresh from the signed seq-5 list", async () => {
  const r = await check(checker(), "c1");
  assert.equal(r.state, "verified");
  assert.equal(r.seller, "Nasi Uduk Bu Sari (DEMO)");
  assert.deepEqual(r.checks.map((c) => [c.id, c.ok]), [["format", true], ["signature", true], ["validity", true], ["revocation", true], ["digest", true]]);
  assert.equal(r.digest.equal, true);
  assert.equal(r.digest.signed, r.digest.computed);
  assert.equal(r.revocation.status, "fresh");
  assert.equal(r.revocation.seq, 5);
  assert.match(r.issuer_key_fingerprint, /^5a42fa3a/);
  assert.ok(r.verified.bundle && r.verified.mirrorBase === "https://kartu-1.edycu.dev");
  assert.equal(JSON.stringify(r).includes("mirrorBase"), false, "the verified object stays out of the JSON summary");
});

test("verifier: C1 kunci alone → pointer_valid_bundle_unverified, never verified (A14)", async () => {
  const r = await check(checker(), "c1", { withBundle: false });
  assert.equal(r.state, "pointer_valid_bundle_unverified");
  assert.equal(r.verified, null);
  assert.equal(r.seller, null);
  assert.equal(r.digest.computed, null);
});

test("verifier: the tampered copy (genuine kunci, altered bundle) → forged, digest DIFFERENT", async () => {
  const r = await check(checker(), "c1_tampered");
  assert.equal(r.state, "forged");
  assert.equal(r.digest.equal, false);
  assert.equal(r.verified, null);
});

test("verifier: C4 → revoked with the issuer's reason; nothing to link", async () => {
  const r = await check(checker(), "c4_revoked");
  assert.equal(r.state, "revoked");
  assert.equal(r.revocation.reason, "demo: card withdrawn");
  assert.equal(r.verified, null);
});

test("verifier: revocation list unreachable → still verified for reading, but the revocation check fails closed (not fresh)", async () => {
  const r = await check(checker({ listStatus: 503 }), "c1");
  assert.equal(r.state, "verified");
  assert.equal(r.revocation.status, "unknown");
  assert.equal(r.checks.find((c) => c.id === "revocation").ok, false);
});

test("verifier: a list that is a rollback (seq below the highest seen) is rejected, not trusted", async () => {
  const seqs = seqStore(mem());
  seqs.save({ "5a42fa3a": 99 });
  const c = new CardChecker({ fetchImpl: fakeFetch(), now: () => NOW, seqs });
  const r = await check(c, "c1");
  assert.equal(r.revocation.status, "unknown");
  assert.equal(r.revocation.source, "rejected");
  assert.match(r.revocation.detail ?? "", /replay/);
});

test("verifier: a forged revocation list signature is rejected", async () => {
  const bad = JSON.parse(LIST);
  bad.revoked = []; // an attacker drops every revocation but cannot re-sign
  const r = await check(checker({ list: JSON.stringify(bad) }), "c4_revoked");
  assert.notEqual(r.state, "revoked");
  assert.equal(r.revocation.status, "unknown");
  assert.equal(r.revocation.source, "rejected");
  assert.equal(r.checks.find((c) => c.id === "revocation").ok, false);
});

test("verifier: an issuer list without the key → unknown_issuer; an unreadable issuer list → no verdict (throws)", async () => {
  const empty = JSON.stringify({ version: 1, issuers: [{ ...JSON.parse(TRUST).issuers[1] }] });
  assert.equal((await check(checker({ trust: empty }), "c1")).state, "unknown_issuer");
  await assert.rejects(check(checker({ trustStatus: 500 }), "c1"), /issuer list answered 500/);
});

test("verifier: text that is not a card → not_a_card", async () => {
  assert.equal((await checker().check({ kunci: "hello", isi: null })).state, "not_a_card");
});

test("seqStore keeps the higher seq and survives a blocked storage", () => {
  const s = seqStore(mem());
  s.save({ a: 3 }); s.save({ a: 2, b: 1 });
  assert.deepEqual(s.load(), { a: 3, b: 1 });
  assert.doesNotThrow(() => seqStore(null).save({ a: 1 }));
});

// ---- the page model ----
test("page: getState shows the printed texts the agent hands to Tempel, checkCard refuses an unknown card, no issuer list → no verdict", async () => {
  const page = new Noticeboard({ checker: checker(), loadCards: async () => cards });
  const s = await page.getState();
  assert.equal(s.card_on_board.kunci_text, cards.c1.t1);
  assert.equal(s.card_on_board.bundle_text, cards.c1.b1);
  assert.equal(s.tempel_page, SiteData.TEMPEL_PAGE);
  assert.equal(s.last_check, null);
  assert.deepEqual(await page.checkCard({ card: "c9" }), { ok: false, reason: 'unknown card "c9": use one of c1, c1_tampered, c4_revoked' });
  const r = await page.checkCard({ card: "c1", with_bundle: true });
  assert.equal(r.state, "verified");
  assert.equal((await page.getState()).last_check.state, "verified");
  const down = new Noticeboard({ checker: checker({ trustStatus: 500 }), loadCards: async () => cards });
  const bad = await down.checkCard({ card: "c1" });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /^no verdict:/);
});

test("page: the T1 text on the board is the same pointer as the printed kunci URL", () => {
  assert.deepEqual(pointerFromText(cards.c1.t1).bytes, pointerFromText(cards.c1.kunci_url).bytes);
});

// ---- the linker gate ----
function fakeEngine() {
  const e = { onLinkRequired: null, onConsent: async () => "allow", top: { network: { links: [], setLink(ref, v) { this.links.push([ref, v]); } } }, registry: { cache: new Map() } };
  return e;
}
function fakeSw({ active = true } = {}) {
  const sw = { calls: [], active: () => active, pin: async (...a) => { sw.calls.push(["pin", ...a]); }, release: async (id, o) => { sw.calls.push(["release", id, o]); } };
  return sw;
}

test("linker: no controlling Service Worker → nothing linked (fail closed)", async () => {
  const engine = fakeEngine();
  wireLinker(engine, { check: () => check(checker(), "c1"), sw: fakeSw({ active: false }), storage: mem() });
  await assert.rejects(engine.onLinkRequired({ reference: SLOT }), /no Service Worker/);
});

test("linker: a card that is not verified is never pinned or linked", async () => {
  for (const name of ["c1_tampered", "c4_revoked"]) {
    const engine = fakeEngine();
    const sw = fakeSw();
    wireLinker(engine, { check: () => check(checker(), name), sw, storage: mem() });
    await assert.rejects(engine.onLinkRequired({ reference: SLOT }), /not verified/);
    assert.deepEqual(sw.calls, []);
  }
  const engine = fakeEngine(); const sw = fakeSw();
  wireLinker(engine, { check: () => check(checker(), "c1", { withBundle: false }), sw, storage: mem() });
  await assert.rejects(engine.onLinkRequired({ reference: SLOT }), /pointer_valid_bundle_unverified/);
  assert.deepEqual(sw.calls, []);
});

test("linker: a verified card is pinned as exactly expandBundle(verified bundle), under the kartu-1 mirror path; other references are ignored", async () => {
  const engine = fakeEngine(); const sw = fakeSw(); const changes = [];
  wireLinker(engine, { check: () => check(checker(), "c1"), sw, storage: mem(), onChange: (c) => changes.push(c) });
  assert.equal(await engine.onLinkRequired({ reference: "lapak_1" }), null);
  const url = await engine.onLinkRequired({ reference: SLOT });
  assert.equal(url, "https://kartu-1.edycu.dev/c/c1a0000000000001/lapak");
  const p = parsePointer(pointerFromText(cards.c1.t1).bytes);
  const expected = expandBundle(await decodeBundle(bundleFromText(cards.c1.b1)), p.caps, { iat: p.iat }).files;
  assert.deepEqual(sw.calls, [["pin", "c1a0000000000001", url, expected]]);
  assert.deepEqual(changes, [{ linked: true, networkUrl: url, cardId: "c1a0000000000001" }]);
});

test("linker: a card from any other mirror host is refused", () => {
  assert.throws(() => networkUrlFor({ mirrorBase: "https://evil.example", cardId: "c1a0000000000001" }), /only from kartu-1\.edycu\.dev/);
  assert.throws(() => networkUrlFor({ cardId: "c1a0000000000001" }), /names no mirror/);
});

test("linker: before every call the card is re-verified; a revocation drops the link, the pin and the stored binding, then refuses", async () => {
  const engine = fakeEngine(); const sw = fakeSw(); const storage = mem();
  let which = "c1";
  wireLinker(engine, { check: () => check(checker(), which), sw, storage });
  await engine.onLinkRequired({ reference: SLOT });
  storage.setItem(`nsdeploy-link-v1::https://tetangga.edycu.dev/::${SLOT}`, "x");
  engine.registry.cache.set("https://kartu-1.edycu.dev/c/c1a0000000000001/lapak.network.json", {});
  assert.equal(await engine.onConsent({ peerLabel: SLOT, peerOrigin: MIRROR_HOST }), "allow");
  which = "c4_revoked"; // stand-in for "the issuer's list now names the bound card": the check no longer says verified for it
  await assert.rejects(engine.onConsent({ peerLabel: SLOT, peerOrigin: MIRROR_HOST }), /not verified \(revoked/);
  assert.deepEqual(sw.calls.at(-1), ["release", "c1a0000000000001", { revoked: true }]); // the bound card is released and remembered as revoked
  assert.deepEqual(engine.top.network.links.at(-1), [SLOT, null]);
  assert.equal(engine.registry.cache.size, 0);
  assert.equal(storage.length, 0);
});

test("linker: the stall's consent never passes 'always' on; other peers keep the runtime's own consent", async () => {
  const engine = fakeEngine(); const sw = fakeSw();
  const seen = [];
  engine.onConsent = async (info) => { seen.push(info.peerLabel); return "always"; };
  wireLinker(engine, { check: () => check(checker(), "c1"), sw, storage: mem() });
  await engine.onLinkRequired({ reference: SLOT });
  assert.equal(await engine.onConsent({ peerLabel: SLOT, peerOrigin: MIRROR_HOST }), "allow");
  assert.equal(await engine.onConsent({ peerLabel: "Tempel", peerOrigin: "tempel.edycu.dev" }), "always"); // the partner: the runtime's card, the visitor's choice
  assert.deepEqual(seen, ["Nasi Uduk Bu Sari (DEMO) (card c1a0000000000001, verified on this page)", "Tempel"]); // the card names the verified seller, not the slot
});

test("linker: a consent for the slot before it is bound is declined; purgeStoredLinks only touches this slot", async () => {
  const engine = fakeEngine();
  wireLinker(engine, { check: () => check(checker(), "c1"), sw: fakeSw(), storage: mem() });
  assert.equal(await engine.onConsent({ peerLabel: SLOT, peerOrigin: MIRROR_HOST }), "decline");
  const s = mem();
  s.setItem(`nsdeploy-link-v1::o::${SLOT}`, "1"); s.setItem("nsdeploy-link-v1::o::other", "1"); s.setItem("x", "1");
  assert.equal(purgeStoredLinks(s), 1);
  assert.equal(s.length, 2);
  assert.match(refusalText(null), /no card/);
});

test("issuersFromTrustList marks the list's own entries 'pinned' (the library's word) and keeps mirrors", () => {
  const i = issuersFromTrustList(JSON.parse(TRUST));
  assert.equal(i.length, 2);
  assert.ok(i.every((x) => x.class === "pinned" && x.spki instanceof Uint8Array));
});
