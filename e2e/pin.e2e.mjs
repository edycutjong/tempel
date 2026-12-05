// LIVE pin spike on real HTTPS origins (default https://tempel.edycu.dev + https://kartu-1.edycu.dev),
// under the site's real CSP + Trusted Types and the unmodified sponsor runtime.
//
// The model is SCRIPTED: Playwright fulfils https://api.otari.ai/api/v1/chat/completions (an
// origin the CSP allows) so no request reaches Otari; the real-model run is scripts/otari-smoke.mjs.
// Everything else is real: card verify, the Service Worker pin, the runtime's link resolution,
// manifest fetch, consent, and the materialised lapak peer.
//
// Asserts:
//  A  paper path (kunci + isi): the card verifies, onLinkRequired fires once for lapak_1, the peer's
//     manifest + network come from the SW pin, and 0 requests reach kartu-1 on the network.
//  B  kunci-only path: exactly 1 network request reaches kartu-1 (bundle.tpb, accepted only because
//     it hashes to the signed digest); the peer files still come from the pin.
//  C  A11: an unpinned path on the now-approved mirror origin is refused 403 by the SW.
//  D  the pinned lapak.network.json equals Tempel's own expansion (byte-equal to the mirror's
//     sponsor-built file today; A8's tampered-mirror case is a P1b e2e).
//  E  no CSP / Trusted Types violation on the page.
//   node e2e/pin.e2e.mjs [--base https://tempel.edycu.dev]  → evidence/pin-requests.json
import { chromium } from "playwright";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const baseArg = process.argv.indexOf("--base");
const BASE = baseArg > 0 ? process.argv[baseArg + 1] : "https://tempel.edycu.dev";
const ROUTER = "https://api.otari.ai/api/v1";
const C1 = JSON.parse(readFileSync(join(ROOT, "site/judge/cards/C1.json"), "utf8"));

const sse = (o) => `data: ${JSON.stringify(o)}\n\n`;
function scripted(body) {
  const msgs = body.messages || [];
  const sys = String(msgs[0]?.content || "");
  const toolResults = msgs.filter((m) => m.role === "tool").map((m) => String(m.content));
  let out = "";
  if (/stall agent/.test(sys)) {
    const facts = /FACTS \(verified[^\n]*\n(.*)/.exec(sys)?.[1] || "{}";
    const menu = JSON.parse(facts).menu || [];
    out += sse({ choices: [{ delta: { content: `LAPAK: ${menu.slice(0, 2).map((m) => `${m.name} Rp${m.price_idr}`).join(", ")}` }, finish_reason: null }] });
    out += sse({ choices: [{ delta: {}, finish_reason: "stop" }] });
  } else if (!toolResults.length) {
    out += sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_lapak1", type: "function", function: { name: "lapak_1", arguments: JSON.stringify({ request: "Apa menu andalan dan harganya?" }) } }] }, finish_reason: null }] });
    out += sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
  } else {
    out += sse({ choices: [{ delta: { content: `PASAR: ${toolResults.join(" | ").slice(0, 200)}` }, finish_reason: null }] });
    out += sse({ choices: [{ delta: {}, finish_reason: "stop" }] });
  }
  return `${out}data: [DONE]\n\n`;
}

async function scenario(name, { withBundle }) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: "allow" });
  const requests = [];
  const violations = [];
  const routerCalls = [];
  ctx.on("request", (r) => requests.push({ url: r.url(), method: r.method(), fromSW: false, sw: Boolean(r.serviceWorker?.()) }));
  ctx.on("response", (res) => {
    const row = requests.findLast((q) => q.url === res.url() && q.status === undefined);
    if (row) { row.status = res.status(); row.fromSW = res.fromServiceWorker(); }
  });
  await ctx.route(`${ROUTER}/chat/completions`, async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    routerCalls.push({ system_head: String(body.messages?.[0]?.content || "").slice(0, 50), tools: (body.tools || []).map((t) => t.function?.name) });
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: scripted(body) });
  });
  const page = await ctx.newPage();
  page.on("console", (m) => { const t = m.text(); if (/Content Security Policy|Trusted Type|TrustedScriptURL|TrustedHTML/i.test(t)) violations.push(t.slice(0, 300)); });
  page.on("pageerror", (e) => violations.push(`pageerror: ${String(e).slice(0, 300)}`));
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 });
  requests.length = 0; // count only what the spike causes
  const out = await page.evaluate(async ({ card, withBundle, router }) => {
    const { Engine } = await import("/runtime/engine.js");
    const { TraceBus } = await import("/runtime/trace.js");
    const { App } = await import("/js/app.js");
    const { wireEngine, swCall } = await import("/js/runtime-wiring.js");
    await App.ready;
    const loaded = await App.page.loadCard({ text: card.kunci_url, bundle: withBundle ? card.b1 : null });
    const engine = new Engine({ originUrl: `${location.origin}/`, trace: new TraceBus(), byokKey: "scripted-not-a-key", routerOverride: router, modelOverride: "scripted/model" });
    const log = [];
    const consents = [];
    engine.onConsent = async (info) => { consents.push({ peerOrigin: info.peerOrigin, label: info.peerLabel }); return "always"; };
    const wiring = wireEngine(engine, App.page, { log: (e) => log.push(e) });
    await engine.loadTop();
    const res = await engine.runTurn("Apa menu andalan di kartu slot 1?");
    const pins = await swCall({ type: "pins" });
    const dir = `${card.mirror}/c/${card.card_id}/`;
    const pinned = await (await fetch(`${dir}lapak.network.json`)).text();
    const a11 = await fetch(`${card.mirror}/c/ffffffffffffffff/agent-manifest.json`).then((r) => r.status, (e) => `error ${e}`);
    const remembered = engine.consent.get("kartu-1.edycu.dev") || null;
    return { state: loaded.verdict.state, checks: loaded.verdict.checks, reply: res.text, log, consents, pins, pinned, a11, remembered, bound: [...wiring.bound.entries()] };
  }, { card: C1, withBundle, router: ROUTER });
  const kartu = requests.filter((r) => /kartu-\d?\.edycu\.dev|kartu\.edycu\.dev/.test(r.url));
  const network = kartu.filter((r) => !r.fromSW);
  await browser.close();
  return { name, base: BASE, ...out, routerCalls, kartuRequests: kartu, kartuNetworkRequests: network, violations };
}

const A = await scenario("A paper path: kunci + isi from the card", { withBundle: true });
const B = await scenario("B kunci-only: bundle fetched from the issuer mirror", { withBundle: false });

// Expected pinned bytes = Tempel's own expansion of the verified bundle (template v1).
const { expandBundle, bundleFromText, decodeBundle, pointerFromText, parsePointer } = await import("../packages/paper-peer/src/index.js");
const p = parsePointer(pointerFromText(C1.t1).bytes);
const expected = expandBundle(await decodeBundle(bundleFromText(C1.b1)), p.caps, { iat: p.iat }).files["lapak.network.json"];
const mirrorText = await (await fetch(`${C1.mirror}/c/${C1.card_id}/lapak.network.json`)).text();

const checks = [];
const check = (id, fn) => { try { fn(); checks.push({ id, ok: true }); } catch (e) { checks.push({ id, ok: false, detail: e.message.slice(0, 300) }); } };
for (const s of [A, B]) {
  check(`${s.name[0]} card verified`, () => assert.equal(s.state, "verified"));
  check(`${s.name[0]} onLinkRequired fired once for lapak_1`, () => assert.deepEqual(s.log.filter((e) => e.type === "link_required").map((e) => e.reference), ["lapak_1"]));
  check(`${s.name[0]} peer answered through the runtime`, () => assert.match(s.reply, /PASAR: .*LAPAK: Nasi uduk biasa Rp12000/));
  check(`${s.name[0]} consent asked for kartu-1.edycu.dev; "always" not remembered`, () => { assert.equal(s.consents[0]?.peerOrigin, "kartu-1.edycu.dev"); assert.equal(s.remembered, null); });
  check(`${s.name[0]} C (A11) unpinned path on the approved mirror → 403`, () => assert.equal(s.a11, 403));
  check(`${s.name[0]} D pinned lapak.network.json == expandBundle(verified bundle)`, () => assert.equal(s.pinned, expected));
  check(`${s.name[0]} E no CSP / Trusted Types violation`, () => assert.deepEqual(s.violations, []));
}
check("A 0 network requests reach kartu-1 (paper path)", () => assert.deepEqual(A.kartuNetworkRequests.map((r) => r.url), []));
check("B exactly 1 network request reaches kartu-1: bundle.tpb", () => assert.deepEqual(B.kartuNetworkRequests.map((r) => new URL(r.url).pathname), [`/c/${C1.card_id}/bundle.tpb`]));
check("D' the mirror's sponsor-built file is byte-equal to Tempel's expansion today", () => assert.equal(mirrorText, expected));

const evidence = { ran_at: new Date().toISOString(), base: BASE, mirror: C1.mirror, model: "scripted via Playwright route at the Otari URL (no request reached Otari)", checks, scenarios: [A, B].map(({ pinned, ...rest }) => rest) };
writeFileSync(join(ROOT, "evidence/pin-requests.json"), `${JSON.stringify(evidence, null, 2)}\n`);
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.id}${c.detail ? `  — ${c.detail}` : ""}`);
process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
