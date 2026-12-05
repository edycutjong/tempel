#!/usr/bin/env node
// paper-peer — verify a Tempel paper card from its printed text.
//   paper-peer verify <kunci> [--bundle B1:…] [--trust issuers.json] [--revocations list.json]… [--tempel] [--json]
//   paper-peer inspect <kunci>
// <kunci> is T1:… or the printed …/K/… URL. --tempel uses Tempel's published trust list and each
// pinned issuer's live signed revocation list (network). Without a bundle (B1:…) the answer is
// pointer_valid_bundle_unverified — never "verified" (A14). Image decoding is not part of the CLI.
import { readFileSync } from "node:fs";
import {
  verifyCard, pointerFromText, parsePointer, bundleFromText, acceptRevocationList, fromB64, hex, capsToList,
} from "../src/index.js";

const [cmd, text, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
const all = (name) => rest.flatMap((v, i) => (rest[i - 1] === name ? [v] : []));
const json = rest.includes("--json");
const out = (o, human) => { console.log(json ? JSON.stringify(o, null, 2) : human); };

if (!cmd || !text || !["verify", "inspect"].includes(cmd)) {
  console.error("usage: paper-peer verify <T1:…|…/K/…> [--bundle B1:…] [--trust issuers.json] [--revocations list.json] [--tempel] [--json]\n       paper-peer inspect <T1:…|…/K/…>");
  process.exit(2);
}
let parsed;
try { parsed = pointerFromText(text); } catch (e) { console.error(e.message); process.exit(2); }

if (cmd === "inspect") {
  const p = parsePointer(parsed.bytes);
  out({ form: parsed.form, printed_host: parsed.host, kid: hex(p.kid), card_id: hex(p.cardId), iat: p.iat, exp: p.exp, caps: capsToList(p.caps), mirror_index: p.mirrorIndex, url: p.url, digest: hex(p.digest) },
    `card ${hex(p.cardId)} · issuer kid ${hex(p.kid)} · ${new Date(p.iat * 1000).toISOString().slice(0, 10)} → ${new Date(p.exp * 1000).toISOString().slice(0, 10)} · caps ${capsToList(p.caps).join(",")}${parsed.host ? ` · printed host ${parsed.host}` : ""}\n(inspect does NOT verify anything)`);
  process.exit(0);
}

let trust = { issuers: [] };
if (rest.includes("--tempel")) trust = await (await fetch("https://tempel.edycu.dev/trust/issuers.json")).json();
if (flag("--trust")) trust = JSON.parse(readFileSync(flag("--trust"), "utf8"));
const issuers = trust.issuers.map((i) => ({ kid: i.kid, name: i.name, class: "pinned", spki: fromB64(i.spki_b64), revocation_url: i.revocation_url, min_seq: i.min_seq ?? 0, mirrors: i.mirrors || [] }));
const files = all("--revocations").map((f) => JSON.parse(readFileSync(f, "utf8")));
const revocationFor = async (kidHex, issuer) => {
  let list = files.find((l) => l.kid === kidHex) || null;
  let source = "file";
  if (!list && rest.includes("--tempel") && issuer.revocation_url) { list = await (await fetch(issuer.revocation_url)).json(); source = "online"; }
  if (!list) return { status: "unknown", source: "none" };
  const r = await acceptRevocationList(list, { spki: issuer.spki, kidHex, minSeq: issuer.min_seq });
  return r.ok ? { status: r.status, list: r.list, source, asOf: r.list.issued_at, seq: r.list.seq } : { status: "unknown", source, detail: r.reason };
};
const bundleText = flag("--bundle");
const v = await verifyCard(parsed.bytes, { issuers, bundleBytes: bundleText ? bundleFromText(bundleText) : null, revocationFor });
const report = { state: v.state, card_id: v.card_id, issuer: v.issuer?.name ?? null, seller: v.bundle?.n ?? null, expires: v.exp ? new Date(v.exp * 1000).toISOString().slice(0, 10) : null, printed_host: parsed.host, checks: v.checks.map((c) => ({ id: c.id, ok: c.ok, detail: c.detail ?? null })), revocation: v.revocation ? { status: v.revocation.status, source: v.revocation.source, seq: v.revocation.seq ?? null, reason: v.revocation.entry?.reason ?? null } : null };
out(report, `${v.state.toUpperCase()}${v.bundle ? ` · ${v.bundle.n}` : ""}${v.issuer ? ` · ${v.issuer.name}` : ""}\n${v.checks.map((c) => `  ${c.ok ? "✓" : "✗"} ${c.id}${c.detail ? ` — ${c.detail}` : ""}`).join("\n")}`);
process.exit(v.state === "verified" ? 0 : 1);
