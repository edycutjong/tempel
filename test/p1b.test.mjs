// P1b invariants: the CLI's verdicts, vendored libraries match their lock, the /kartu bundle cap
// equals the decode-matrix result, the offline precache lists only files that exist.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "packages/paper-peer/bin/paper-peer.mjs");
const card = (l) => JSON.parse(readFileSync(join(ROOT, "site/judge/cards", `${l}.json`), "utf8"));
const run = (args) => spawnSync(process.execPath, [CLI, ...args, "--trust", join(ROOT, "site/trust/issuers.json"), "--revocations", join(ROOT, "test/fixtures/revocations/demo-live-seq5.json"), "--json"], { encoding: "utf8" });

test("CLI: C1 + bundle → verified (exit 0); kunci only → pointer_valid_bundle_unverified (A14); C4 → revoked; F2 → forged; F1 → unknown_issuer", () => {
  const c1 = run(["verify", card("C1").kunci_url, "--bundle", card("C1").b1]);
  assert.equal(c1.status, 0);
  assert.equal(JSON.parse(c1.stdout).state, "verified");
  assert.equal(JSON.parse(run(["verify", card("C1").t1]).stdout).state, "pointer_valid_bundle_unverified");
  const c4 = JSON.parse(run(["verify", card("C4").kunci_url, "--bundle", card("C4").b1]).stdout);
  assert.equal(c4.state, "revoked");
  assert.equal(c4.revocation.reason, "demo: card withdrawn");
  assert.equal(JSON.parse(run(["verify", card("F2").kunci_url, "--bundle", card("F2").b1]).stdout).state, "forged");
  const f1 = JSON.parse(run(["verify", card("F1").kunci_url, "--bundle", card("F1").b1]).stdout);
  assert.equal(f1.state, "unknown_issuer");
  assert.equal(f1.printed_host, "example.com");
});

test("vendored jsQR / qrcode / fonts match site/vendor/libs/LOCK.json", () => {
  const lock = JSON.parse(readFileSync(join(ROOT, "site/vendor/libs/LOCK.json"), "utf8"));
  assert.ok(Object.keys(lock.files).length >= 10);
  for (const [rel, hash] of Object.entries(lock.files)) {
    assert.equal(createHash("sha256").update(readFileSync(join(ROOT, "site", rel))).digest("hex"), hash, rel);
  }
});

test("/kartu bundle cap equals evidence/decode-matrix.json kartu_cap_bytes (simulation)", () => {
  const ev = JSON.parse(readFileSync(join(ROOT, "evidence/decode-matrix.json"), "utf8"));
  const src = readFileSync(join(ROOT, "site/js/kartu.js"), "utf8");
  const cap = Number(/MAX_BUNDLE_BYTES, (\d+)\)/.exec(src)[1]);
  assert.equal(cap, ev.kartu_cap_bytes);
  assert.match(ev.label, /SIMULATION/);
  for (const l of ["C1", "C2", "C3"]) assert.ok(Buffer.byteLength(readFileSync(join(ROOT, "site/judge/cards", `${l}.json`))) > 0 && card(l).b1.length > 0);
});

test("offline precache lists only existing files and is stamped into sw.js", () => {
  const pre = JSON.parse(readFileSync(join(ROOT, "site/precache.json"), "utf8"));
  for (const f of pre.files) if (!["/", "/kartu", "/judge"].includes(f)) assert.ok(existsSync(join(ROOT, "site", f)), f);
  for (const must of ["/index.html", "/js/page.js", "/js/qr.js", "/vendor/libs/jsqr.mjs", "/runtime/engine.js", "/trust/issuers.json", "/judge/cards/C1COPY.png", "/fonts/bowlby-one-latin-400-normal.woff2"]) assert.ok(pre.files.includes(must), must);
  assert.match(readFileSync(join(ROOT, "site/sw.js"), "utf8"), new RegExp(`PRECACHE_VERSION = "${pre.version}"`));
});

test("no innerHTML / outerHTML / insertAdjacentHTML / document.write in Tempel's own page code (Trusted Types)", () => {
  for (const f of ["site/js/page.js", "site/js/kartu.js", "site/js/qr.js", "site/js/sheet.js", "site/js/stamp.js", "site/js/market.js", "site/js/runtime-wiring.js", "site/site.js"]) {
    const src = readFileSync(join(ROOT, f), "utf8").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write/, f);
  }

});
