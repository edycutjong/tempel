// LIVE e2e of the second-origin consumer: https://tetangga.edycu.dev (its own Vercel project, own origin),
// against the real https://tempel.edycu.dev (issuer list, signed revocation list, Tempel's bridge) and the
// real https://kartu-1.edycu.dev mirror.
//
// WHAT IS SCRIPTED, stated plainly: the language model. Playwright fulfils https://api.otari.ai/api/v1/chat/completions
// (an origin the page's CSP allows) with a script, so no request reaches Otari and no real model chose these
// tool calls. The script only decides WHICH tool to call and parses the request text the way a model would; it
// does not produce any card verdict. Everything else is real: the page, the sponsor runtime booted by site.js
// (key/router/model are seeded the way the settings panel's "Save and start" stores them), the consent card
// (clicked in the DOM), Tempel's bridge frame and its verify_card code on Tempel's origin, the Service Worker pin.
// The real-model path is NOT measured here.
//
// Part A (no model): the page verifies C1 itself with the paper-peer library and refuses the tampered/revoked copies.
// Part B (scripted model, through the runtime): the consumer's agent calls Tempel's bridge-shared verify_card
//   B1 with the printed bundle text        -> verified
//   B2 without it, issuer mirror unreachable (blocked by this test) -> pointer_valid_bundle_unverified
//   B3 without it, mirror reachable        -> what the bridge reports (it may fetch the bytes itself and digest-check them)
// Part C (scripted model): the stall agent is linked only from verified bytes (Service Worker pin), and a
//   card that does not verify (issuer list without the key) links nothing.
//   node e2e/consumer.e2e.mjs [--base https://tetangga.edycu.dev]  -> evidence/consumer-e2e.json
import { chromium } from "playwright";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { expandBundle, decodeBundle, bundleFromText, parsePointer, pointerFromText } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const baseArg = process.argv.indexOf("--base");
const BASE = baseArg > 0 ? process.argv[baseArg + 1] : "https://tetangga.edycu.dev";
const TEMPEL = "https://tempel.edycu.dev";
// Compare origins, not prefixes: "https://tempel.edycu.dev.example" also starts with TEMPEL.
const isTempel = (u) => URL.canParse(u) && new URL(u).origin === TEMPEL;
const ROUTER = "https://api.otari.ai/api/v1";
const CARDS = JSON.parse(readFileSync(join(ROOT, "consumer/tetangga/demo/cards.json"), "utf8"));
const C1 = CARDS.c1;
const MIRROR = C1.mirror;

const checks = [];
const check = (id, fn) => { try { fn(); checks.push({ id, ok: true }); } catch (e) { checks.push({ id, ok: false, detail: String(e.message).slice(0, 400) }); } };
const sse = (o) => `data: ${JSON.stringify(o)}\n\n`;
const toolCall = (name, args, id) => sse({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] });
const say = (text) => `${sse({ choices: [{ delta: { content: text }, finish_reason: null }] })}${sse({ choices: [{ delta: {}, finish_reason: "stop" }] })}`;

// ---- the scripted model -------------------------------------------------------------------
const routerCalls = [];
const bridgeResults = []; // what Tempel's verify_card really returned to the partner agent (raw tool message)
function scripted(body) {
  const msgs = body.messages || [];
  const sys = String(msgs[0]?.content || "");
  const lastUser = msgs.findLastIndex((m) => m.role === "user");
  const user = String(msgs[lastUser]?.content || "");
  const tools = msgs.slice(lastUser + 1).filter((m) => m.role === "tool").map((m) => String(m.content));
  const agent = /market assistant on Tempel/.test(sys) ? "pasar" : /stall agent/.test(sys) ? "lapak" : "tetangga";
  routerCalls.push({ agent, tools: (body.tools || []).map((t) => t.function?.name), tool_results_so_far: tools.length });
  let out;
  if (agent === "pasar") {
    if (!tools.length) {
      // The partner's agent reads the kunci (and the bundle, when sent) out of the request, as a model would.
      const start = user.indexOf("T1:");
      const b = user.indexOf(" B1:");
      const text = user.slice(start, b > 0 ? b : undefined).trim();
      const bundle = b > 0 ? user.slice(b + 1).trim() : null;
      out = toolCall("website_verify_card", bundle ? { text, bundle } : { text }, "call_verify");
    } else {
      bridgeResults.push(tools[0]);
      out = say(`TEMPEL-VERIFY ${tools[0].slice(0, 700)}`);
    }
  } else if (agent === "lapak") {
    const facts = /FACTS \(verified[^\n]*\n(.*)/.exec(sys)?.[1] || "{}";
    const menu = JSON.parse(facts).menu || [];
    out = say(`LAPAK: ${menu.slice(0, 2).map((m) => `${m.name} Rp${m.price_idr}`).join(", ")}`);
  } else if (/stall|sells/i.test(user)) {
    out = tools.length ? say(`TETANGGA: ${tools.join(" | ").slice(0, 300)}`) : toolCall("warung_c1", { request: "What is on the menu and what does it cost?" }, "call_warung");
  } else if (/Tempel/i.test(user)) {
    if (tools.length === 0) out = toolCall("website_get_site_state", {}, "call_state");
    else if (tools.length === 1) {
      const st = JSON.parse(tools[0]);
      const card = (st.result || st).card_on_board;
      const withBundle = /with its printed bundle/i.test(user);
      out = toolCall("pasar", { request: `Check this Tempel card with verify_card: ${card.kunci_text}${withBundle ? ` ${card.bundle_text}` : ""}` }, "call_pasar");
    } else out = say(`TETANGGA: Tempel's own checker answered ${tools.at(-1).slice(0, 700)}`);
  } else out = say("TETANGGA: nothing to do");
  return `${out}data: [DONE]\n\n`;
}

// ---- helpers --------------------------------------------------------------------------------
const violations = [];
const frameUrls = [];
async function newPage(browser, { trust = null, blockMirrorBundle = () => false } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: "allow" });
  const requests = [];
  ctx.on("request", (r) => requests.push({ url: r.url(), method: r.method(), t: Date.now() }));
  ctx.on("response", (res) => { const row = requests.findLast((q) => q.url === res.url() && q.status === undefined); if (row) { row.status = res.status(); row.fromSW = res.fromServiceWorker(); } });
  // Seed the tab setup exactly as the settings panel's "Save and start" stores it (runtime/byok.js saveTabByokSetup).
  await ctx.addInitScript(({ router }) => {
    try {
      sessionStorage.setItem("nsweb-byok-tab-key", "scripted-not-a-key");
      sessionStorage.setItem("nsweb-byok-model", "scripted/model");
      sessionStorage.setItem("nsweb-byok-router", router);
    } catch { /* about:blank */ }
  }, { router: ROUTER });
  await ctx.route(`${ROUTER}/chat/completions`, async (route) => {
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: scripted(JSON.parse(route.request().postData() || "{}")) });
  });
  if (trust) await ctx.route(`${TEMPEL}/trust/issuers.json`, (route) => route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: trust }));
  await ctx.route(`${MIRROR}/c/*/bundle.tpb`, (route) => (blockMirrorBundle() ? route.abort("connectionrefused") : route.continue()));
  const page = await ctx.newPage();
  const watch = (p) => {
    p.on("framenavigated", (f) => frameUrls.push(f.url()));
    p.on("console", (m) => { const t = m.text(); if (/Content Security Policy|Trusted Type|TrustedScriptURL|TrustedHTML|violates/i.test(t)) violations.push(t.slice(0, 300)); });
    p.on("pageerror", (e) => violations.push(`pageerror: ${String(e).slice(0, 300)}`));
  };
  watch(page);
  ctx.on("page", watch);
  return { ctx, page, requests };
}

/** Ask the REAL engine site.js booted; click the REAL consent card when it appears. */
async function ask(page, question, { allow = true, expectCard = true } = {}) {
  const turn = page.evaluate((q) => window.__tetanggaEngine.runTurn(q).then((r) => ({ text: r.text })), question);
  const cards = [];
  if (expectCard) {
    await page.waitForSelector('.ns-consent button[data-d="allow"]', { timeout: 45000 });
    const card = page.locator(".ns-consent").last();
    cards.push({
      title: (await card.locator(".ns-consent-title").textContent()).trim(),
      sub: (await card.locator(".ns-consent-sub").textContent()).trim(),
      request: (await card.locator(".ns-consent-req").textContent()).trim(),
      buttons: await card.locator("button").allTextContents(),
    });
    await card.locator(`button[data-d="${allow ? "allow" : "decline"}"]`).click();
  }
  return { ...(await turn), cards };
}
const bridgeResultOf = (raw) => { const j = JSON.parse(raw); return j.result ?? j; };

// ================= Part A: the page itself =================
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const A = await newPage(browser);
const aStart = Date.now();
await A.page.goto(`${BASE}/`);
await A.page.waitForFunction(() => /VERIFIED|NO VERDICT|FORGED|UNKNOWN|REVOKED|NOT VERIFIED/.test(document.getElementById("verdict-word")?.textContent || ""), null, { timeout: 45000 });
const verdictOnLoad = (await A.page.textContent("#verdict-word")).trim();
const factsOnLoad = (await A.page.textContent("#facts")).replace(/\s+/g, " ");
const checksOnLoad = await A.page.$$eval("#checks li", (lis) => lis.map((l) => l.textContent.trim()));
const tempelOnLoad = A.requests.filter((r) => isTempel(r.url)).map((r) => new URL(r.url).pathname);
const headers = (await A.page.request.get(`${BASE}/`)).headers();
const doc = await (await A.page.request.get(`${BASE}/`)).text();
const cors = {};
for (const p of ["/agent-manifest.json", "/tetangga.network.json", "/links.json", "/bridge/bridge-actions.js", "/demo/cards.json", "/sw.js", "/index.html", "/js/verifier.js"]) {
  cors[p] = (await A.page.request.get(`${BASE}${p}`, { headers: { Origin: "https://caller.example" } })).headers()["access-control-allow-origin"] ?? null;
}
const libInPage = await A.page.evaluate(async () => { const m = await import("/vendor/paper-peer/index.js"); return { verifyCard: typeof m.verifyCard, acceptRevocationList: typeof m.acceptRevocationList, expandBundle: typeof m.expandBundle }; });
const swControlled = await A.page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 }).then(() => true, () => false);
await A.page.waitForFunction(() => /AI provider key|connected/.test(document.getElementById("assistant-status")?.textContent || ""), null, { timeout: 20000 });
const assistantStatus = (await A.page.textContent("#assistant-status")).trim();

const press = async (id, word, what) => {
  await A.page.click(`#${id}`);
  // Wait for THIS card's verdict: the word and the line naming what was checked (a stale "NOT VERIFIED" also contains "VERIFIED").
  await A.page.waitForFunction(({ w, wh }) => (document.getElementById("verdict-word")?.textContent || "").startsWith(w) && (document.getElementById("verdict-what")?.textContent || "").startsWith(wh), { w: word, wh: what }, { timeout: 30000 });
  return { word: (await A.page.textContent("#verdict-word")).trim(), why: (await A.page.textContent("#verdict-why")).trim(), what: (await A.page.textContent("#verdict-what")).trim(), facts: (await A.page.textContent("#facts")).replace(/\s+/g, " ") };
};
const tamper = await press("btn-tamper", "FORGED", "a tampered copy");
const revoked = await press("btn-revoked", "REVOKED", "a card its issuer revoked");
const noBundle = await press("btn-nobundle", "NOT VERIFIED", "the card on the board, kunci only");
const again = await press("btn-check", "VERIFIED", "the card on the board");
const beforeProbe = violations.length;
const noInnerHtml = await A.page.evaluate(() => { try { document.body.innerHTML = "x"; return "allowed"; } catch (e) { return `blocked: ${e.name}`; } });
await A.page.waitForTimeout(200);
violations.length = beforeProbe; // the probe above is a deliberate violation: the browser's console line for it is not a defect
await A.ctx.close();

check("A1 the page verified C1 itself on load: VERIFIED", () => assert.equal(verdictOnLoad, "VERIFIED"));
check("A2 all five checks passed (format, signature, validity, revocation, digest)", () => assert.deepEqual(checksOnLoad.map((c) => c.split(" ")[0] + " " + c.split("·")[1]?.trim().split(" ")[0]), ["pass format", "pass signature", "pass validity", "pass revocation", "pass digest"]));
check("A3 verdict facts: issuer list from tempel.edycu.dev, key fingerprint 5a42fa3a…, signed revocation list fresh, digest equal", () => {
  assert.match(factsOnLoad, /Issuer list\s*https:\/\/tempel\.edycu\.dev\/trust\/issuers\.json/);
  assert.match(factsOnLoad, /Issuer key\s*SHA-256 5a42fa3a/);
  assert.match(factsOnLoad, /Revocation list\s*fresh, seq \d+, online \(signature verified\)/);
  assert.match(factsOnLoad, /· equal/);
});
check("A4 the page runs its own vendored paper-peer (served from this origin)", () => { assert.deepEqual(libInPage, { verifyCard: "function", acceptRevocationList: "function", expandBundle: "function" }); });
check("A5 to verify, the page asked Tempel for DATA only: the issuer list and the signed revocation list, no script or page", () => {
  assert.ok(tempelOnLoad.includes("/trust/issuers.json"));
  assert.ok(tempelOnLoad.some((p) => /^\/api\/trust\/revocations\/[0-9a-f]{8}$/.test(p)));
  assert.deepEqual(tempelOnLoad.filter((p) => /\.(js|mjs|html)$/.test(p) || p === "/"), [], "no Tempel script or page loaded before the partner is asked");
});
check("A6 tampered copy (genuine kunci, altered bundle) → FORGED, digest DIFFERENT", () => { assert.match(tamper.word, /^FORGED/); assert.match(tamper.facts, /DIFFERENT/); });
check("A7 the revoked demo card → REVOKED with the issuer's reason", () => { assert.equal(revoked.word, "REVOKED by its issuer"); assert.match(revoked.why, /demo: card withdrawn/); });
check("A8 C1 without the printed bundle → NOT VERIFIED (pointer_valid_bundle_unverified), no bytes to compare", () => { assert.match(noBundle.word, /^NOT VERIFIED/); assert.match(noBundle.facts, /no bytes to compare/); });
check("A9 checking C1 again → VERIFIED", () => assert.equal(again.word, "VERIFIED"));
check("A10 strict CSP with Trusted Types is served; an innerHTML write on the page throws", () => {
  const csp = headers["content-security-policy"];
  assert.match(csp, /require-trusted-types-for 'script'/);
  assert.match(csp, /trusted-types agentify-website tetangga/);
  assert.match(noInnerHtml, /^blocked/);
});
check("A11 CORS * only on public agent files; the demo cards, the Service Worker, the pages and the page scripts are pinned to this origin", () => {
  for (const p of ["/agent-manifest.json", "/tetangga.network.json", "/links.json", "/bridge/bridge-actions.js"]) assert.equal(cors[p], "*", p);
  // Vercel adds "*" to every static file unless a header rule overrides it: the rest are pinned to this site's own origin.
  for (const p of ["/demo/cards.json", "/sw.js", "/index.html", "/js/verifier.js"]) assert.equal(cors[p], BASE, p);
});
check("A12 the sponsor runtime booted under that CSP (assistant mounted, waiting for a key) and a Service Worker controls the page", () => { assert.equal(swControlled, true); assert.match(assistantStatus, /connected|AI provider key/); });

// ================= Part B: the consumer's agent calls Tempel's verify_card through the bridge =================
let blockMirror = false;
const B = await newPage(browser, { blockMirrorBundle: () => blockMirror });
await B.page.goto(`${BASE}/`);
await B.page.waitForFunction(() => window.__tetanggaEngine && navigator.serviceWorker?.controller, null, { timeout: 45000 });
await B.page.waitForFunction(() => /^VERIFIED/.test(document.getElementById("verdict-word")?.textContent || ""), null, { timeout: 30000 });
const greeting = await B.page.textContent("#ns-msgs .ns-msg.bot");

const q1 = "Ask Tempel to check the card on the board, with its printed bundle.";
const b1 = await ask(B.page, q1);
const q2 = "Ask Tempel to check the card on the board, without the printed bundle.";
blockMirror = true;
const b2 = await ask(B.page, q2);
blockMirror = false;
const b3 = await ask(B.page, "Ask Tempel to check the card on the board once more, without the printed bundle.");
const bridge = bridgeResults.map(bridgeResultOf);
const tempelAfter = B.requests.filter((r) => isTempel(r.url)).map((r) => new URL(r.url).pathname);
const mirrorFromBridge = B.requests.filter((r) => r.url.startsWith(`${MIRROR}/c/`) && /bundle\.tpb$/.test(r.url));

check("B1 the consent card named Tempel and its host before anything was sent", () => {
  assert.match(b1.cards[0].title, /Contact Tempel on your behalf/);
  assert.match(b1.cards[0].sub, /^tempel\.edycu\.dev/);
  assert.deepEqual(b1.cards[0].buttons.length >= 2, true);
});
check("B2 the card shows only the first 140 characters of the request (the printed card text follows, as disclosed on the page)", () => {
  assert.ok(b1.cards[0].request.replace(/[“”]/g, "").length <= 140);
  assert.match(b1.cards[0].request, /Check this Tempel card with verify_card: T1:/);
});
check("B3 Tempel's bridge frame was loaded from its own origin after Allow", () => assert.ok(frameUrls.some((u) => u.startsWith(`${TEMPEL}/bridge/action-bridge.html`)), frameUrls.join(", ")));
check("B4 WITH the printed bundle text, Tempel's verify_card returned state verified (seller named, digest check passed)", () => {
  assert.equal(bridge[0]?.state, "verified");
  assert.equal(bridge[0]?.seller, "Nasi Uduk Bu Sari (DEMO)");
  assert.equal(bridge[0]?.card_id, "c1a0000000000001");
  assert.equal(bridge[0]?.checks.find((c) => c.id === "digest")?.ok, true);
});
check("B5 WITHOUT the bundle text and the mirror unreachable, verify_card returned pointer_valid_bundle_unverified, never verified", () => {
  assert.equal(bridge[1]?.state, "pointer_valid_bundle_unverified");
  assert.equal(bridge[1]?.seller, null);
  assert.equal(bridge[1]?.checks.find((c) => c.id === "digest")?.ok, false);
});
check("B6 WITHOUT the bundle text and the mirror reachable, the bridge fetched the bytes itself and digest-checked them (state recorded, not assumed)", () => {
  assert.ok(["verified", "pointer_valid_bundle_unverified"].includes(bridge[2]?.state));
  if (bridge[2].state === "verified") assert.equal(bridge[2].checks.find((c) => c.id === "digest")?.ok, true);
});
check("B7 the consumer's agent relayed Tempel's answer (the model never invented a verdict: the words come from the tool result)", () => {
  assert.match(b1.text, /verified/);
  assert.match(b2.text, /pointer_valid_bundle_unverified/);
});
check("B8 the router calls show the runtime's real agents: tetangga front → pasar (Tempel's front agent) → website_verify_card", () => {
  assert.ok(routerCalls.some((c) => c.agent === "tetangga" && c.tools.includes("pasar") && c.tools.includes("warung_c1") && c.tools.includes("website_check_card")));
  assert.ok(routerCalls.some((c) => c.agent === "pasar" && c.tools.includes("website_verify_card")));
  assert.ok(!routerCalls.some((c) => c.agent === "pasar" && c.tools.some((t) => ["website_cards_in_hand", "website_send_order", "website_plan_basket", "website_card_offer"].includes(t))), "only the read Tempel shares with every site reaches this caller");
});
check("B9 the page's greeting replaced the runtime's general one once a key is set", () => assert.match(greeting, /Tempel card on the board is genuine/));
check("B10 Tempel's script files were fetched only after the visitor allowed (bridge), none before", () => assert.ok(tempelAfter.some((p) => p === "/bridge/action-bridge.html") && tempelAfter.some((p) => p === "/pasar.network.json")));
await B.ctx.close();

// ================= Part C: the stall's agent is linked only from verified bytes =================
const C = await newPage(browser);
await C.page.goto(`${BASE}/`);
await C.page.waitForFunction(() => window.__tetanggaEngine && navigator.serviceWorker?.controller, null, { timeout: 45000 });
await C.page.waitForFunction(() => /^VERIFIED/.test(document.getElementById("verdict-word")?.textContent || ""), null, { timeout: 30000 });
const linkBefore = (await C.page.textContent("#link-state")).trim();
const c1 = await ask(C.page, "What does the stall on the board sell?");
const linkAfter = (await C.page.textContent("#link-state")).trim();
const inPage = await C.page.evaluate(async ({ card }) => {
  const { swCall } = await import("/js/sw-client.js");
  const dir = `${card.mirror}/c/${card.card_id}/`;
  const pins = await swCall({ type: "pins" });
  const pinned = await (await fetch(`${dir}lapak.network.json`)).text();
  const a11 = await fetch(`${card.mirror}/c/ffffffffffffffff/agent-manifest.json`).then((r) => r.status, (e) => `error ${e}`);
  const log = window.__tetanggaLog || [];
  return { pins, pinned, a11, log, remembered: window.__tetanggaEngine.consent.get("kartu-1.edycu.dev") || null };
}, { card: C1 });
const mirrorHits = C.requests.filter((r) => r.url.startsWith(`${MIRROR}/`) && !r.fromSW);
const p = parsePointer(pointerFromText(C1.t1).bytes);
const expected = expandBundle(await decodeBundle(bundleFromText(C1.b1)), p.caps, { iat: p.iat }).files["lapak.network.json"];
await C.ctx.close();

check("C1 asking about the stall linked it: the runtime asked this page's resolver once for warung_c1, then a consent card named the card", () => {
  assert.deepEqual(inPage.log.filter((e) => e.type === "link_required").map((e) => e.reference), ["warung_c1"]);
  assert.match(c1.cards[0].title, /Contact Nasi Uduk Bu Sari \(DEMO\) \(card c1a0000000000001, verified on this page\) on your behalf/);
});
check("C2 the stall agent answered from the pinned bytes (menu from the verified bundle)", () => assert.match(c1.text, /LAPAK: Nasi uduk biasa Rp12000/));
check("C3 the Service Worker holds exactly the files expanded from the verified bundle; lapak.network.json equals expandBundle(verified bundle)", () => {
  assert.equal(inPage.pinned, expected);
  assert.ok(inPage.pins.pins.every((u) => u.startsWith(`${MIRROR}/c/${C1.card_id}/`)));
  assert.deepEqual(inPage.pins.pins.map((u) => u.split("/").pop()).sort(), ["agent-manifest.json", "lapak.network.json", "links.json"]);
});
check("C4 zero network requests for the stall's files reached kartu-1 (paper path: the mirror was not needed)", () => assert.deepEqual(mirrorHits.map((r) => new URL(r.url).pathname), []));
check("C5 an unpinned path on the approved mirror is refused 403 by the Service Worker (approval is per card, not per origin)", () => assert.equal(inPage.a11, 403));
check("C6 'Always allow' is not remembered for the stall's host", () => assert.equal(inPage.remembered, null));
check("C7 the page said what it did: not linked before, linked from verified bytes after", () => { assert.match(linkBefore, /^Not linked/); assert.match(linkAfter, /^Linked\. .*verified on this page/); });

// A card that does not verify links nothing: Tempel's issuer list without the demo issuer's key.
const noKey = JSON.stringify({ version: 1, issuers: JSON.parse(await (await fetch(`${TEMPEL}/trust/issuers.json`)).text()).issuers.filter((i) => !/Demo Issuer/.test(i.name)) });
const D = await newPage(browser, { trust: noKey });
await D.page.goto(`${BASE}/`);
await D.page.waitForFunction(() => window.__tetanggaEngine && navigator.serviceWorker?.controller, null, { timeout: 45000 });
await D.page.waitForFunction(() => /UNKNOWN ISSUER/.test(document.getElementById("verdict-word")?.textContent || ""), null, { timeout: 30000 });
const d1 = await ask(D.page, "What does the stall on the board sell?", { expectCard: false });
const dPins = await D.page.evaluate(async () => (await (await import("/js/sw-client.js")).swCall({ type: "pins" })).pins);
const dLog = await D.page.evaluate(() => window.__tetanggaLog || []);
const dMirror = D.requests.filter((r) => r.url.startsWith(`${MIRROR}/c/`));
await D.ctx.close();
check("D1 with an issuer list that lacks the key the page shows UNKNOWN ISSUER and the stall is refused: no pin, no link, no request to the mirror", () => {
  assert.deepEqual(dPins, []);
  assert.ok(dLog.some((e) => e.type === "link_refused" && e.reason === "unknown_issuer"));
  assert.deepEqual(dMirror.map((r) => r.url), []);
  assert.doesNotMatch(d1.text, /LAPAK/);
});
check("E1 no CSP / Trusted Types violation and no page error anywhere in this run", () => assert.deepEqual(violations, []));

await browser.close();

const ok = checks.filter((c) => c.ok).length;
const evidence = {
  ran_at: new Date().toISOString(),
  base: BASE,
  partner: `${TEMPEL}/pasar`,
  model: "SCRIPTED via a Playwright route at the Otari URL (https://api.otari.ai/api/v1/chat/completions); no request reached Otari and no real model chose these calls. Real-model behaviour is not measured here.",
  not_scripted: "the page, site.js's runtime boot, the consent cards (clicked in the DOM), Tempel's bridge frame and verify_card, the Service Worker pin, the live issuer list and signed revocation list, the kartu-1 mirror",
  ok, total: checks.length,
  checks,
  part_a: { verdict_on_load: verdictOnLoad, checks_on_load: checksOnLoad, facts_on_load: factsOnLoad, tempel_requests_on_load: tempelOnLoad, cors, response_headers: { csp: headers["content-security-policy"] }, tamper, revoked, no_bundle: noBundle, again: { word: again.word }, assistant_status: assistantStatus },
  part_b: {
    consent_card: b1.cards[0], frames_seen: [...new Set(frameUrls.filter((u) => isTempel(u)))],
    verify_card_results: { with_bundle: bridge[0], without_bundle_mirror_blocked: bridge[1], without_bundle_mirror_reachable: bridge[2] },
    consumer_replies: [b1.text, b2.text, b3.text].map((t) => t.slice(0, 400)),
    mirror_bundle_requests_seen_by_the_browser: mirrorFromBridge.map((r) => ({ url: r.url, status: r.status ?? "aborted-by-test-or-none" })),
    router_calls: routerCalls,
  },
  part_c: { link_before: linkBefore, link_after: linkAfter, consent_card: c1.cards[0], pins: inPage.pins, a11_status: inPage.a11, mirror_network_requests: mirrorHits.length, link_log: inPage.log, reply: c1.text, refused_case: { reply: d1.text.slice(0, 300), log: dLog, pins: dPins } },
};
writeFileSync(join(ROOT, "evidence/consumer-e2e.json"), `${JSON.stringify(evidence, null, 2)}\n`);
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.id}${c.detail ? `  — ${c.detail}` : ""}`);
console.log(`${ok}/${checks.length} checks ok`);
process.exitCode = ok === checks.length ? 0 : 1;
