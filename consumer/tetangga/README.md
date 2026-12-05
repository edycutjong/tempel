# Tetangga — a second site that adopts Tempel

**Live:** https://tetangga.edycu.dev · **Network:** `https://tetangga.edycu.dev/tetangga` · a fictional demo noticeboard (RT 07).

Tetangga exists to show that Tempel is not one website. It is a separate agentified site, on its own
origin and its own Vercel project, that uses Tempel in the two ways an outside site can:

1. **Integrity layer, adopted.** The page carries its *own copy* of the open
   [`paper-peer`](../../packages/paper-peer) library (`vendor/paper-peer/`, drift-tested against the source) and
   verifies the demo card C1 itself, in the visitor's browser. From Tempel it takes **data only**, over HTTPS:
   the issuer list (`/trust/issuers.json`) and the issuer's signed revocation list
   (`/api/trust/revocations/<kid>`, CORS `*`). It loads no Tempel script or page to do this
   (`e2e/consumer.e2e.mjs` check A5). Buttons also run Tempel's own refusals: a tampered bundle (forged) and a
   revoked card.
2. **Called by / calling an agentic website.** Tetangga's agent calls Tempel's network
   `https://tempel.edycu.dev/pasar` as a **partner** (consent card first) and uses the one read Tempel's bridge
   shares with every site, `verify_card`, with and without the printed bundle text. Tetangga's own network is
   callable by other sites too (`check_partner.mjs` exits 0 on both).

It also **links the stall's agent from verified bytes only** (the way Tempel does): the page verifies the card,
expands the verified bundle itself and pins those bytes in a Service Worker on *this* origin under the stall's
network URL on `kartu-1.edycu.dev`. The sponsor runtime's fetches for that stall are answered from the pin (the
mirror receives zero requests for them); any other path on the mirror gets `403`. **This is the Service Worker
pin, not the weaker "expand and compare digests" alternative.** With no controlling Service Worker, or a card
that is not `verified`, nothing is linked.

## What it does not do

- It keeps **no pinned copy of the issuer list**. Trust in that list is trust in HTTPS to `tempel.edycu.dev`
  (the page prints the issuer key's SHA-256 fingerprint so a reader can compare). The library's word for the
  list's entries is `pinned`; that means "pinned by the list's publisher", not by this site.
- Revocation memory is only the highest list sequence number seen per issuer, in this browser's
  `localStorage` (anti-rollback). No offline mode. When the list cannot be reached the card is read but the
  revocation check fails closed (`not fresh`); linking the stall's agent for *reading* is still allowed in that
  state, as in Tempel (ordering, which Tetangga does not have, would not be).
- It sells nothing and takes no orders. The card and stall are fictional demo data issued by Tempel's demo issuer.
- A real language model's use of the tools is **not measured here**: the e2e uses a scripted model (below).
  A model that mis-copies the card text can only make the check fail (forged / unknown), never pass.

## Inference: bring your own key

`agent-manifest.json` has `llm_router.base_url = byok_router = https://api.otari.ai/api/v1` and no
`publisher_funded`. Tempel's capped publisher-funded router (`tempel.edycu.dev/api/llm`) answers only Tempel's
own origin (CORS pinned to it, and its budget is Tempel's), so a second site cannot honestly route there.
The visitor enters their own key in **⚙ AI model settings**; it stays in this origin's browser storage.

## Linked site: Tempel

- Partner network URL: `https://tempel.edycu.dev/pasar` (tool `pasar`, label "Tempel"; origin in `allowed_peers`).
- The consent card shows the partner's label, its host and the **first 140 characters** of the request, before
  anything is sent. **Always allow** skips the card for every partner on that host until the page is reloaded.
- The request is "Check this Tempel card with verify_card:" plus the card's kunci text, and the bundle text
  when asked to check it with its bundle. Both are printed on the card and carry no personal data, but together
  they are longer than 140 characters, so the card shows only the start; the partner receives the whole request
  (the runtime does not filter it).
- Tempel's network runs in this browser, on the visitor's key, and gets only the actions its own bridge shares
  with this site: `verify_card` (a read). It cannot see this page, the visitor's verdict or their link state.
  A partner call costs more tokens than the card's estimate.
- Without the printed bundle text, Tempel's bridge answers `pointer_valid_bundle_unverified` when the issuer's
  mirror is unreachable; with the mirror reachable it fetches the bundle bytes itself and may answer `verified`
  after checking them against the signed digest. It never says `verified` without bytes.
- What this site shares with other sites: one read, `get_site_state` (notices and the link to Tempel; no
  verdicts), through `bridge/bridge-actions.js` with `callerOrigins: ["*"]` because it returns only what the
  public page shows.

## Files

| Path | What |
| --- | --- |
| `index.html`, `styles.css` | the page and its assistant section (system fonts; nothing from another origin) |
| `js/verifier.js` | the card check: issuer list + signed revocation list → `paper-peer` `verifyCard` |
| `js/linker.js`, `js/sw-client.js`, `sw.js` | the link slot `warung_c1`, bound only after the card verified; the Service Worker pin gate |
| `js/page.js`, `js/view.js`, `js/app.js`, `js/site-data.js` | the page object (shared by the page and the agent), rendering with `textContent` only |
| `site.js`, `site-actions.js` | assistant mount (template) and the two read actions `get_site_state`, `check_card` |
| `tetangga.hocon` → `tetangga.network.json`, `agent-manifest.json`, `links.json`, `.well-known/`, `bridge/` | the network, built with the sponsor's `build_network.mjs` (never edited by hand) |
| `runtime/` | the sponsor runtime, a real copy byte-identical to `site/runtime` |
| `vendor/paper-peer/`, `demo/cards.json` | copies refreshed by `node scripts/sync-consumer-vendor.mjs`; drift-tested |
| `vercel.json` | strict CSP with `require-trusted-types-for 'script'`; CORS `*` only on the public agent files |
| `tests/` | the sponsor template's tests, pruned to this site |

## Checks

```shell
node vendor/agentify-website/scripts/build_network.mjs consumer/tetangga/tetangga.hocon --manifest consumer/tetangga/agent-manifest.json --check   # from build/
npm test                                   # unit + drift + the template's tests (consumer/tetangga/tests)
bash scripts/consumer-conformance.sh       # live check_partner runs -> evidence/consumer-conformance.txt
node e2e/consumer.e2e.mjs                  # live e2e -> evidence/consumer-e2e.json
```

The one build warning is deliberate: `link_slots` (the stall slot), which this page binds itself after verifying
the card. The same warning is why other sites that call Tetangga's network see an unbound `warung_c1` slot.

**What the e2e scripts, stated plainly:** only the language model (a Playwright route answers the router URL, so
no request reaches Otari). The page, the runtime boot, the consent cards (clicked in the DOM), Tempel's bridge
and `verify_card`, the Service Worker pin, the issuer list, the signed revocation list and the mirror are live.
