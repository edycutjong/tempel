// The one read this site shares with other agent sites, through its action bridge. When another
// site's assistant runs this network, the bridge loads this file in a hidden frame on THIS origin,
// which has no page. It returns only what the public page shows (the notices and the link to
// Tempel), so every site may call it ("*"). It cannot see the visitor's verdict or link state.
import { SiteData } from "../js/site-data.js";

class BridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register(BridgeActions.readStateAction());
  }

  static readStateAction() {
    return {
      name: "get_site_state",
      description: "Read the public noticeboard: the neighbourhood, the notices and the link to Tempel's page. The Tempel card on the board is named but not checked here: the visitor's own page does that. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: BridgeActions.readState,
    };
  }

  static readState() {
    return SiteData.publicFacts();
  }
}

export const registerActions = BridgeActions.registerActions;
