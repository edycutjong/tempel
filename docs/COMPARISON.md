# What exists today → what's new here

Source for every "today" cell: the one-line description each team published in the sponsor's site list
(`docs/agentic_websites.md` in `cognizant-ai-labs/agentic-web`, read 2026-12-01; the first five rows added 2026-12-27 from the list plus each project's own page or README). We did not run these sites against Tempel's cards, we did not audit their code. Our reading of a
single-page app from its list row alone can miss features. If a cell is wrong, the team's own page wins.

| Site | What it does today (their words, shortened) | What Tempel adds | What we did not verify |
|---|---|---|---|
| **Shopfront Kit** | "Give any WhatsApp business an agent in 10 minutes": turns a price list, prices and hours into a conforming agentic site to upload to any static host; private haggling limit; booking requests the owner confirms; no key needed for the built-in chat | No site to host or keep online: the signed menu travels on the paper and is checked before the agent runs. Shopfront Kit is easier for a seller to start alone, and its prices can change without reprinting | whether any real business uses it; its three demo shops are fictional. We did not run the generator |
| **Chit** | A signed, limited, expiring permission a brand gives its agent; each site checks signature, chain, limits and uses; the issuer can revoke it and "every copy is refused"; MIT library | A card for a *seller*, on paper, from someone with no domain (Chit's keys live on each signer's domain). **Chit already has revocable signed objects, so revocation is not what is new in Tempel** | we read its README and list row; we did not run its checks |
| **Firm Offer** | Each shop's server signs a stock, price and delivery offer with an expiry; code on the page checks it; outcomes go into a hash-chained public ledger | The seller runs no server. In return Tempel is weaker on freshness: a printed price is as old as the card, a Firm Offer comes from live stock | whether a shop without its own domain could take part |
| **PQ Agent Trust** | Each agent site publishes a card signed with Ed25519 and ML-DSA-65; the caller pins the signer and refuses a hijacked partner; its README says key rotation has no revocation | The card is printed and works for a seller with nowhere to publish a file. PQ Agent Trust's signatures are post-quantum; Tempel's (ECDSA P-256) are not | we read its README and list row only |
| **Lantern Lane** | A made-up Taiwanese night market where every stall has its own agentic site; a guide asks the stalls after consent and plans a food crawl | A stall takes part without a site, and the buyer can check the card in front of them. Lantern Lane serves tourists better today: dietary labels, allergens and order lines in Chinese | whether a stall could join without publishing a site |
| **NandaSeal Trust Studio** | Signs and verifies `agent-manifest.json` and `.network.json` in the browser with WebCrypto ECDSA P-256, detects 1-byte tampering, audits conformance, offers a `<nanda-seal>` badge | The signature covers a *seller bundle printed on paper*, the verifier runs inside the agent that then talks to the seller, and an issuer can revoke so every photocopy is refused | whether NandaSeal has any revocation or paper path; our read of it is from the list row only |
| **Gatehouse** | Nightly crawl of the list, its open PRs and the NANDA Index; a passport per site (14 checks, an injection scan, a SHA-256 fingerprint); letting a site in pins the fingerprint and re-asks if the files change | Discovery with no crawl and no domain: the entry is the card in the buyer's hand, and a card is verified before anything is pinned | whether Gatehouse can ingest anything that is not a published URL |
| **Agent Atlas** | Directory and conformance checker for agentic websites, found by what they do; also an MCP server | A seller with no domain has no URL to list, so Tempel does not build one: the card is the listing. Tempel also exposes `verify_card` on the action bridge so a directory like Atlas could call it | Atlas's internals; whether it can list a seller who has no URL |
| **Pinned** | A "lock file" for agent networks: indexes published networks, 17 checks, a reach grade, change detection, a drop-in pin guard, an MCP server | Pinning for a network that exists only as signed bytes on paper (the Service Worker serves the expansion of the verified bundle, so a changed mirror gets 0 requests), plus revocation | whether Pinned could pin a card-derived network |
| **Kasirku — Rumah Arny** | A public agentic storefront for a real Indonesian shop (2,000+ products): browse, build a cart, submit a reseller order after a confirmation dialog, on the visitor's own AI key; callable by peers | The opposite starting point: a seller with no platform and no domain. Order handoff only to the number on a signed card, behind the runtime's confirm. Kasirku is a *real shop with real products*; Tempel is not | **Tempel's claim that sellers without a platform want this is untested with any real seller.** Kasirku has real data and Tempel has demo cards |

## How to read the difference

- **Gatehouse and Pinned** crawl or index networks already published at a URL; **NandaSeal** verifies manifest files in the browser (we did not check whether they must be published). Tempel's card
  carries what a verifier needs inside the paper, so the check works for something that was never published.
- **Directories** (Agent Atlas, Gatehouse) answer "which sites exist"; whether Atlas can list a seller with no URL is unverified. Tempel answers "this sheet in my hand
  — is it genuine, is it still valid, and can I talk to it".
- **Storefronts** (Kasirku) are one seller's site. Tempel is a format plus a verifier: any issuer can sign cards for any
  seller, and any other agentic site can call `verify_card`.

## Where we are weaker

- No real seller, no issuer other than the builder, no measured printer / copier / phone results (README, "Honest limits").
- The field has a crowded trust and verification lane. The list grew from 51 sites (2026-12-01) to 358 (2026-12-27); 83 of the 358 descriptions use a signing,
  trust, pinning or conformance word (a keyword count, not a review of each site). We found no other printed or offline seller card in a keyword search of those rows; one we missed may exist.
  Re-checked 2026-12-29 (407 rows): still no other seller card, but two entries come close. [Patok](https://github.com/Faiz-abdurrachman/patok-agentic-web) makes an offline
  QR claim card that needs no domain and can be revoked; it carries a SHA-256 digest of a farm-lot claim, not a signature (its code lists signatures as queued for v2) and not a
  seller's agent. MetroPass describes scannable QR vouchers with ECDSA P-256 receipts (read from its list entry only).
  The difference we rely on is paper. Signatures and revocation exist elsewhere on the list (Chit has both).
- Why not give the stall a free website? For a seller who will keep one running, a site is better: it can change prices and needs no issuer. But the buyer
  still reaches it through a link or sticker at the stall, and nothing on that sticker shows who put it there. Tempel's card can be checked, if the buyer scans it inside
  Tempel; a stock camera follows whatever host is printed (README, limit 7).
- The seller cannot join alone. An issuer must sign the card, and nothing in Tempel checks that the issuer signed it for the right person (README, limit 10).
- The stall's agent has no tools. It answers from the signed card and nothing else, so it cannot know today's stock.
- A signed QR is still a signed link plus a bundle; what we add is that the bundle and the signature travel together
  on paper. Surviving a photocopy is simulated so far, not measured, and the cryptography is not new (plain ECDSA P-256 via WebCrypto).
