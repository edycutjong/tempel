# What exists today → what's new here

Source for every "today" cell: the one-line description each team published in the sponsor's site list
(`docs/agentic_websites.md` in `cognizant-ai-labs/agentic-web`, read 2026-12-01) and, where noted,
a non-JavaScript fetch of the site for context. We did not run these sites against Tempel's cards, we did not audit their code, and
a non-JavaScript fetch of a single-page app can miss features. If a cell is wrong, the team's own page wins.

| Site | What it does today (their words, shortened) | What Tempel adds | What we did not verify |
|---|---|---|---|
| **NandaSeal Trust Studio** | Signs and verifies `agent-manifest.json` and `.network.json` in the browser with WebCrypto ECDSA P-256, detects 1-byte tampering, audits conformance, offers a `<nanda-seal>` badge | The signature covers a *seller bundle printed on paper*, the verifier runs inside the agent that then talks to the seller, and an issuer can revoke so every photocopy is refused | whether NandaSeal has any revocation or paper path; our read of it is from the list row only |
| **Gatehouse** | Nightly crawl of the list, its open PRs and the NANDA Index; a passport per site (14 checks, an injection scan, a SHA-256 fingerprint); letting a site in pins the fingerprint and re-asks if the files change | Discovery with no crawl and no domain: the entry is the card in the buyer's hand, and a card is verified before anything is pinned | whether Gatehouse can ingest anything that is not a published URL |
| **Agent Atlas** | Directory and conformance checker for agentic websites, found by what they do; also an MCP server | A seller with no domain is not in any directory, so Tempel does not build one: the card is the listing. Tempel also exposes `verify_card` on the action bridge so a directory like Atlas could call it | Atlas's internals; whether it can list a seller who has no URL |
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
- The field has a crowded trust and verification lane (our reading of the 51 listed rows: roughly 14 sit there — NandaSeal, Pinned, AegisWeave, TrustDesk, Gatehouse, Agent Atlas, Rayo, FactGate, AgentGuard, Agent Customs, RungLab Trust Peer, ScopeGate Studio, Agent Crash Test, Brief Desk); a judge who sees "signed manifest" will see many.
  The difference we rely on is paper plus revocation, shown on the live `/judge` stamp tour and in the end-to-end evidence.
- A signed QR is still a signed link plus a bundle; what is novel is that the bundle and the signature travel together and
  survive a photocopy, not the cryptography itself (plain ECDSA P-256 via WebCrypto).
