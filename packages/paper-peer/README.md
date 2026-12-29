# paper-peer

Sign, verify and revoke paper agent cards: a printed QR code that carries a seller's agent, checkable offline.
Zero dependencies (WebCrypto and `CompressionStream`). Node 22 or newer, or a current browser.

Not on npm yet. Install it from a clone of this repository:

```sh
npm install ./packages/paper-peer
npx paper-peer inspect "<text of the small QR>"
npx paper-peer verify "<text of the small QR>" --bundle "<text of the large QR>" --tempel
```

`--tempel` fetches Tempel's published issuer list and each issuer's live signed revocation list. `inspect` verifies nothing.
Without `--bundle` the answer is never "verified".

```js
import { verifyCard, pointerFromText, bundleFromText, issueCard } from "paper-peer";
```

A valid card proves **who signed it**, not who the stall is. No printer, copier or phone camera has been measured yet.

Card format: [docs/SPEC.md](https://github.com/edycutjong/tempel/blob/main/docs/SPEC.md) (CC-BY-4.0). Live demo: https://tempel.edycu.dev/judge
