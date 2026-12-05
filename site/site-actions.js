// The site's operations as actions the agents can call (agentify-website pattern). Each one
// wraps an App.page method the page itself uses. The runtime validates arguments against
// inputSchema and opens the confirmation dialog for the irreversible one. The runtime accepts a
// bounded JSON Schema subset (no "pattern"; runtime/actions.js checkSchema), so formats such as
// the pickup time are checked by App.page's own code.
import { App } from "./js/app.js";

const slot = { type: "integer", minimum: 1, maximum: 3, description: "Card slot 1-3 from website_cards_in_hand." };
const lines = {
  type: "array", minItems: 1, maxItems: 20,
  items: {
    type: "object", additionalProperties: false, required: ["slot", "item_id", "qty"],
    properties: {
      slot,
      item_id: { type: "string", minLength: 1, maxLength: 4, description: "Item id from website_card_offer for that slot." },
      qty: { type: "integer", minimum: 1, maximum: 50 },
    },
  },
};
const pickup = { type: "string", minLength: 16, maxLength: 16, description: "Pickup time in WIB, YYYY-MM-DDTHH:MM. Build the date from now_wib in website_cards_in_hand (you have no other clock)." };

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "cards_in_hand",
      description: "Read the up to 3 stall cards the buyer scanned: slot, state (verified, revoked, expired, forged, unknown_issuer, pointer_valid_bundle_unverified or empty), seller, issuer, capabilities, expiry, revocation status and the refusal reason, plus now_wib (the current date and time in WIB). Call it before using any card, in each turn that needs cards: the buyer can scan or remove cards on the page. Tries to re-check every card with its issuer first; the revocation fields say whether that succeeded.",
      effect: "read",
      availability: "local-only",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => { await App.ready; await App.page.refresh().catch(() => []); return App.page.cardsInHand(); },
    });
    actions.register({
      name: "card_offer",
      description: "Read one VERIFIED card's structured facts, limited to what the card's capabilities share: menu item ids, names and integer IDR prices with the date they were printed, opening hours, location, pre-order. Refuses for a card that is not verified. Changes nothing.",
      effect: "read",
      availability: "local-only",
      inputSchema: { type: "object", additionalProperties: false, required: ["slot"], properties: { slot } },
      execute: async (args) => { await App.ready; await App.page.refresh().catch(() => []); return App.page.cardOffer(args); },
    });
    actions.register({
      name: "plan_basket",
      description: "Total a basket in code: per-stall subtotals, grand total, whether it is within the budget, each stall's prices-as-printed date, and refusals (unverified card, unknown item, stall closed at the pickup time). Changes nothing and sends nothing.",
      effect: "read",
      availability: "local-only",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["items"],
        properties: { items: lines, budget_idr: { type: "integer", minimum: 0, maximum: 100000000 }, people: { type: "integer", minimum: 1, maximum: 100 }, pickup },
      },
      execute: async (args) => { await App.ready; await App.page.refresh().catch(() => []); return App.page.planBasket(args); },
    });
    actions.register({
      name: "send_order",
      description: "Send ONE stall's order as a WhatsApp message to the number printed on its verified card. Re-checks the card (signature, digest, expiry, revocation) first, refuses outside its opening hours. The browser shows the buyer the number, the message and the pickup before anything happens. Opens WhatsApp with the message; the BUYER presses send there, and only the seller's reply confirms anything. Say 'WhatsApp is open with your message' or 'tap the link', never 'sent' or 'confirmed'. Without the card's pre-order capability the pickup must be within 24 hours.",
      effect: "irreversible",
      availability: "local-only",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["slot", "items", "pickup"],
        properties: {
          slot,
          items: { ...lines, items: { ...lines.items, required: ["item_id", "qty"], properties: { item_id: lines.items.properties.item_id, qty: lines.items.properties.qty } } },
          pickup,
          note: { type: "string", maxLength: 140, description: "Optional short note for the seller. No links or phone numbers." },
        },
      },
      // `shown` = what the confirm dialog displayed for these exact args (site.js reviewDetails).
      execute: async (args) => { await App.ready; return App.page.sendOrder(args, { shown: App.page.takeShown(args) }); },
    });
  }
}

export const registerActions = SiteActions.registerActions;
