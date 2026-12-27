# paper-peer v1 — signed paper agent cards

*Specification text: CC-BY-4.0. Reference implementation: `packages/paper-peer/` (MIT). Status: v1, implemented and
tested in this repository (`npm test`; vectors in `packages/paper-peer/test/vectors.json`).*

A **paper-peer card** is a printed sheet that lets a browser agent find, verify and run a small business's agent
network **without a domain, a server or a crawler**. It carries two QR codes:

| Code | Name | Content | Purpose |
|---|---|---|---|
| small | **kunci** ("key") | a 120-byte signed pointer (+ optional URL) | who issued the card, which bundle, until when, what it may do |
| big | **isi** ("contents") | the seller bundle itself, deflated | the menu, hours, number — verifiable offline, with no host |

The pointer signs the SHA-256 of the bundle, so a photocopy whose codes still decode verifies like the original (real copiers
are not measured yet), and a sticker that only copies its look does not.

## 1. Pointer (kunci) — byte layout, big-endian

| Offset | Bytes | Field | Rule |
|---|---|---|---|
| 0 | 1 | `ver` | `0x01` |
| 1 | 1 | `flags` | bit0 explicit URL present · bit1 bundle printed on paper · bits2-4 mirror index (0-7) into the issuer's `mirrors[]` · bits5-7 MUST be 0 |
| 2 | 4 | `kid` | first 4 bytes of SHA-256(issuer SPKI DER) — a search hint, never trusted on its own |
| 6 | 8 | `card_id` | random |
| 14 | 4 | `iat` | unix seconds |
| 18 | 4 | `exp` | unix seconds; `exp − iat` ≤ 400 days |
| 22 | 2 | `caps` | bit0 `offer` (menu + prices) · bit1 `hours` · bit2 `order_wa` · bit3 `location` · bit4 `preorder` (without it a verifier that orders SHOULD accept only pickups within 24 h; Tempel enforces this); other bits MUST be 0 |
| 24 | 32 | `digest` | SHA-256 of the bundle bytes (§2) |
| 56 | 1 + n | `url` | only if flags bit0: length n (1-96) then n bytes UTF-8, MUST start `https://` |
| end | 64 | `sig` | ECDSA P-256 / SHA-256, raw `r‖s` (IEEE P1363), over `"tempel/card/v1\0"` ‖ bytes 0…end−1 |

Without a URL the pointer is exactly **120 bytes**. Text forms (all decode to the same bytes):
- printed URL: `HTTPS://TEMPEL.EDYCU.DEV/K/` + RFC 4648 base32 (upper case, unpadded) — QR alphanumeric mode, intended so that a
  stock camera can open the verifier with the card already in the URL (not measured on iOS or Android yet). Any host is accepted for the bytes, and **a host other
  than the verifier's own is named to the user, never followed** (the signature decides, not the printed host);
- `T1:` + RFC 9285 base45 — for CLIs, bridges and copy-paste.

## 2. Bundle (isi)

Bytes = `0x01` ‖ deflate-raw(canonical JSON). Text form `B1:` + base45. Canonical JSON: keys sorted, no whitespace,
integers only, strings NFC, no control characters, no U+2028/U+2029, no bidi embedding/override/isolate characters (U+202A-U+202E, U+2066-U+2069), no lone surrogates; a decoder MUST re-serialise and refuse a non-canonical input.

| Key | Type | Rule |
|---|---|---|
| `t` | int | template version, `1` |
| `n` | string ≤ 48 | stall name (required) |
| `g` | string ≤ 80 | what they sell |
| `l` | string ≤ 100 | location in words |
| `o` | `[open_min, close_min, closed_weekdays]` | minutes after 00:00 local (WIB), each 0-1439, `open ≠ close`; `close < open` = past midnight; bitmask Mon=bit0 … Sun=bit6 |
| `w` | string | WhatsApp number, E.164 digits (8-15) |
| `lang` | string ≤ 8 | e.g. `id,en` |
| `cur` | `"IDR"` | currency |
| `m` | `[[id, name, price], …]` 1-12 | id `[a-z0-9]{1,4}` unique; name ≤ 32; integer price 0-100 000 000 |
| `p` | string ≤ 300 | policy text — shown, quoted, **never trusted for numbers or destinations** |

Prices are **as printed on the issue date** (`iat`), never live prices. The reference card maker caps the bundle at
the largest size the decode matrix still read after two simulated photocopy generations with jsQR alone
(`evidence/decode-matrix.json`, *simulation*).

## 3. Trust list and issuers

A verifier ships a pinned trust list:

```json
{ "version": 1, "issuers": [ { "kid": "5a42fa3a", "name": "Tempel Demo Issuer (operated by the builder)",
  "spki_b64": "…", "mirrors": ["https://kartu.edycu.dev", "…"],
  "revocation_url": "https://tempel.edycu.dev/api/trust/revocations/5a42fa3a", "min_seq": 2 } ] }
```

Anyone can be an issuer: publish a public-key file `{ "type": "tempel-issuer", "name", "kid", "spki_b64" }` and signed
revocation lists. A verifier adds such an issuer **only by importing that file** (never from a scanned card — a card
carries only a 4-byte kid), keyed by SHA-256(SPKI), and MUST refuse an import whose kid equals a pinned kid. Cards of
imported or tab-local issuers are presented differently from pinned ones (Tempel: a dashed ink ring, never the violet
stamp).

## 4. Revocation list

```json
{ "kid": "5a42fa3a", "seq": 5, "issued_at": "…Z", "next_update": "…Z",
  "revoked": [ { "card_id": "c4a0000000000004", "at": "…Z", "reason": "demo: card withdrawn" } ], "sig": "<base64url>" }
```

`sig` = ECDSA P-256 / SHA-256 (raw `r‖s`, base64url) over `"tempel/revocations/v1\0"` ‖ canonical JSON of the other
five keys. Exactly these six keys; `reason` ≤ 120 chars. A verifier keeps the highest `seq` seen per kid and refuses a
list below `max(highest seen, min_seq)` (replay). `now > next_update` ⇒ status **stale**. Status `fresh` is required to
**order**; reading a card never needs it.

## 5. Verification algorithm

Input: pointer bytes, optional bundle bytes, issuers (pinned first), a revocation source per issuer class, `now`.

1. Parse (§1). Any layout error ⇒ **forged**.
2. For each issuer whose SHA-256(SPKI)[0..4] equals `kid` (pinned first): verify `sig`. None matches the kid ⇒
   **unknown_issuer**; a kid matches but no signature verifies ⇒ **forged**.
3. `exp − iat` > 400 days ⇒ **forged**; `iat > now + 600 s` ⇒ **not_yet_valid**; `now > exp` ⇒ **expired**.
4. Revocation from the issuer's own source (pinned: its online list; imported: the imported list; tab-local: the tab's
   list). `card_id` listed ⇒ **revoked** with the issuer's reason. Unreachable / bad signature / replay ⇒ status
   `unknown` (fail closed for ordering only).
5. No bundle bytes ⇒ **pointer_valid_bundle_unverified** (never verified). SHA-256(bundle) ≠ `digest` ⇒ **forged**.
   Bundle not decodable or not canonical ⇒ **forged**.
6. Otherwise **verified**. Ordering additionally requires revocation `fresh`, `caps.order_wa`, a pickup inside `o`,
   and the number from `w` — never a number from any model output or from `p`.

## 6. Materialising the agent (template v1)

`expandBundle(bundle, caps, {iat})` deterministically produces an nsDeploy `agent-manifest.json`, `lapak.network.json`
and `links.json` for a tool-less stall agent whose facts are only the fields `caps` grants (the WhatsApp number is
never a fact). Golden-tested byte-equal against the sponsor's `build_network.mjs`. A verifier pins **its own expansion
of the verified bytes** under the card's mirror URL (Tempel: a Service Worker answering `kartu-*.edycu.dev/c/<id>/…`
from the pin, `/p/<id>/…` for hostless cards, 403 for any unpinned path, 410 once revoked), so a mirror that serves
different files is never read.

## 7. Bridge

`verify_card({ text, bundle? })` is exposed on `https://tempel.edycu.dev/bridge/` to every agentic website through the
sponsor runtime's cross-site action bridge: same algorithm, same guarantee — no bundle bytes ⇒
`pointer_valid_bundle_unverified`.

## 8. Test vectors

`packages/paper-peer/test/vectors.json` (written by `scripts/spec-vectors.mjs` from the shipped demo deck, the
published trust list and a snapshot of the live signed revocation list; `now` = 2026-12-07 03:00 UTC):

| Id | Input | Expected |
|---|---|---|
| V1 | C1, printed `/K/` URL + bundle | verified |
| V2 | C2, `T1:` text + bundle | verified |
| V3 | C3, lower-cased scheme and host + bundle | verified |
| X1 | F1 sticker swap (unknown key, printed host `example.com`) | unknown_issuer |
| X2 | C1 with one bit flipped inside the digest | forged |
| X3 | C1 kunci + bundle with an edited price | forged |
| X4 | F3, expired 2026-11-30 | expired |
| X5 | C4, revoked in the issuer's signed list | revoked |
| X6 | C1 kunci, no bundle bytes | pointer_valid_bundle_unverified |
| X7 | C1 with one bit flipped inside the kid | unknown_issuer |
| X8 | C1 pointer truncated to 119 bytes | forged |

CLI: `node packages/paper-peer/bin/paper-peer.mjs verify <T1:…|…/K/…> [--bundle B1:…] [--trust issuers.json]
[--revocations list.json] [--tempel] [--json]` (exit 0 only when verified); `… inspect <kunci>` prints the fields
without verifying anything.
