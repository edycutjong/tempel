// Second-origin consumer (consumer/tetangga): refreshes the two things it copies from this repo.
//   1. packages/paper-peer/src → consumer/tetangga/vendor/paper-peer   (the library it verifies with)
//   2. site/judge/cards/{C1,F2,C4}.json → consumer/tetangga/demo/cards.json   (the printed demo cards)
// The runtime is copied from vendor/agentify-website/runtime by hand and never edited.
// test/consumer.test.mjs fails if any copy drifts.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Which Tempel judge cards the board shows, under which name, and the fields it keeps.
export const CONSUMER_CARDS = { c1: "C1", c1_tampered: "F2", c4_revoked: "C4" };
export const CARD_FIELDS = ["label", "card_id", "seller", "kunci_url", "t1", "b1", "mirror", "expect", "note"];
export function consumerCards() {
  const out = {};
  for (const [name, label] of Object.entries(CONSUMER_CARDS)) {
    const full = JSON.parse(readFileSync(join(root, "site/judge/cards", `${label}.json`), "utf8"));
    out[name] = Object.fromEntries(CARD_FIELDS.map((k) => [k, full[k] ?? null]));
  }
  return out;
}
// Importing this file only reads (the drift test uses consumerCards()); running it writes.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dst = join(root, "consumer/tetangga/vendor/paper-peer");
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  cpSync(join(root, "packages/paper-peer/src"), dst, { recursive: true });
  console.log("synced packages/paper-peer/src → consumer/tetangga/vendor/paper-peer");
  writeFileSync(join(root, "consumer/tetangga/demo/cards.json"), `${JSON.stringify(consumerCards(), null, 2)}\n`);
  console.log("wrote consumer/tetangga/demo/cards.json");
}
