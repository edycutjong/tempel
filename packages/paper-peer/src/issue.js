// Issuing: bundle → bytes on paper → digest → signed pointer. Plus where a card lives.
import { fromHex, hex, trimTrailing } from "./codecs.js";
import { bundleDigest, bundleToText, encodeBundle } from "./bundle.js";
import { kidOf } from "./crypto.js";
import { pointerToText, pointerToUrl, signPointer } from "./card.js";

export async function issueCard({ privateKey, spki, bundle, caps, iat, exp, cardId = null, mirrorIndex = 0, url = null, kunciPrefix = undefined }) {
  const bundleBytes = await encodeBundle(bundle);
  const digest = await bundleDigest(bundleBytes);
  const kid = await kidOf(spki);
  const id = cardId ? (typeof cardId === "string" ? fromHex(cardId) : cardId) : globalThis.crypto.getRandomValues(new Uint8Array(8));
  const pointerBytes = await signPointer(privateKey, { kid, cardId: id, iat, exp, caps, digest, mirrorIndex, bundleOnPaper: true, url });
  return {
    cardId: hex(id),
    kid: hex(kid),
    pointerBytes,
    bundleBytes,
    kunciUrl: pointerToUrl(pointerBytes, kunciPrefix),
    t1: pointerToText(pointerBytes),
    b1: bundleToText(bundleBytes),
  };
}

/** Network URL the sponsor runtime is pointed at for a hosted card (dir + network name). */
export function mirrorNetworkUrl(mirrorBase, cardIdHex) {
  return `${trimTrailing(mirrorBase, "/")}/c/${cardIdHex}/lapak`;
}

/** Hostless / sandbox cards pin under a reserved virtual path on the slot's own origin. */
export function virtualNetworkUrl(slot, cardIdHex, { hostForSlot = (n) => `kartu-${n}.edycu.dev` } = {}) {
  if (![1, 2, 3].includes(slot)) throw new Error("slot must be 1-3");
  return `https://${hostForSlot(slot)}/p/${cardIdHex}/lapak`;
}

/** Resolve the mirror base for a verified pointer: explicit URL wins, else issuer.mirrors[index]. */
export function mirrorBaseFor(pointer, issuer) {
  if (pointer.url) return trimTrailing(pointer.url, "/");
  return issuer?.mirrors?.[pointer.mirrorIndex] ?? null;
}
