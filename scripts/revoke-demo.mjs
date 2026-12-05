// Publish a signed revocation list for a builder-operated issuer to Vercel Edge Config.
// Signs on this Mac with ~/.config/tempel/<issuer>-issuer.jwk; writes with the Vercel token in
// ~/.config/vercel/token.env. No site redeploy (deadline freeze unaffected).
//   node scripts/revoke-demo.mjs --issuer demo|pilot [--revoke <card_id> "<reason>"]... [--unrevoke <card_id>]... [--show]
// seq = current seq + 1 (never lower); next_update = 2027-01-31 (spec: no short re-sign cadence).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { importPrivateJwk, signRevocationList, acceptRevocationList, fromB64 } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = (f) => Object.fromEntries(readFileSync(join(homedir(), f), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const { VERCEL_TOKEN } = env(".config/vercel/token.env");
const { EDGE_CONFIG_ID } = env(".config/tempel/edge-config.env");
const TEAM = "team_RJcQx4a22v5LqjetHv8HhhLY";
const args = process.argv.slice(2);
const which = args[args.indexOf("--issuer") + 1] || "demo";
const trust = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
const issuer = trust.issuers.find((i) => i.name.toLowerCase().startsWith(`tempel ${which}`));
if (!issuer) throw new Error(`no issuer ${which}`);
const key = `rev_${issuer.kid}`;
const api = (path, init = {}) => fetch(`https://api.vercel.com/v1/edge-config/${EDGE_CONFIG_ID}${path}${path.includes("?") ? "&" : "?"}teamId=${TEAM}`, { ...init, headers: { authorization: `Bearer ${VERCEL_TOKEN}`, "content-type": "application/json", ...(init.headers || {}) } });

const curRes = await api(`/item/${key}`);
const curText = curRes.ok ? await curRes.text() : "";
const current = curText.trim() ? (JSON.parse(curText).value ?? null) : null;
if (current) {
  const ok = await acceptRevocationList(current, { spki: fromB64(issuer.spki_b64), kidHex: issuer.kid });
  if (!ok.ok) throw new Error(`the stored list does not verify (${ok.reason}); refusing to build on it`);
}
if (args.includes("--show")) { console.log(JSON.stringify(current, null, 2)); process.exit(0); }
let revoked = current ? [...current.revoked] : [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--revoke") {
    const card_id = args[++i]; const reason = args[++i] || "card withdrawn by the issuer";
    if (!/^[0-9a-f]{16}$/.test(card_id)) throw new Error("card_id must be 16 hex");
    revoked = revoked.filter((r) => r.card_id !== card_id).concat([{ card_id, at: new Date().toISOString(), reason: reason.slice(0, 120) }]);
  } else if (args[i] === "--unrevoke") {
    const card_id = args[++i];
    revoked = revoked.filter((r) => r.card_id !== card_id);
  }
}
const jwk = JSON.parse(readFileSync(join(homedir(), `.config/tempel/${which}-issuer.jwk`), "utf8"));
const list = await signRevocationList(await importPrivateJwk(jwk), {
  kid: issuer.kid, seq: (current?.seq ?? 0) + 1, issued_at: new Date().toISOString(), next_update: "2027-01-31T00:00:00Z", revoked,
});
const w = await api("/items", { method: "PATCH", body: JSON.stringify({ items: [{ operation: current ? "update" : "create", key, value: list }] }) });
if (!w.ok) throw new Error(`Edge Config write failed: ${w.status} ${await w.text()}`);
console.log(`published ${which} issuer ${issuer.kid} list seq ${list.seq}: ${revoked.length} revoked`);
