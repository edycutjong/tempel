// Golden: Tempel's own expansion of a verified bundle must equal what the SPONSOR's
// build_network.mjs produces from the HOCON rendered from the same granted fields, and the
// sponsor checks must pass (0 errors) for every demo seller × caps mask.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expandBundle, renderLapakHocon, CAPS } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT } from "../scripts/demo-sellers.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = join(ROOT, "vendor/agentify-website/scripts/build_network.mjs");
const RUNTIME = join(ROOT, "site/runtime");

const MASKS = [0, CAPS.offer, CAPS.hours, CAPS.order_wa, CAPS.location, CAPS.preorder, 15, 31];

function sponsorBuild(bundle, caps) {
  const dir = mkdtempSync(join(tmpdir(), "tempel-golden-"));
  try {
    const { files } = expandBundle(bundle, caps, { iat: DEMO_IAT });
    writeFileSync(join(dir, "lapak.hocon"), renderLapakHocon(bundle, caps, DEMO_IAT));
    writeFileSync(join(dir, "agent-manifest.json"), files["agent-manifest.json"]);
    const out = execFileSync(process.execPath, [BUILD, join(dir, "lapak.hocon"), "--manifest", join(dir, "agent-manifest.json"), "--runtime", RUNTIME], { encoding: "utf8" });
    const check = execFileSync(process.execPath, [BUILD, join(dir, "lapak.hocon"), "--manifest", join(dir, "agent-manifest.json"), "--runtime", RUNTIME, "--check"], { encoding: "utf8" });
    return { network: JSON.parse(readFileSync(join(dir, "lapak.network.json"), "utf8")), out, check };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [label, seller] of Object.entries(DEMO_SELLERS)) {
  for (const caps of MASKS) {
    test(`expandBundle(${label}, caps=${caps}) deep-equals sponsor build_network.mjs output`, () => {
      const ours = expandBundle(seller.bundle, caps, { iat: DEMO_IAT });
      const theirs = sponsorBuild(seller.bundle, caps);
      assert.deepEqual(ours.network, theirs.network);
      assert.match(theirs.check, /^OK/m);
      assert.doesNotMatch(theirs.check, /^ERROR/m);
    });
  }
}

test("caps bind the speaking agent: ungranted fields never reach the expanded files", () => {
  const b = DEMO_SELLERS.C1.bundle;
  const none = JSON.stringify(expandBundle(b, 0, { iat: DEMO_IAT }).files);
  assert.ok(!none.includes(b.w), "no WhatsApp number without order_wa");
  assert.ok(!none.includes("12000") && !none.includes("Nasi uduk biasa"), "no menu without offer");
  assert.ok(!none.includes("06:00"), "no hours without hours");
  assert.ok(!none.includes("musala"), "no location without location");
  const all = JSON.stringify(expandBundle(b, 31, { iat: DEMO_IAT }).files);
  for (const s of ["12000", "06:00", "musala", "pre-orders"]) assert.ok(all.includes(s), s);
  assert.ok(!all.includes(b.w), "the WhatsApp number never enters a model-facing file, whatever the caps");
});
