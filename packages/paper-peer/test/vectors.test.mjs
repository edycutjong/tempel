// docs/SPEC.md §8 test vectors: every vector reaches its expected state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCard, pointerFromText, bundleFromText, acceptRevocationList, fromB64 } from "../src/index.js";

const V = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "vectors.json"), "utf8"));
const issuers = V.trust.issuers.map((i) => ({ kid: i.kid, name: i.name, class: "pinned", spki: fromB64(i.spki_b64), min_seq: i.min_seq }));

test("SPEC test vectors (3 valid, 8 invalid)", async () => {
  assert.equal(V.vectors.filter((v) => v.expect === "verified").length, 3);
  assert.equal(V.vectors.filter((v) => v.expect !== "verified").length, 8);
  for (const v of V.vectors) {
    let bytes;
    try { bytes = pointerFromText(v.kunci).bytes; } catch { assert.equal(v.expect, "forged", v.id); continue; }
    const r = await verifyCard(bytes, {
      issuers, now: V.now, bundleBytes: v.bundle ? bundleFromText(v.bundle) : null,
      revocationFor: async (kidHex, issuer) => {
        const list = V.revocation_lists.find((l) => l.kid === kidHex);
        const a = await acceptRevocationList(list, { spki: issuer.spki, kidHex, minSeq: issuer.min_seq, now: V.now * 1000 });
        return { status: a.status, list: a.list, source: "vector" };
      },
    });
    assert.equal(r.state, v.expect, `${v.id}: ${v.note}`);
  }
});
