// Shares Tempel's card check with every agentic website that runs the pasar network
// (agentify-website "Share reads"). It runs here, in a hidden frame on Tempel's origin, with
// Tempel's own code. It returns only public data printed on the card itself, so every site may
// call it ("*"). It cannot see anyone's cards in hand. No write is shared.
import { Market, issuersFromTrustList, httpRevocationFetcher, localSeqStore, localListStore, readBounded } from "../js/market.js";

class BridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register({
      name: "verify_card",
      description: "Check a Tempel paper card: its signature against Tempel's pinned issuers, expiry, the issuer's signed revocation list and, when the printed bundle text (B1:...) is given or the issuer's mirror has it, the bundle's digest. Input: the kunci text (T1:... or the printed .../K/... URL) and optionally the bundle text. Returns state (verified, revoked, expired, forged, unknown_issuer, pointer_valid_bundle_unverified), the checks, seller name, issuer and expiry. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object", additionalProperties: false, required: ["text"],
        properties: {
          text: { type: "string", minLength: 4, maxLength: 400, description: "The card's kunci: T1:... or https://tempel.edycu.dev/K/..." },
          bundle: { type: "string", minLength: 4, maxLength: 2000, description: "Optional bundle text B1:... from the card's second QR." },
        },
      },
      execute: BridgeActions.verifyCard,
    });
  }

  // Same fetcher and anti-rollback store as the page (this frame is on Tempel's origin), so a
  // replayed older list is refused here too and a Service Worker offline copy is reported as one.
  // The trust list is fetched once per 5 minutes per frame, not once per call.
  static trust = null;
  static trustAt = 0;
  static async makeMarket() {
    if (!BridgeActions.trust || Date.now() - BridgeActions.trustAt > 300_000) {
      const res = await fetch(new URL("../trust/issuers.json", import.meta.url), { cache: "no-cache" });
      BridgeActions.trust = res.ok ? await res.json() : { issuers: [] };
      BridgeActions.trustAt = res.ok ? Date.now() : 0;
    }
    const trust = BridgeActions.trust;
    return new Market({
      issuers: issuersFromTrustList(trust),
      fetchRevocationList: httpRevocationFetcher(),
      seqStore: localSeqStore(),
      listStore: localListStore(),
      fetchBundle: async (url) => {
        return readBounded(await fetch(url, { credentials: "omit" }));
      },
    });
  }

  static async verifyCard(args) {
    const market = await BridgeActions.makeMarket();
    const v = await market.verify(args);
    return {
      state: v.state,
      checks: (v.checks || []).map(({ id, ok, detail }) => ({ id, ok, detail: detail ?? null })),
      seller: v.state === "verified" ? v.bundle.n : null,
      issuer: v.issuer?.name ?? null,
      kid: v.kid ?? null,
      card_id: v.card_id ?? null,
      expires: v.exp ? new Date(v.exp * 1000).toISOString().slice(0, 10) : null,
      revocation: v.revocation ? { status: v.revocation.status, source: v.revocation.source ?? null, offline_copy: Boolean(v.revocation.cached), as_of: v.revocation.asOf ?? null, reason: v.revocation.entry?.reason ?? null } : null,
      printed_host: v.printedHost ?? null,
      reason: v.reason ?? null,
    };
  }
}

export { BridgeActions };
export const registerActions = BridgeActions.registerActions;
