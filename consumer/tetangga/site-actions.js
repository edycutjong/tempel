// Registers this website's operations with the agent runtime. agent-manifest.json loads this
// module through "actions.module"; only the names in "actions.agentTools" become model tools,
// called website_<name>. Both actions only read: nothing here changes anything on the page's
// data (check_card redraws the verdict the visitor sees, which is the page's own button too).
import { App } from "./js/app.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.checkCardAction());
  }

  static readStateAction() {
    return {
      name: "get_site_state",
      description: "Read the noticeboard: the neighbourhood, the notices, the printed texts of the Tempel card pinned to the board (the kunci text and the bundle text), the last verdict this page reached, whether the stall's agent is linked, and the link to Tempel's page. Call it before answering about the board and before asking Tempel to check the card, and again in each turn that needs it. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: SiteActions.readState,
    };
  }

  static readState() {
    return App.page.getState();
  }

  static checkCardAction() {
    return {
      name: "check_card",
      description: "Check a printed Tempel demo card with the paper-peer library, in the visitor's browser, against the issuer list and the issuer's signed revocation list that Tempel publishes. Returns the state (verified, pointer_valid_bundle_unverified, forged, unknown_issuer, expired, revoked), each check, the issuer and the digest comparison. Use card c1 for the card on the board; c1_tampered and c4_revoked are Tempel's own refusal examples, only when the visitor asks for them. with_bundle false checks the signed pointer without the printed bundle, which can never be verified. Changes nothing but the verdict shown on the page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          card: { type: "string", enum: App.page.catalogIds(), description: "Which printed demo card. Default c1, the card on the board." },
          with_bundle: { type: "boolean", description: "Check with the printed bundle text (default true) or the signed pointer alone." },
        },
      },
      execute: SiteActions.checkCard,
    };
  }

  static checkCard(args) {
    return App.page.checkCard(args);
  }
}

export const registerActions = SiteActions.registerActions;
