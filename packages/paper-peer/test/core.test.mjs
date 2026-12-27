import test from "node:test";
import assert from "node:assert/strict";
import {
  base45Encode, base45Decode, base32Encode, base32Decode, utf8, hex,
  canonicalJson, encodeBundle, decodeBundle, validateBundle, bundleToText, bundleFromText, hoursInWords, wibDate,
  generateIssuerKey, exportSpki, kidOf, issueCard, parsePointer, pointerFromText, pointerToText, pointerToUrl,
  verifyCard, signRevocationList, acceptRevocationList, CAPS, KUNCI_URL_PREFIX, deflateRaw,
} from "../src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "../../../scripts/demo-sellers.mjs";

const C1 = DEMO_SELLERS.C1;
const NOW = DEMO_IAT + 86400;

async function issuer(name = "Test Issuer", cls = "pinned") {
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  return { keys, spki, entry: { name, class: cls, spki, kid: hex(await kidOf(spki)), mirrors: ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev"] } };
}

async function issueC1(iss, over = {}) {
  return issueCard({ privateKey: iss.keys.privateKey, spki: iss.spki, bundle: C1.bundle, caps: C1.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: C1.cardId, mirrorIndex: 1, ...over });
}

// ---------- codecs: RFC test vectors ----------
test("base45 matches RFC 9285 §4.3 vectors", () => {
  const vec = [["AB", "BB8"], ["Hello!!", "%69 VD92EX0"], ["base-45", "UJCLQE7W581"]];
  for (const [plain, enc] of vec) {
    assert.equal(base45Encode(utf8.encode(plain)), enc);
    assert.equal(utf8.decode(base45Decode(enc)), plain);
  }
  assert.equal(utf8.decode(base45Decode("QED8WEX0")), "ietf!");
  assert.throws(() => base45Decode("GGW"), /out of range/); // RFC 9285 §6: 65535 < value
  assert.throws(() => base45Decode("ab"), /invalid character/);
});

test("base32 matches RFC 4648 §10 vectors (unpadded)", () => {
  const vec = [["", ""], ["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"], ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"]];
  for (const [plain, enc] of vec) {
    assert.equal(base32Encode(utf8.encode(plain)), enc);
    assert.equal(utf8.decode(base32Decode(enc)), plain);
  }
  assert.throws(() => base32Decode("MZXW6Y"), /invalid length/);
  assert.throws(() => base32Decode("MZ1"), /invalid/);
});

// ---------- bundle ----------
test("bundle round-trips and is canonical", async () => {
  const bytes = await encodeBundle(C1.bundle);
  assert.equal(bytes[0], 0x01);
  assert.deepEqual(await decodeBundle(bytes), C1.bundle);
  assert.deepEqual(bundleFromText(bundleToText(bytes)), bytes);
  assert.equal(canonicalJson({ b: 1, a: [2, "x"] }), '{"a":[2,"x"],"b":1}');
});

test("bundle schema refuses unknown keys, floats, bad numbers, non-canonical JSON", async () => {
  assert.throws(() => validateBundle({ ...C1.bundle, x: 1 }), /unknown key/);
  assert.throws(() => validateBundle({ ...C1.bundle, w: "+62 812" }), /E\.164/);
  assert.throws(() => validateBundle({ ...C1.bundle, m: [["nu", "Nasi", 12000.5]] }), /price/);
  assert.throws(() => validateBundle({ ...C1.bundle, o: [360, 1260] }), /o must be/);
  assert.throws(() => validateBundle({ ...C1.bundle, m: [["nu", "A", 1], ["nu", "B", 2]] }), /duplicate/);
  // Same fields, non-canonical key order → refused even though it parses.
  const pretty = utf8.encode(JSON.stringify({ w: C1.bundle.w, ...C1.bundle }, null, 1));
  const z = await deflateRaw(pretty);
  const bytes = new Uint8Array(1 + z.length); bytes[0] = 1; bytes.set(z, 1);
  await assert.rejects(decodeBundle(bytes), /not canonical/);
});

test("hours words come from the structured window o", () => {
  assert.equal(hoursInWords([360, 1260, 0]), "open 06:00–21:00 WIB, every day");
  assert.equal(hoursInWords([1020, 120, 0b1000001]), "open 17:00–02:00 WIB (past midnight), closed Mon, Sun");
  assert.equal(hoursInWords([360, 1260, 0], "id"), "buka 06:00–21:00 WIB, setiap hari");
  assert.equal(wibDate(DEMO_IAT), "2026-12-05");
});

// ---------- pointer ----------
test("pointer is 120 bytes, parses back, and every text form decodes", async () => {
  const iss = await issuer();
  const card = await issueC1(iss);
  assert.equal(card.pointerBytes.length, 120);
  const p = parsePointer(card.pointerBytes);
  assert.equal(hex(p.cardId), C1.cardId);
  assert.equal(p.mirrorIndex, 1);
  assert.equal(p.caps, 31);
  assert.equal(p.iat, DEMO_IAT);
  assert.ok(card.kunciUrl.startsWith(KUNCI_URL_PREFIX));
  assert.match(card.kunciUrl, /^[0-9A-Z $%*+\-./:]+$/, "printed URL must be QR-alphanumeric only");
  for (const form of [card.t1, card.kunciUrl, card.kunciUrl.toLowerCase().replace("/k/", "/K/").replace(/\/K\/(.*)$/, (m, b) => `/K/${b.toUpperCase()}`), `/K/${card.kunciUrl.split("/K/")[1]}`]) {
    assert.deepEqual(pointerFromText(form).bytes, card.pointerBytes, form.slice(0, 40));
  }
  const foreign = pointerFromText(`HTTPS://EXAMPLE.COM/K/${card.kunciUrl.split("/K/")[1]}`);
  assert.equal(foreign.host, "example.com", "a foreign host is named, not followed");
});

test("explicit-URL pointer carries the URL inside the signature", async () => {
  const iss = await issuer();
  const card = await issueC1(iss, { url: "https://kartu.edycu.dev" });
  const p = parsePointer(card.pointerBytes);
  assert.equal(p.url, "https://kartu.edycu.dev");
  assert.equal(card.pointerBytes.length, 120 + 1 + "https://kartu.edycu.dev".length);
  const v = await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: card.bundleBytes, now: NOW });
  assert.equal(v.state, "verified");
});

// ---------- verifyCard: the gate ----------
const fresh = (list) => async () => ({ status: "fresh", list, source: "test" });

test("genuine card + bundle → verified; orderable only with a fresh revocation list", async () => {
  const iss = await issuer();
  const card = await issueC1(iss);
  const list = await signRevocationList(iss.keys.privateKey, { kid: iss.entry.kid, seq: 1, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
  const v = await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: card.bundleBytes, revocationFor: fresh(list), now: NOW });
  assert.equal(v.state, "verified");
  assert.equal(v.bundle.n, C1.bundle.n);
  assert.equal(v.orderable, true);
  const noList = await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: card.bundleBytes, now: NOW });
  assert.equal(noList.state, "verified");
  assert.equal(noList.orderable, false, "revocation unknown ⇒ ordering fails closed");
});

test("A1 sticker swap: same look, different number, unknown key → unknown_issuer", async () => {
  const real = await issuer("Real");
  const fraud = await issuer("Fraud");
  const forged = await issueCard({ privateKey: fraud.keys.privateKey, spki: fraud.spki, bundle: { ...C1.bundle, w: "628119999999" }, caps: 31, iat: DEMO_IAT, exp: DEMO_EXP });
  const v = await verifyCard(forged.pointerBytes, { issuers: [real.entry], bundleBytes: forged.bundleBytes, now: NOW });
  assert.equal(v.state, "unknown_issuer");
  assert.equal(v.bundle, undefined, "no bundle is exposed for an untrusted card");
});

test("A2 every single-bit flip of the pointer is refused (forged, or unknown_issuer if the flip hits kid)", async () => {
  const iss = await issuer();
  const card = await issueC1(iss);
  const counts = {};
  for (let bit = 0; bit < card.pointerBytes.length * 8; bit++) {
    const b = card.pointerBytes.slice();
    b[bit >> 3] ^= 1 << (bit & 7);
    const v = await verifyCard(b, { issuers: [iss.entry], bundleBytes: card.bundleBytes, now: NOW });
    assert.notEqual(v.state, "verified", `bit ${bit}`);
    counts[v.state] = (counts[v.state] || 0) + 1;
    if (bit >= 48 || bit < 16) assert.equal(v.state, "forged", `bit ${bit} outside kid must be PALSU`);
  }
  assert.equal(counts.unknown_issuer, 32, "the 32 kid bits name an unknown issuer");
  assert.equal(counts.forged, 960 - 32);
});

test("A3 genuine pointer + altered bundle (price changed) → forged", async () => {
  const iss = await issuer();
  const card = await issueC1(iss);
  const altered = await encodeBundle({ ...C1.bundle, m: C1.bundle.m.map((it) => (it[0] === "nu" ? ["nu", it[1], 9000] : it)) });
  const v = await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: altered, now: NOW });
  assert.equal(v.state, "forged");
  assert.match(v.checks.at(-1).detail, /digest/);
});

test("A4 expired card → expired; future iat → not_yet_valid", async () => {
  const iss = await issuer();
  const card = await issueC1(iss);
  assert.equal((await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: card.bundleBytes, now: DEMO_EXP + 1 })).state, "expired");
  assert.equal((await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: card.bundleBytes, now: DEMO_IAT - 3600 })).state, "not_yet_valid");
});

test("A14 pointer with no bundle bytes → pointer_valid_bundle_unverified, never verified", async () => {
  const iss = await issuer();
  const card = await issueC1(iss);
  const v = await verifyCard(card.pointerBytes, { issuers: [iss.entry], now: NOW });
  assert.equal(v.state, "pointer_valid_bundle_unverified");
  assert.deepEqual(v.checks.find((c) => c.id === "digest"), { id: "digest", ok: false, detail: "no bytes" });
  assert.equal(v.orderable, false);
});

test("a kid match alone never selects a key: wrong SPKI with the same kid label still fails", async () => {
  const iss = await issuer();
  const other = await issuer();
  const card = await issueC1(iss);
  // An entry that *claims* the real kid but holds another key: kid is re-derived from SPKI.
  const liar = { ...other.entry, kid: iss.entry.kid, class: "local" };
  const v = await verifyCard(card.pointerBytes, { issuers: [liar], bundleBytes: card.bundleBytes, now: NOW });
  assert.equal(v.state, "unknown_issuer");
});

// ---------- revocation ----------
async function lists() {
  const iss = await issuer();
  const mk = (seq, revoked = [], next = "2027-01-31T00:00:00Z") => signRevocationList(iss.keys.privateKey, { kid: iss.entry.kid, seq, issued_at: "2026-12-06T00:00:00Z", next_update: next, revoked });
  return { iss, mk };
}

test("A5 revoked card → revoked with the issuer's reason", async () => {
  const { iss, mk } = await lists();
  const card = await issueC1(iss);
  const list = await mk(2, [{ card_id: C1.cardId, at: "2026-12-07T00:00:00Z", reason: "seller moved — card withdrawn" }]);
  const ok = await acceptRevocationList(list, { spki: iss.spki, kidHex: iss.entry.kid, now: Date.parse("2026-12-08T00:00:00Z") });
  assert.equal(ok.ok, true);
  const v = await verifyCard(card.pointerBytes, { issuers: [iss.entry], bundleBytes: card.bundleBytes, revocationFor: fresh(ok.list), now: NOW });
  assert.equal(v.state, "revoked");
  assert.equal(v.revocation.entry.reason, "seller moved — card withdrawn");
});

test("A6 replayed older list (lower seq) is rejected", async () => {
  const { iss, mk } = await lists();
  const r = await acceptRevocationList(await mk(1), { spki: iss.spki, kidHex: iss.entry.kid, highestSeq: 2 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /replay/);
});

test("A7 list with a bad signature is rejected", async () => {
  const { iss, mk } = await lists();
  const list = await mk(3, [{ card_id: C1.cardId, at: "2026-12-07T00:00:00Z", reason: "x" }]);
  list.revoked = []; // strip the revocation, keep the old signature
  const r = await acceptRevocationList(list, { spki: iss.spki, kidHex: iss.entry.kid });
  assert.equal(r.ok, false);
  assert.match(r.reason, /signature invalid/);
});

test("A12 stale list (now > next_update) is accepted as stale, never fresh", async () => {
  const { iss, mk } = await lists();
  const r = await acceptRevocationList(await mk(4, [], "2026-12-10T00:00:00Z"), { spki: iss.spki, kidHex: iss.entry.kid, now: Date.parse("2026-12-11T00:00:00Z") });
  assert.equal(r.ok, true);
  assert.equal(r.status, "stale");
});

test("A15 fresh profile + validly signed list below min_seq → replay", async () => {
  const { iss, mk } = await lists();
  const r = await acceptRevocationList(await mk(1), { spki: iss.spki, kidHex: iss.entry.kid, minSeq: 5 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /replay/);
});

test("bundle strings refuse separators, bidi controls and lone surrogates; deployers set their own kunci prefix", async () => {
  const { encodeBundle, issueCard, generateIssuerKey, exportSpki, pointerFromText, virtualNetworkUrl } = await import("../src/index.js");
  const base = { ...DEMO_SELLERS.C2.bundle, n: "Warung Uji" };
  for (const bad of ["Warung Uji", "Warung ‮Uji", "Warung \ud800Uji", "Warung \udc00Uji"]) {
    await assert.rejects(encodeBundle({ ...base, n: bad }), /separator|bidi|surrogate/);
  }
  await encodeBundle({ ...base, n: "Warung 😀 Uji" }); // a paired surrogate (emoji) is fine
  const keys = await generateIssuerKey();
  const spki = await exportSpki(keys.publicKey);
  const card = await issueCard({ privateKey: keys.privateKey, spki, bundle: base, caps: 15, iat: 1764900000, exp: 1764900000 + 86400, kunciPrefix: "HTTPS://VERIFY.EXAMPLE.ORG/K/" });
  assert.match(card.kunciUrl, /^HTTPS:\/\/VERIFY\.EXAMPLE\.ORG\/K\//);
  assert.equal(pointerFromText(card.kunciUrl).host, "verify.example.org");
  await assert.rejects(issueCard({ privateKey: keys.privateKey, spki, bundle: base, caps: 15, iat: 1764900000, exp: 1764900000 + 86400, kunciPrefix: "https://lower.case/K/" }), /upper case/);
  assert.equal(virtualNetworkUrl(2, "c0ffee0000000002", { hostForSlot: (n) => `peer-${n}.example.org` }), "https://peer-2.example.org/p/c0ffee0000000002/lapak");
});

test("base32 rejects a long run of padding inside scanned text without stalling", () => {
  const started = performance.now();
  assert.throws(() => base32Decode("=".repeat(200_000) + "A"), /invalid/);
  assert.ok(performance.now() - started < 1000, "must stay linear in the input length");
  assert.equal(utf8.decode(base32Decode("MZXW6===")), "foo");
});
