// Writes packages/paper-peer/test/vectors.json — the test vectors docs/SPEC.md cites: the demo deck
// (real demo-issuer signatures) + the published trust list + a snapshot of the live signed
// revocation list, and mutations derived from them. Deterministic from files in the repo.
//   node scripts/spec-vectors.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pointerFromText, pointerToText, base45Encode } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const card = (l) => JSON.parse(readFileSync(join(ROOT, "site/judge/cards", `${l}.json`), "utf8"));
const trust = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
const list = JSON.parse(readFileSync(join(ROOT, "test/fixtures/revocations/demo-live-seq5.json"), "utf8"));
const NOW = Date.UTC(2026, 11, 7, 3, 0) / 1000;
const flip = (text, byte, bit) => { const b = pointerFromText(text).bytes.slice(); b[byte] ^= 1 << bit; return pointerToText(b); };
const vectors = [
  { id: "V1", kunci: card("C1").kunci_url, bundle: card("C1").b1, expect: "verified", note: "C1 Nasi Uduk Bu Sari (DEMO), printed /K/ URL form" },
  { id: "V2", kunci: card("C2").t1, bundle: card("C2").b1, expect: "verified", note: "C2, T1: text form" },
  { id: "V3", kunci: card("C3").kunci_url.toLowerCase().replace("/k/", "/K/"), bundle: card("C3").b1, expect: "verified", note: "C3, lower-case scheme and host (a camera may lower-case them)" },
  { id: "X1", kunci: card("F1").kunci_url, bundle: card("F1").b1, expect: "unknown_issuer", note: "A1 sticker swap: unknown key, foreign printed host example.com" },
  { id: "X2", kunci: flip(card("C1").t1, 30, 0), bundle: card("C1").b1, expect: "forged", note: "A2 one bit flipped inside the signed digest" },
  { id: "X3", kunci: card("F2").kunci_url, bundle: card("F2").b1, expect: "forged", note: "A3 genuine kunci, bundle price edited" },
  { id: "X4", kunci: card("F3").kunci_url, bundle: card("F3").b1, expect: "expired", note: "A4 expired 2026-11-30" },
  { id: "X5", kunci: card("C4").kunci_url, bundle: card("C4").b1, expect: "revoked", note: "A5 revoked in the demo issuer's signed list (reason \"demo: card withdrawn\")" },
  { id: "X6", kunci: card("C1").kunci_url, bundle: null, expect: "pointer_valid_bundle_unverified", note: "A14 no bundle bytes: never verified" },
  { id: "X7", kunci: flip(card("C1").t1, 2, 3), bundle: card("C1").b1, expect: "unknown_issuer", note: "A2 bit flip inside the kid: no pinned issuer matches" },
  { id: "X8", kunci: `T1:${base45Encode(pointerFromText(card("C1").t1).bytes.slice(0, 119))}`, bundle: card("C1").b1, expect: "forged", note: "truncated pointer (119 bytes): format error" },
];
writeFileSync(join(ROOT, "packages/paper-peer/test/vectors.json"), `${JSON.stringify({ now: NOW, trust, revocation_lists: [list], vectors }, null, 2)}\n`);
console.log(`${vectors.length} vectors`);
