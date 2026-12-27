// Creates the builder-operated issuer keys ONCE, outside the tree (~/.config/tempel/), and
// writes the public halves into site/trust/issuers.json. Never overwrites an existing key.
//   node scripts/issuer-keys.mjs [--min-seq-demo N] [--min-seq-pilot N]
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { generateIssuerKey, exportSpki, exportPrivateJwk, kidOf, hex, b64 } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(homedir(), ".config/tempel");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
// min_seq = the live list seq at this deploy (anti-rollback floor for first-time clients); raise, never lower.

const ISSUERS = [
  { file: "demo-issuer.jwk", name: "Tempel Demo Issuer (operated by the builder)", mirrors: ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev", "https://kartu-2.edycu.dev", "https://kartu-3.edycu.dev"], scope_note: "Fictional DEMO sellers", minSeq: arg("--min-seq-demo", 2) },
  { file: "pilot-issuer.jwk", name: "Tempel Pilot Issuer (operated by the builder)", mirrors: ["https://kartu.edycu.dev"], scope_note: "Planned pilot for real sellers who consent; no seller recruited as of 2026-12-27", minSeq: arg("--min-seq-pilot", 1) },
];

async function spkiFromJwk(jwk) {
  const { x, y, crv, kty } = jwk;
  const pub = await crypto.subtle.importKey("jwk", { x, y, crv, kty }, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  return exportSpki(pub);
}

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const out = { version: 1, issuers: [] };
for (const iss of ISSUERS) {
  const path = join(DIR, iss.file);
  let jwk;
  if (existsSync(path)) {
    jwk = JSON.parse(readFileSync(path, "utf8"));
  } else {
    const keys = await generateIssuerKey({ extractable: true });
    jwk = await exportPrivateJwk(keys.privateKey);
    writeFileSync(path, JSON.stringify(jwk), { mode: 0o600 });
    chmodSync(path, 0o600);
    console.log(`created ${path}`);
  }
  const spki = await spkiFromJwk(jwk);
  const kid = hex(await kidOf(spki));
  out.issuers.push({ kid, name: iss.name, spki_b64: b64(spki), mirrors: iss.mirrors, revocation_url: `https://tempel.edycu.dev/api/trust/revocations/${kid}`, min_seq: iss.minSeq, scope_note: iss.scope_note });
}
writeFileSync(join(ROOT, "site/trust/issuers.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(out.issuers.map((i) => `${i.kid}  ${i.name}`).join("\n"));
