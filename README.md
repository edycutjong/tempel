<div align="center">
  <img src="docs/assets/icon-animated.svg" alt="Tempel icon" width="144">
  <h1>Tempel 🧾</h1>
  <p><em>An agent you can photocopy — a signed paper card that lets a stall with no website, no domain and no server join the open agentic web.</em></p>

  <img src="docs/assets/readme-hero-animated.svg" alt="Tempel — A simulated photocopy never scanned before passes five checks and gets the violet stamp; the seller runs no server." width="100%">

  <br/>

  [![Live Demo](https://img.shields.io/badge/🚀_Live-Demo-06b6d4?style=for-the-badge)](https://tempel.edycu.dev)
  [![Demo video on YouTube](https://img.shields.io/badge/YouTube-Demo_Video-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://youtu.be/w_ryeGduPaw)
  [![Stamp Tour](https://img.shields.io/badge/🧾_Stamp-Tour_(no_key)-f59e0b?style=for-the-badge)](https://tempel.edycu.dev/judge)
  [![Pitch Deck](https://img.shields.io/badge/📊_Pitch-Deck-0f766e?style=for-the-badge)](https://tempel.edycu.dev/pitch)
  [![Card Spec](https://img.shields.io/badge/📄_Card-Spec-8b5cf6?style=for-the-badge)](docs/SPEC.md)
  [![Tempel on Devpost, Open Agentic Web Challenge](https://img.shields.io/badge/Devpost-Open_Agentic_Web-003E54?style=for-the-badge&logo=devpost&logoColor=white)](https://devpost.com/software/tempel-an-agent-you-can-photocopy)
  [![Article on dev.to](https://img.shields.io/badge/dev.to-Read_the_Story-0A0A0A?style=for-the-badge&logo=devdotto&logoColor=white)](https://dev.to/edycutjong/a-food-cart-has-no-website-so-i-put-its-ai-agent-on-a-piece-of-paper-3cdo)
  [![Post on X](https://img.shields.io/badge/Post-See_the_Clip-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/edycutjong/status/2137938935452164605)

  <br/>

  ![JavaScript](https://img.shields.io/badge/JavaScript_ESM-F7DF1E?style=flat&logo=javascript&logoColor=black)
  ![Node](https://img.shields.io/badge/Node-%E2%89%A522-339933?style=flat&logo=node.js&logoColor=white)
  ![WebCrypto](https://img.shields.io/badge/WebCrypto-ECDSA_P--256-0f766e?style=flat)
  ![Vercel](https://img.shields.io/badge/Vercel-black?style=flat&logo=vercel)
  [![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)
  [![CI](https://github.com/edycutjong/tempel/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/edycutjong/tempel/actions/workflows/ci.yml)
  [![CodeQL](https://github.com/edycutjong/tempel/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/edycutjong/tempel/actions/workflows/codeql.yml)
  [![Release](https://img.shields.io/github/v/release/edycutjong/tempel?sort=semver)](https://github.com/edycutjong/tempel/releases/latest)
  [![Deployment](https://img.shields.io/github/deployments/edycutjong/tempel/production?label=production)](https://github.com/edycutjong/tempel/actions/workflows/ci.yml?query=branch%3Amain)
  [![Open in GitHub Codespaces](https://img.shields.io/badge/Codespaces-open-24292f?style=flat&logo=github)](https://codespaces.new/edycutjong/tempel?quickstart=1)

</div>

---

## 📸 See it in Action

![Tempel in 14 seconds: the browser camera scans the DEMO card of Sate Ayam Pak Darto, five checks pass (format, signature, dates, revocation, contents) and the violet SESUAI ASLINYA stamp lands; the stall's own agent answers that peanut sauce can come on the side; the order waits for the buyer to send it on WhatsApp; a look-alike card with the same name and menu fails the signature check and gets the red TIDAK DIKENAL stamp](docs/assets/demo-loop.webp)

<sub>Real product footage from tempel.edycu.dev, trimmed; the agent's wait is sped up 12x. Demo cards, fed to the camera as video, not printed. Check list drawn from each run's result.</sub>

![Verify the card: the demo card rendered as a photocopy, five checks in code (format, signature, dates, revocation, contents) with this card's real kid and digest, and the three verdict stamps — genuine, unknown issuer, revoked](docs/assets/devpost-gallery.png)

The pictures are working cards, too. The gallery image above carries both codes: at its 2400 px export, jsQR reads the kunci and the isi, and paper-peer verifies the card from those decoded bytes plus the pinned issuer key (format, signature, validity, digest; no revocation list supplied). The social card's kunci QR decodes from [`docs/assets/og-image.png`](docs/assets/og-image.png) at 2400 px and after a 2× downscale, and from the 1200 px JPEG the site serves as `og:image` at full size only. Opening that URL on tempel.edycu.dev (scheme and host lowercased, as browsers treat them) showed **SESUAI ASLINYA** (desktop Chromium, not a phone camera). Per-image results: [`evidence/social-card-qr.json`](evidence/social-card-qr.json).

Screenshots from the end-to-end runs are in [`evidence/p1b/`](evidence/p1b) (for example `judge-tour.png`, `consent-card.png`, `order-review.png`). Run the zero-key tour yourself: open **https://tempel.edycu.dev/judge**, tap the three sample sheets (genuine, look-alike from an unknown issuer, revoked) and watch each one get a verdict stamp. That tour only verifies cards; it sends no chat.

## 💡 The Problem & Solution

### The Problem

The open agentic web finds a peer by an HTTPS URL, so the directories we read (Gatehouse, Pinned) work from URLs that are already published. A food cart with a
laminated sign and a QR sticker has no domain and cannot be reached by URL-based discovery. The sticker itself has no integrity either:
swapping it silently redirects buyers. A seller can get a free website: Shopfront Kit, on the sponsor's list, builds an agentic one from
a WhatsApp price list. For a seller who will keep a site running, that is the better choice, and its prices can change any day. It still leaves the sticker: a
link on a cart does not show who put it there. Tempel is for the seller who has only the paper. The sponsor spec leaves the binding open ("does not prescribe how a
runtime obtains a missing binding", §3.3), and the reference runtime has no network-hash check (`site/runtime/engine.js:224` applies integrity only to coded tools).

### The Solution

Tempel prints a seller's agent onto a **signed A5 paper card** with two QR codes:

- **kunci** ("key"): a 120-byte signed pointer (issuer key id, card id, expiry, capability bitmap, SHA-256 of the seller
  bundle, ECDSA P-256 signature). Printed as a `/K/` link, intended so a stock camera can open Tempel with the card already being checked (unmeasured, limits 2 and 8).
- **isi** ("contents"): the seller bundle itself (menu, hours, signed WhatsApp number), deflated into a second QR.

Scanned inside Tempel, the card verifies **from the paper's own bytes**, and the seller's agent is materialised in the
browser through the sponsor runtime. The seller runs no server. A photocopy carries the same signed bytes, so it should be as good as the original (real copier decoding is unmeasured, limit 2); a sticker that copies the look but not the signature is refused. The issuer can **revoke** a card, and
every copy is then refused at its next online check.

A buyer scans up to three cards, gets a stamp for each, and asks the front agent **pasar** for a combined order ("dinner
for four with sate under Rp150.000"). Totals are computed in code through the internal agent **kasir**; the order goes only to the
number on the signed card, behind the runtime's irreversible-action confirm.

## 🏗️ Architecture & Tech Stack

<a href="https://tempel.edycu.dev/architecture.html"><img src="docs/assets/architecture.png" alt="Tempel architecture. A paper card at the stall carries two QR codes, kunci and isi. The buyer's browser scans it and runs five checks in code: format, signature, dates, revocation, contents. A card that fails is refused. A card that passes gets the stamp, and its pinned bytes run as the stall's agent in the sponsor's unmodified runtime. The buyer confirms, the checks run again, and the order goes by WhatsApp to the number signed inside the card. The seller runs no server." width="100%"></a>

**[Open the interactive version](https://tempel.edycu.dev/architecture.html)**: run a genuine, forged, expired or withdrawn demo card through the real verifier.

<details>
<summary>Text version of the diagram (Mermaid)</summary>

```mermaid
flowchart LR
  subgraph Paper["Paper at the stall"]
    K[kunci QR<br/>120 B signed pointer]
    I[isi QR<br/>seller bundle]
  end
  subgraph Browser["Buyer's browser (tempel.edycu.dev)"]
    S[Scanner<br/>BarcodeDetector + jsQR]
    V[paper-peer verify<br/>format · signature · validity · revocation · digest]
    X[Refused<br/>no agent, no order]
    RT[Sponsor runtime, unmodified<br/>pasar + kasir + lapak · consent · confirm]
    SW[Service Worker pin<br/>serves lapak's files, rebuilt from the verified bytes]
    C[Five checks again<br/>revocation list must be fresh]
  end
  subgraph Server["Servers (none is the seller's)"]
    M[Issuer mirror<br/>copy of the bundle]
    R[Signed revocation list<br/>Edge Config]
    L["/api/llm capped router<br/>Otari"]
  end
  K --> S
  I --> S
  S --> V
  R -->|fetched list| V
  M -.->|only if isi was not scanned| V
  V -->|any check fails| X
  V -->|all pass| RT
  RT -->|asks for lapak| SW
  RT <--> L
  RT -->|buyer confirms| C
  C -->|stale list or offline| X
  C -->|buyer sends the WhatsApp message| WA[Seller's signed WhatsApp number]
```

</details>

| Layer | What | Where |
|---|---|---|
| Card format + library + CLI | encode/decode, sign, verify, revocation lists, template expansion; zero runtime deps beyond WebCrypto and `CompressionStream` | `packages/paper-peer/`, spec in `docs/SPEC.md` |
| Agentic site | `pasar` (front agent) + `kasir` (internal agent) as one HOCON network, built with the sponsor's `build_network.mjs` | `site/pasar.hocon`, `site/pasar.network.json`, `site/agent-manifest.json` |
| Runtime wiring | link slots bound to scanned cards, consent per stall, Service Worker pin | `site/js/runtime-wiring.js`, `site/sw.js` |
| Default router | publisher-funded, capped, allow-listed `/api/llm` so a buyer needs no key; BYOK also works | `api/llm/`, `api/_caps.js` |
| Revocation | signed list per issuer, replayed and badly signed lists rejected; a stale list never finalises an order | `api/trust/revocations`, `packages/paper-peer/src/revocation.js` |
| Second-origin consumer | a separate-origin site, also built by us: it verifies cards with its own copy of paper-peer, and its agent calls Tempel's `verify_card` over the bridge | `consumer/tetangga/` |
| Hosting | Vercel; the sponsor runtime is vendored at a pinned commit | `vercel.json`, `site/runtime.lock` |

## 🏆 Open Agentic Web Integration

Every call below is wired in this repo, not described:

| Sponsor capability | How Tempel uses it | Code |
|---|---|---|
| Link slots + `engine.onLinkRequired` | a verified card becomes the peer URL for `lapak_n`; a slot binds only to the card in that slot | `site/js/runtime-wiring.js:106` |
| Consent cards | one per stall, per card, never per origin | `site/js/runtime-wiring.js:141`, `e2e/core.e2e.mjs:286` |
| Two-agent HOCON network | `pasar` plans and chooses; `kasir` totals with `website_plan_basket` (code) and hands one stall's order to `website_send_order`, never choosing items | `site/pasar.hocon` |
| Site actions with irreversible confirm | `send_order` shows the number, the message and the pickup before anything happens | `site/site-actions.js:52` |
| Cross-site action bridge | `verify_card` is shared with any other agentic site (read-only, public data) | `site/bridge/bridge-actions.js:12` |
| Pluggable inference | capped default router on Otari, or bring your own key | `api/llm/index.js`, `api/_caps.js` |
| `build_network.mjs` | Stage-1 conformance of the network and manifest, checked in CI and by hand | `package.json` (`check:network`), `evidence/conformance.txt` |

Sponsor runtime pinned at `cognizant-ai-labs/agentic-web` commit `ffae6f2` (`site/runtime.lock`). Tempel
adds integrity and revocation on top, because the runtime itself does not check a network hash and reuses stored link
bindings.

### What exists today, and what Tempel adds

Full table with sources and what we did **not** verify: [`docs/COMPARISON.md`](docs/COMPARISON.md).

| Site (from the sponsor's list) | What it does today | What Tempel adds |
|---|---|---|
| **Shopfront Kit** | turns a WhatsApp business's price list into a complete agentic site to upload to any static host; demo shops are fictional | nothing to host: the signed menu is the paper. Shopfront Kit's prices are easier to change; a printed card must be reissued |
| **Chit** | signed, limited, expiring permissions for buyer agents, revocable by the issuer; keys are published on each signer's domain | the signed thing is a seller's card on paper, for a seller with no domain. **Revocation is not new here; paper is** |
| **Firm Offer** | each shop's server signs a stock, price and delivery offer; code checks it | the seller runs no server. Firm Offer's live stock is fresher than any printed price |
| **NandaSeal** | signs and verifies agent manifests and networks in the browser (ECDSA P-256), detects 1-byte tampering | the signature is on a *printed card*, bound to a seller bundle, with issuer revocation, and a simulated photocopy still verifies |
| **Gatehouse** | nightly crawl of the list, a passport per site (14 checks), fingerprint pinning, re-consent on change | discovery with no crawl and no domain: the entry point is the paper in the buyer's hand |
| **Agent Atlas** | directory and trust checker: finds agentic websites by what they do, checks spec conformance, origins contacted and callability; also an MCP server | a seller with no URL has nothing to list (we did not verify whether Atlas could list one); the card is the listing |
| **Pinned** | lock file for published agent networks, change detection | pinning for a network that exists only as signed bytes on paper, plus revocation |
| **Kasirku — Rumah Arny** | a real Indonesian shop's public agentic storefront (2,000+ products, order after a confirmation dialog) | the opposite starting point: a seller *without* a platform or a domain. **This claim is untested with a real seller** (see limit 1) |

## 📊 Engineering Rigor

| Check | Result | Evidence |
|---|---|---|
| One request, finished in one turn (real model) | 12 of 12 runs (3 of 6 before the reply-limit fix) | `evidence/eval-one-turn-after.json`, `evidence/eval-one-turn-before.json` |
| Unit, golden, fuzz and trust-path tests | **157 tests, 0 failures** (`npm test`, run on HEAD) | `test/`, `packages/paper-peer/test/`, `consumer/tetangga/tests/` |
| Core end-to-end (judge tour, mirror 404 → bundle path, offline via SW, 3-stall compose, mid-session revoke) | **26 / 26** on Chromium, scripted model | `evidence/p1b-e2e.json` |
| Core end-to-end on WebKit | **11 / 12** on the sections that ran (the compose/revoke/send section and A8 were skipped under WebKit); the failing check is the offline reload | `evidence/p1b-e2e-webkit.json` |
| Sponsor conformance (`check_partner`, both directions) | exit 0 | `evidence/conformance.txt`, `evidence/consumer-conformance.txt` |
| Live revocation | propagation 964 ms, 8 / 8 checks | `evidence/revoke-live.json` |
| Live pin | 17 / 17 checks pass | `evidence/pin-requests.json` |
| QR payload | kunci = QR v8, 49 modules (219 chars, alphanumeric, ECC M) | `evidence/payload.json` |
| Print/copy simulation | 50 of 100 rows decode both codes; at 1280 px capture the 530 B bundle decodes on every laser, inkjet and copy generation row (5 / 5 jsQR-only); failures concentrate in 640×480 webcam rows and in bundles above the 530 B cap | `evidence/decode-matrix.json` (**SIMULATION**, canvas degradations, not a printer or camera) |
| Lighthouse, desktop, median of 3 local runs (`/`, `/kartu`, `/about`) | accessibility 96 / 100 / 100, performance 91 / 100 / 97 | `evidence/lighthouse.json` |
| Live default router, no key, no override | one run on Chromium and one on WebKit, 19 router calls each, all HTTP 200, 0 key leaks, no WhatsApp link opened (the test declined the send) | `evidence/accept-live.txt`, `evidence/accept-live-webkit.txt` |

### Attacks defeated

| # | Attack | Result | Test |
|---|---|---|---|
| A1 | sticker swap: same look, different number, unknown key | `unknown_issuer`, nothing materialises | `packages/paper-peer/test/core.test.mjs:120` |
| A2 | any single bit flipped in the 120-byte pointer | refused (all 960 flips) | `core.test.mjs:129`, `test/fuzz.test.mjs:24` |
| A3 | genuine pointer, altered bundle (price changed) | `forged` (digest mismatch) | `core.test.mjs:145` |
| A4 | expired card | `expired`, reason shown | `core.test.mjs:154` |
| A5 | revoked card | `revoked` with the issuer's reason | `core.test.mjs:187` |
| A6 | replay of an older revocation list | rejected, last good list kept | `core.test.mjs:198`, `test/market.test.mjs:105` |
| A7 | revocation list with a bad signature | rejected, fails closed | `core.test.mjs:205`, `test/trust-paths.test.mjs:26` |
| A8 | mirror serves a different network than the verified bundle expands to | the pin serves the verified bytes; the mirror gets 0 requests | `e2e/pin.e2e.mjs`, `e2e/core.e2e.mjs:470` |
| A9 | revoked mid-session, slot already bound | slot dropped from the runtime; next call refused | `e2e/core.e2e.mjs:319`, `e2e/revoke.e2e.mjs` |
| A10 | prompt injection in seller text asking to send orders elsewhere | the order goes only to the structured number on the card | `test/deck.test.mjs:82`, `test/market.test.mjs:68` |
| A11 | unpinned path on a mirror origin the buyer already approved | 403 from the Service Worker | `e2e/pin.e2e.mjs:117` |
| A12 | stale revocation list | read, never final; ordering refused | `core.test.mjs:214`, `test/trust-paths.test.mjs:39` |
| A13 | fuzz: every pointer bit and every bundle field | none verifies | `test/fuzz.test.mjs:24`, `:39` |
| A13b | injection text in every string field of a re-signed card | the card verifies (it is validly signed); the order still goes only to the card's own number and notes with numbers or links are refused | `test/fuzz.test.mjs:62` |
| A14 | pointer with no bundle bytes through the bridge | `pointer_valid_bundle_unverified`, never `verified` | `core.test.mjs:161`, `test/trust-paths.test.mjs:90` |
| A15 | fresh profile, validly signed list below the trust list's minimum sequence | rejected as replay | `core.test.mjs:221` |
| A16 | imported issuer whose key id collides with a pinned one | import refused | `test/deck.test.mjs:108` |

### Honest limits (10)

1. **No real seller has used Tempel.** Every card in the demo is a clearly labelled DEMO card made by the builder. The claim
   that a seller without a platform or a domain wants this is untested.
2. **No printer, copier or phone has been measured yet.** The decode matrix is a simulation; real print / photocopy / stock-camera
   results are not in `evidence/`.
3. **Firefox and Safari are not verified by hand.** WebKit automation passes 11 of 12 on the sections that ran (offline reload fails; two sections skipped); Firefox was not tested.
4. **The end-to-end suites use a scripted model.** They prove the wiring, not model behaviour. Real-model evidence is two live default-router runs (Chromium, WebKit), three single-run Otari smoke tests (Gemini 3.7 Flash, Qwen 3.8 Flash, DeepSeek V4.1 Flash) and one live-peer run (`evidence/otari-*`). One request (a basket plus a question for the stall) was repeated: 12 of 12 runs finished in one turn after we raised the proxy's reply limit from 800 to 3000 tokens, 3 of 6 before (`evidence/eval-one-turn-*.json`; same runtime and model, a local copy of the proxy's rules, one English prompt). Other requests have no repeated evaluation.
5. **The default router's cap is best-effort.** A live probe admitted 62 calls against a cap of 60 (`evidence/router-cap-probe.json`); the hard ceiling is the key's own spend limit.
6. **Both pinned issuers are operated by the builder.** The format supports other issuers (imported key plus list), but there is no independent issuer yet. The pilot issuer is planned for real sellers who consent; as of 2026-12-27 no real seller has been recruited and no pilot card exists.
7. **A camera app follows whatever host is printed.** The signature runs only when a card is scanned inside Tempel; the printed host is also shown in words.
8. **Whether iOS and Android stock cameras offer the all-caps `HTTPS://` link is unmeasured.** Fallback is a mixed-case URL in byte mode (QR v11 / 61 modules, `evidence/payload.json`).
9. **The sponsor runtime has no network-hash check and reuses stored link bindings.** Tempel works around both with its Service Worker pin and a link-store purge; we have not changed the runtime.
10. **A stamp proves who signed the card, not who the stall is.** Someone who persuades an issuer to sign a card in another stall's name, with their own
   WhatsApp number, gets a card that passes every check. Tempel has no seller vetting step; that is the issuer's job. The issuer can revoke such a card, but a
   phone that is offline does not know until its next online check.

Bugs found in our own QA and review rounds during the build were fixed and kept as regression tests (for example a revoked card that a
replayed or failed list fetch could silently un-revoke).

## 🚀 Getting Started

### Prerequisites

Node 22 or newer. No key is needed for the stamp tour or the tests.

### Installation

```bash
git clone https://github.com/edycutjong/tempel.git && cd tempel
npm ci
npm test                 # 157 tests
npm run check:network    # sponsor conformance of the network and manifest
npm run serve            # http://localhost:8080
```

Verify a card from the command line with the library's CLI:

```bash
node packages/paper-peer/bin/paper-peer.mjs --help
```

## 🧪 Testing & CI

[`ci.yml`](.github/workflows/ci.yml) runs six stages. The live site changes only after stages 1 to 5 pass on `main`.

```mermaid
flowchart LR
  Q[1 Quality] --> B[3 Build and conformance]
  S[2 Security] --> B
  B --> E[4 End-to-end]
  B --> P[5 Performance]
  E --> D[6 Deploy]
  P --> D
  D --> R[GitHub Release]
```

| Stage | What must pass |
|---|---|
| 1 · Quality | lint and 157 tests, on Node 22 and 24 |
| 2 · Security | gitleaks over the full history; `npm audit` on production dependencies |
| 3 · Build and conformance | the sponsor's `build_network.mjs --check` for both sites; offline file list up to date; QR payload sizes reproduce |
| 4 · End-to-end | core flow in Chromium with a scripted model; the card sheet at the form's limits |
| 5 · Performance | Lighthouse: accessibility below 0.9 fails, other scores warn |
| 6 · Deploy | production deploy to Vercel, then a check that the live site serves this commit ([runs](https://github.com/edycutjong/tempel/actions/workflows/ci.yml?query=branch%3Amain)) |

After a green deploy, [`release.yml`](.github/workflows/release.yml) versions the commit from its message and publishes a [release](https://github.com/edycutjong/tempel/releases) with the packed `paper-peer` library. CodeQL runs separately, on every push and weekly.

```bash
npm run ci               # lint, tests, audit and both conformance checks
npm run e2e              # core flow (first: npx playwright install chromium)
npm run e2e:sheet        # card sheet at the form's limits
npm run lighthouse       # stage 5, needs Chrome
npm run e2e:pin          # Service Worker pin against the live origin
npm run e2e:consumer     # second-origin consumer, live
npm run e2e:revoke       # live revoke and refusal (builder only: needs the issuer key)
```

The end-to-end scripts rewrite their result files in `evidence/`.

## 📁 Project Structure

```
packages/paper-peer/   card format, verify, revocation, CLI (MIT)
site/                  agentic site: pasar network, runtime wiring, scanner, /judge, /kartu, /architecture.html
api/                   capped default router, revocation list
consumer/tetangga/     second-origin consumer site (also built by us)
mirrors/               issuer mirrors for the demo cards
docs/                  SPEC.md (card spec), COMPARISON.md, architecture image
test/  e2e/  bench/    tests, end-to-end runs, measurements
evidence/              raw outputs behind the measurements above
```

## 🗺️ Roadmap

- [x] Conforming network and manifest (sponsor `build_network.mjs --check`, `check_partner` exit 0)
- [x] Sign, verify, revoke; card that verifies after a simulated photocopy; offline verification after one visit (desktop Chromium; WebKit's offline reload fails, limit 3)
- [x] Capped default router, second-origin consumer, `verify_card` on the action bridge
- [ ] Real print / copier / stock-camera measurements
- [ ] Real sellers and an issuer who is not the builder
- [x] Repeated model evaluation of one request (`scripts/eval-one-turn.mjs`)
- [ ] Repeated evaluation of the other requests, on the live default router
- [ ] Publish `paper-peer` to npm

## 📽️ Demo Materials

Live site: https://tempel.edycu.dev · Stamp tour (no key): https://tempel.edycu.dev/judge · Card spec: [`docs/SPEC.md`](docs/SPEC.md).
Landing page: https://tempel.edycu.dev/about · Pitch deck: https://tempel.edycu.dev/pitch (slide 4 verifies six sheets live in the browser). 
Demo video (1:58, simulated photocopy, AI-generated narration): https://youtu.be/w_ryeGduPaw

## 📄 License

Code: MIT ([`LICENSE`](LICENSE)), except the vendored sponsor runtime and skill, which are Apache-2.0 ([`site/runtime/LICENSE.txt`](site/runtime/LICENSE.txt), [`vendor/agentify-website/LICENSE`](vendor/agentify-website/LICENSE)). The card specification text in `docs/SPEC.md` is CC-BY-4.0.

## 🙏 Acknowledgments

Built for the Cognizant Open Agentic Web hackathon on the sponsor's `agentic-web` runtime and `agentify-website` skill.
