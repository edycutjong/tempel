// The page model ("App.page" in the agentify-website pattern): the board, the card pinned to it
// and the operations on both. The page's buttons and the agent's website_* tools call the SAME
// methods. No DOM in here: rendering is a `view` handed in by js/app.js, so this file runs in
// Node tests unchanged. Operations refuse bad input with {ok:false, reason} and change nothing.
import { SiteData } from "./site-data.js";
import { CardChecker } from "./verifier.js";

export const CARD_NAMES = Object.freeze(["c1", "c1_tampered", "c4_revoked"]);

export async function defaultLoadCards() {
  const res = await fetch(new URL("../demo/cards.json", import.meta.url), { credentials: "omit" });
  if (!res.ok) throw new Error(`demo cards answered ${res.status}`);
  return res.json();
}

export class Noticeboard {
  /**
   * @param {object} [deps]
   * @param {CardChecker} [deps.checker]
   * @param {()=>Promise<object>} [deps.loadCards]
   * @param {{render:Function, renderLink:Function}|null} [deps.view]
   */
  constructor({ checker = new CardChecker(), loadCards = defaultLoadCards, view = null } = {}) {
    this.checker = checker;
    this.loadCards = loadCards;
    this.view = view;
    this.cards = null;
    this.last = null; // { card, with_bundle, result }
    this.link = { linked: false, network_url: null };
  }

  async load() {
    this.cards ||= await this.loadCards();
    return this.cards;
  }

  catalogIds() { return [...CARD_NAMES]; }

  /** Re-verify the card pinned to the board. This is what the link slot calls before every use. */
  async verifyBoardCard({ withBundle = true } = {}) {
    const cards = await this.load();
    const result = await this.checker.check({ kunci: cards.c1.kunci_url, isi: cards.c1.b1 }, { withBundle });
    return result;
  }

  /**
   * Check one of the printed demo cards with the paper-peer library, in this browser.
   * c1 is the card pinned to the board; the other two are Tempel's own demo refusals.
   */
  async checkCard({ card = "c1", with_bundle = true } = {}) {
    if (!CARD_NAMES.includes(card)) return { ok: false, reason: `unknown card "${card}": use one of ${CARD_NAMES.join(", ")}` };
    const cards = await this.load();
    let result;
    try {
      result = await this.checker.check({ kunci: cards[card].kunci_url, isi: cards[card].b1 }, { withBundle: Boolean(with_bundle) });
    } catch (e) {
      // No issuer list means no verdict, and the page says so instead of guessing.
      const out = { ok: false, reason: `no verdict: ${String(e.message || e)}` };
      this.view?.renderError?.(out.reason);
      return out;
    }
    this.last = { card, with_bundle: Boolean(with_bundle), result };
    this.view?.render?.(card, Boolean(with_bundle), result, cards[card]);
    return { ok: true, card, with_bundle: Boolean(with_bundle), checked_by: "paper-peer library, in this browser", ...result };
  }

  setLink(link) {
    this.link = { linked: Boolean(link.linked), network_url: link.networkUrl ?? null };
    this.view?.renderLink?.(this.link);
  }

  /** The agent's read: public facts, the card's printed texts, the last verdict and the link state. */
  async getState() {
    const cards = await this.load();
    const c = cards.c1;
    return {
      ...SiteData.publicFacts(),
      card_on_board: { name: "c1", label: c.label, printed_name: c.seller, kunci_text: c.t1, bundle_text: c.b1, note: "Printed text of both QR codes. Demo card issued by Tempel's demo issuer." },
      last_check: this.last ? { card: this.last.card, with_bundle: this.last.with_bundle, state: this.last.result.state, seller: this.last.result.seller } : null,
      stall_link: this.link.linked ? { linked: true, how: "only after the card verified on this page; files served from a Service Worker pin of the verified bytes" } : { linked: false },
    };
  }
}
