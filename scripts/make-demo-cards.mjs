// Issues the DEMO cards C1-C3 with the demo issuer key (~/.config/tempel/demo-issuer.jwk,
// never in the tree) and builds each issuer-hosted mirror folder with the SPONSOR's
// build_network.mjs from the HOCON template v1 renders. Outputs:
//   site/judge/cards/<C>.json            kunci URL, T1 text, B1 text, card id (public: printed on the card)
//   mirrors/kartu-<n>/c/<id>/             bundle.tpb + agent-manifest.json + lapak.network.json + links.json
//                                         + agent-mcp.json + .well-known/ (written by build_network.mjs)
// ECDSA signatures are randomized, so a re-issue changes the printed QR. Existing cards are kept
// unless --force is given.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { importPrivateJwk, issueCard, expandBundle, renderLapakHocon, fromB64, pointerFromText, bundleFromText, parsePointer } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "./demo-sellers.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const force = process.argv.includes("--force");
const trust = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
const demo = trust.issuers.find((i) => i.name.startsWith("Tempel Demo Issuer"));
const jwk = JSON.parse(readFileSync(join(homedir(), ".config/tempel/demo-issuer.jwk"), "utf8"));
const privateKey = await importPrivateJwk(jwk);
const spki = fromB64(demo.spki_b64);

mkdirSync(join(ROOT, "site/judge/cards"), { recursive: true });
for (const [label, seller] of Object.entries(DEMO_SELLERS)) {
  const cardFile = join(ROOT, "site/judge/cards", `${label}.json`);
  let card;
  if (existsSync(cardFile) && !force) {
    card = JSON.parse(readFileSync(cardFile, "utf8"));
  } else {
    const issued = await issueCard({ privateKey, spki, bundle: seller.bundle, caps: seller.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: seller.cardId, mirrorIndex: seller.mirrorIndex });
    card = { label, card_id: issued.cardId, kid: issued.kid, seller: seller.bundle.n, kunci_url: issued.kunciUrl, t1: issued.t1, b1: issued.b1, issuer: demo.name, mirror: demo.mirrors[seller.mirrorIndex] };
    writeFileSync(cardFile, `${JSON.stringify(card, null, 2)}\n`);
  }
  // Mirror folder: the same signed bundle bytes + the sponsor-built expansion for other callers.
  const host = new URL(card.mirror).host.split(".")[0]; // kartu-1
  const dir = join(ROOT, "mirrors", host, "c", card.card_id);
  mkdirSync(dir, { recursive: true });
  const bundleBytes = bundleFromText(card.b1);
  writeFileSync(join(dir, "bundle.tpb"), bundleBytes);
  const p = parsePointer(pointerFromText(card.t1).bytes);
  const { files } = expandBundle(seller.bundle, p.caps, { iat: p.iat });
  writeFileSync(join(dir, "lapak.hocon"), renderLapakHocon(seller.bundle, p.caps, p.iat));
  writeFileSync(join(dir, "agent-manifest.json"), files["agent-manifest.json"]);
  writeFileSync(join(dir, "links.json"), files["links.json"]);
  const out = execFileSync(process.execPath, [join(ROOT, "vendor/agentify-website/scripts/build_network.mjs"), join(dir, "lapak.hocon"), "--manifest", join(dir, "agent-manifest.json"), "--runtime", join(ROOT, "site/runtime")], { encoding: "utf8" });
  const built = JSON.parse(readFileSync(join(dir, "lapak.network.json"), "utf8"));
  if (JSON.stringify(built) !== JSON.stringify(expandBundle(seller.bundle, p.caps, { iat: p.iat }).network)) throw new Error(`${label}: sponsor build differs from template v1`);
  console.log(`${label} ${card.card_id} → ${host}  ${card.kunci_url.length} chars  ${out.split("\n").find((l) => l.startsWith("OK")) || out}`);
}
