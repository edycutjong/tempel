// The noticeboard's public data. Plain data, no DOM: the page, the site actions and the
// bridge (a hidden frame with no page) all import it.
//
// Everything here is fictional DEMO data. The one real thing on the board is the Tempel
// demo card C1: its signature, bundle and revocation status are checked, not assumed.
export class SiteData {
  static NEIGHBOURHOOD = "RT 07 / RW 03, Kampung Contoh (fictional demo neighbourhood)";

  /** Notices on the board. `card` names the Tempel card pinned to it, if any. */
  static NOTICES = Object.freeze([
    Object.freeze({ id: "n1", title: "Kerja bakti", text: "Neighbourhood clean-up, Sunday 07:00, bring a broom.", card: null }),
    Object.freeze({ id: "n2", title: "Warung recommended by the neighbours", text: "Nasi Uduk Bu Sari (DEMO), breakfast stall at the corner. Its printed Tempel card is pinned below.", card: "c1" }),
    Object.freeze({ id: "n3", title: "Posyandu", text: "Health post is open on the first Tuesday of the month.", card: null }),
  ]);

  /** Where the partner's own page lives; the agent gives this link, never the network URL. */
  static TEMPEL_PAGE = "https://tempel.edycu.dev/";
  static TEMPEL_NETWORK = "https://tempel.edycu.dev/pasar";

  /** What the board can say without the page's cards: public facts only. */
  static publicFacts() {
    return {
      neighbourhood: SiteData.NEIGHBOURHOOD,
      notices: SiteData.NOTICES.map((n) => ({ id: n.id, title: n.title, text: n.text, tempel_card: n.card })),
      tempel_page: SiteData.TEMPEL_PAGE,
      note: "Fictional demo data. The one real item is Tempel's demo card C1 (Nasi Uduk Bu Sari, DEMO).",
    };
  }
}
