// Shares Tempel's card check with every agentic website that runs the pasar network
// (agentify-website "Share reads"). It runs here, in a hidden frame on Tempel's origin, with
// Tempel's own code. It returns only public data printed on the card itself, so every site may
// call it ("*"). It cannot see anyone's cards in hand. No write is shared.
import { Market, issuersFromTrustList } from "../js/market.js";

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

  static async verifyCard(args) {
    const res = await fetch(new URL("../trust/issuers.json", import.meta.url), { cache: "no-cache" });
    const trust = res.ok ? await res.json() : { issuers: [] };
    const market = new Market({
      issuers: issuersFromTrustList(trust),
      fetchRevocationList: async (issuer) => {
        if (!issuer.revocation_url) return null;
        const r = await fetch(issuer.revocation_url, { cache: "no-store", credentials: "omit" });
        return r.ok ? r.json() : null;
      },
      fetchBundle: async (url) => {
        const r = await fetch(url, { credentials: "omit" });
        return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
      },
    });
    const v = await market.verify(args);
    return {
      state: v.state,
      checks: (v.checks || []).map(({ id, ok, detail }) => ({ id, ok, detail: detail ?? null })),
      seller: v.state === "verified" ? v.bundle.n : null,
      issuer: v.issuer?.name ?? null,
      kid: v.kid ?? null,
      card_id: v.card_id ?? null,
      expires: v.exp ? new Date(v.exp * 1000).toISOString().slice(0, 10) : null,
      revocation: v.revocation ? { status: v.revocation.status, as_of: v.revocation.asOf ?? null, reason: v.revocation.entry?.reason ?? null } : null,
      printed_host: v.printedHost ?? null,
      reason: v.reason ?? null,
    };
  }
}

export const registerActions = BridgeActions.registerActions;
