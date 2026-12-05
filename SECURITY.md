# Security policy

Tempel verifies signed paper cards in the browser and never holds a seller secret.
The security-relevant surfaces are the card format (`docs/SPEC.md`), the verifier
(`packages/paper-peer`), the Service Worker pin (`site/sw.js`), the revocation read
(`api/trust/`) and the capped default router (`api/llm/`).

## Reporting a vulnerability

Please open a **private security advisory** on this repository
(Security → Report a vulnerability). Do not file a public issue for anything that
lets a forged, tampered or revoked card pass verification, or that leaks a key.

What helps: the card text or bytes, the browser, and what you expected vs saw.

## Known limits (stated, not hidden)

- The default router's per-device/IP/day counters are best-effort (eventually consistent
  cache). The hard ceiling is the provider key's own spend limit.
- Photocopy survival of the isi QR is measured in simulation only until real print rows exist
  (see README, Engineering Rigor).
- Issuer private keys live outside this repository; this repo contains public keys only.
