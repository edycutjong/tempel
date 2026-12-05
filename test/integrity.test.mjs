// Stage-1 integrity: the sponsor runtime is byte-identical to the pinned upstream commit,
// the browser's copy of paper-peer equals its source, and the sponsor's own conformance
// check passes on the published network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

test("site/runtime is byte-identical to the sponsor runtime lock (ffae6f2)", () => {
  const lock = readFileSync(join(ROOT, "site/runtime.lock"), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
  assert.ok(lock.length >= 35);
  const files = walk(join(ROOT, "site/runtime")).map((p) => relative(join(ROOT, "site/runtime"), p)).sort();
  assert.deepEqual(files, lock.map((l) => l.split("  ")[1]).sort(), "no file added or removed");
  for (const line of lock) {
    const [hash, file] = line.split("  ");
    assert.equal(sha(join(ROOT, "site/runtime", file)), hash, file);
  }
});

test("site/vendor/paper-peer equals packages/paper-peer/src (run npm run sync:vendor)", () => {
  const src = join(ROOT, "packages/paper-peer/src");
  for (const f of readdirSync(src)) assert.equal(sha(join(ROOT, "site/vendor/paper-peer", f)), sha(join(src, f)), f);
  assert.deepEqual(readdirSync(join(ROOT, "site/vendor/paper-peer")).sort(), readdirSync(src).sort());
});

test("sponsor build_network.mjs --check: pasar network conforms (0 errors)", () => {
  const out = execFileSync(process.execPath, [join(ROOT, "vendor/agentify-website/scripts/build_network.mjs"), join(ROOT, "site/pasar.hocon"), "--manifest", join(ROOT, "site/agent-manifest.json"), "--runtime", join(ROOT, "site/runtime"), "--check"], { encoding: "utf8" });
  assert.match(out, /^OK/m);
  assert.doesNotMatch(out, /^ERROR/m);
  // The only warning we keep, on purpose: link slots are bound by Tempel's card resolver, never by a typed URL.
  const warnings = out.split("\n").filter((l) => l.startsWith("WARNING"));
  assert.deepEqual(warnings.map((w) => w.slice(0, 40)), ["WARNING: link_slots makes the chat ask t"]);
});

test("links.json leaves every lapak slot unbound (a bound slot would skip onLinkRequired)", () => {
  const links = JSON.parse(readFileSync(join(ROOT, "site/links.json"), "utf8"));
  assert.deepEqual(links, { version: 1, networks: { pasar: {} } });
});

test("no published file carries a private key", () => {
  for (const p of walk(join(ROOT, "site")).concat(walk(join(ROOT, "mirrors")))) {
    if (!/\.(json|js|html|hocon)$/.test(p)) continue;
    const t = readFileSync(p, "utf8");
    assert.doesNotMatch(t, /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/, `${p} looks like a private JWK`);
    assert.doesNotMatch(t, /PRIVATE KEY/, p);
  }
});
