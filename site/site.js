// Mounts the assistant inside the existing page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from assistant-section.html.
// From the agentify-website template (site.js), filled in for Tempel: the page object,
// the WhatsApp order dialog, and Tempel's runtime wiring (card-slot resolver, consent
// wrapper, Service Worker pin gate) installed right after boot.
import { App } from "./js/app.js";
import { ensureServiceWorker, wireEngine } from "./js/runtime-wiring.js";
import { watchCardLinks } from "./js/chat-links.js";

/**
 * Boots the browser runtime in the page's assistant section.
 *
 * It points the runtime at this folder, so the manifest, network and actions load from
 * the same place as the page. Before each irreversible action, it shows its own
 * confirmation dialog, written for the visitor.
 */
export class AssistantMount {
  /**
   * The first chat message once the visitor has a key: what the assistant can do here.
   */
  static GREETING = "Scan up to 3 stall cards. I read only cards that verified: what they sell, prices as printed, hours — and I total a basket for your budget, which you can send to each stall on WhatsApp.";

  /**
   * The confirmation dialog's words for each irreversible action. Name each button after
   * what it does, so that "Cancel" never has two meanings. With no irreversible action,
   * leave this empty.
   */
  static DIALOGS = {
    "send_order": {
      title: "Send this order to the stall on WhatsApp?",
      sentence: "WhatsApp opens with this message to the number printed on the verified card. You send it; the seller replies there. Nothing is confirmed until they do.",
      confirm: "Open WhatsApp with this message",
      decline: "Don't send",
    },
  };

  /**
   * Boot the runtime and report the result in the status line.
   *
   * :return: The runtime engine, or null when boot failed.
   */
  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      // Load the runtime here, so a missing or broken runtime is reported too.
      const { boot } = await import("./runtime/index.js");
      watchCardLinks(document.querySelector("#agent-app"));
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      AssistantMount.engine = booted.engine;
      // Tempel's pin gate must control the page before any peer is fetched.
      // If it fails (no Service Worker in this browser), every hook below is still installed:
      // onLinkRequired then refuses to link any card (fail closed) instead of the runtime's defaults.
      try { await ensureServiceWorker(new URL("sw.js", siteBase).pathname); } catch (swError) { console.error("Tempel Service Worker unavailable", swError); }
      await App.ready;
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      AssistantMount.defaultConsent = booted.engine.onConsent;
      booted.engine.onConsent = AssistantMount.consent;
      // After the template's consent hook, so Tempel's wrapper runs first (never "always").
      // The /judge page's "try the gate directly" buttons use the same review dialog.
      window.__tempelReview = AssistantMount.review;
      window.__tempelEngine = booted.engine;
      AssistantMount.wiring = wireEngine(booted.engine, App.page, { log: (e) => { const l = (window.__tempelLog ||= []); l.push(e); if (l.length > 500) l.splice(0, l.length - 500); } });
      // Without a key the chat cannot answer yet. This is the same test as the
      // runtime's "API key required" badge in runtime/ui.js.
      const needsKey = !booted.engine.mockLLM
        && !booted.engine.publisherFundedLLM
        && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
      status.textContent = needsKey
        ? "Assistant needs your AI provider key. Add it in AI model settings below."
        : "Assistant connected to this page.";
      if (!needsKey) {
        AssistantMount.greet();
      }
      return booted.engine;
    } catch (error) {
      // The page must keep working without the assistant.
      status.textContent = "The assistant could not load. You can still use the page directly.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Replace the runtime's general first chat message with GREETING. "New chat" keeps the
   * first message, so the greeting stays for the whole visit.
   */
  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) {
      first.textContent = AssistantMount.GREETING;
    }
  }

  /**
   * Ask the visitor to confirm actions before they run. One of this page's actions listed
   * in DIALOGS gets this page's dialog. Anything else, such as a partner site's action,
   * gets the runtime's own dialog.
   *
   * :param items: The actions waiting for confirmation, each with action, origin, effect
   *   and arguments.
   * :return: True when the visitor confirms.
   * :raises Error: The site's reason, when its own check refuses the action, or when a
   *   chat form bundles one of this page's DIALOGS actions with other actions.
   */
  static async review(items) {
    let confirmed = false;
    const pageOrigin = new URL(document.URL).origin;
    // This page's dialog shows one action with its details and runs the site's own check.
    // A chat form that bundles such an action with others would skip both, so nothing
    // runs.
    if (items.length > 1) {
      for (const item of items) {
        if (item.origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, item.action)) {
          throw new Error(`Nothing ran. "${AssistantMount.DIALOGS[item.action].confirm}" needs its own confirmation, so ask the assistant to do that on its own.`);
        }
      }
    }
    // A partner's action can have the same name as one of this page's. It gets the
    // runtime's dialog, which names the partner's origin, and this page's check never runs.
    const own = items.length === 1 && items[0].origin === pageOrigin;
    if (own && Object.hasOwn(AssistantMount.DIALOGS, items[0].action)) {
      const content = AssistantMount.dialogContent(items[0]);
      if (content.refusal) {
        // A dialog would offer a button that cannot work. The runtime runs nothing
        // and gives the agent this reason as an "Error from tool" message.
        throw new Error(content.refusal);
      }
      confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
    } else {
      confirmed = await AssistantMount.defaultReview(items);
    }
    AssistantMount.keepFocusInChat();
    return confirmed;
  }

  /**
   * Ask the visitor, with the runtime's consent card, whether to contact a partner site.
   * Focus the card while it waits, then put focus back in the chat.
   *
   * :param info: What the card shows, such as the partner's label and host and the request.
   * :return: The card's answer, unchanged: "allow", "always" or "decline". The runtime
   *   allows the call when this returns nothing.
   */
  static async consent(info) {
    // A card peer (lapak_n) gets Tempel's own consent card: seller, issuer and card id from the
    // VERIFIED card bound to that slot, "Allow once" / "Decline", never "always" (Tempel's wiring
    // also turns any "always" into a one-time allow). Any other peer gets the runtime's card.
    if (!info.card) {
      const answer = AssistantMount.defaultConsent(info);
      AssistantMount.focusConsentCard();
      const decision = await answer;
      AssistantMount.keepFocusInChat();
      return decision;
    }
    const decision = await new Promise((resolve) => AssistantMount.cardConsent(info, resolve));
    AssistantMount.keepFocusInChat();
    return decision;
  }

  /**
   * Render the per-card consent card in the chat. DOM only (Trusted Types).
   *
   * :param info: The runtime's consent info plus info.card {slot, seller, issuer, issuerClass, card_id}.
   * :param resolve: Receives "allow" or "decline".
   */
  static cardConsent(info, resolve) {
    const msgs = document.querySelector("#ns-msgs");
    const c = info.card;
    const box = document.createElement("div");
    box.className = "ns-msg bot ns-consent tempel-consent";
    box.setAttribute("role", "group");
    const title = document.createElement("div");
    title.className = "ns-consent-title";
    title.textContent = `Ask ${c.seller}'s own agent?`;
    box.setAttribute("aria-label", title.textContent);
    const facts = document.createElement("dl");
    facts.className = "tempel-consent-facts";
    for (const [k, v] of [["Card", `${c.card_id} (slot ${c.slot})`], ["Issuer", `${c.issuer}${c.issuerClass === "pinned" ? "" : c.issuerClass === "local" ? " — sandbox, this tab" : " — imported"}`], ["Runs", "from the verified card's own bytes, pinned in this browser"]]) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      facts.append(dt, dd);
    }
    box.append(title, facts);
    if (info.requestText) {
      const req = document.createElement("div");
      req.className = "ns-consent-req";
      req.textContent = `“${info.requestText.slice(0, 160)}”`;
      box.append(req);
    }
    const actions = document.createElement("div");
    actions.className = "ns-consent-actions";
    const answer = (d) => {
      const done = document.createElement("div");
      done.className = "ns-consent-done";
      done.textContent = d === "allow" ? "✓ Allowed once" : d === "card-visit" ? "✓ Allowed for this card until you close the tab" : "✕ Declined";
      actions.replaceWith(done);
      resolve(d);
    };
    const allow = document.createElement("button");
    allow.type = "button";
    allow.textContent = "Allow once";
    allow.dataset.d = "allow";
    allow.addEventListener("click", () => answer("allow"), { once: true });
    const decline = document.createElement("button");
    decline.type = "button";
    decline.className = "ghost";
    decline.textContent = "Decline";
    decline.dataset.d = "decline";
    decline.addEventListener("click", () => answer("decline"), { once: true });
    // Remembered per CARD in Tempel's wiring (never the runtime's per-host "always"); dropped the
    // moment the card is revoked, expires or leaves the hand, and every call is still re-checked.
    const visit = document.createElement("button");
    visit.type = "button";
    visit.className = "ghost";
    visit.textContent = "Allow this card for this visit";
    visit.dataset.d = "card-visit";
    visit.addEventListener("click", () => answer("card-visit"), { once: true });
    actions.append(allow, visit, decline);
    box.append(actions);
    if (!msgs) { resolve("decline"); return; }
    msgs.append(box);
    msgs.scrollTop = msgs.scrollHeight;
    title.tabIndex = -1;
    const active = document.activeElement;
    if (!active || active === document.body || active.closest("#agent-app")) title.focus();
  }

  /**
   * Name the newest consent card after its title, for screen readers. Move focus to that
   * title when focus is in the chat or on the page body, not from the page's own form.
   */
  static focusConsentCard() {
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const card = cards[cards.length - 1];
    const title = card ? card.querySelector(".ns-consent-title") : null;
    if (!title) {
      return;
    }
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", title.textContent);
    // A visitor typing in the page's own form keeps focus, and their keystrokes.
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest("#agent-app")) {
      return;
    }
    // tabIndex -1 lets the title take focus. Enter cannot activate a title, so a stray
    // Enter answers nothing.
    title.tabIndex = -1;
    title.focus();
  }

  /**
   * Work out what the dialog says for one action: its words from DIALOGS, the readable
   * details and the exact call. This is plain data, so tests can check it.
   *
   * :param item: An action waiting for confirmation, with action, origin, effect and
   *   arguments.
   * :return: The title, sentence, button labels, details, exact call text and the
   *   site's refusal, if any.
   */
  static dialogContent(item) {
    let details = {};
    try {
      details = AssistantMount.reviewDetails(item.action, item.arguments) || {};
    } catch (error) {
      // The dialog then opens the exact call, and the visitor decides.
      console.error("Could not add details to the confirmation dialog", error);
    }
    return {
      ...AssistantMount.DIALOGS[item.action],
      details: details,
      refusal: details.refusal,
      exact: `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`,
    };
  }

  /**
   * Give the readable details of one irreversible action, such as items, total, name,
   * email and what undoing it would cost, from the page's own read-only operations, so
   * no rule is copied here. When the operation's own check refuses the call, return
   * {refusal: reason}, and review() opens no dialog.
   *
   * :param action: The action name.
   * :param args: The action's arguments.
   * :return: Details by label, {refusal: reason}, or {} when the action has none.
   */
  static reviewDetails(action, args) {
    if (action === "send_order") {
      const check = App.page.prepareOrder(args);
      if (!check.ok) {
        return { refusal: check.reason };
      }
      // Bind the send to exactly this: sendOrder refuses if the card, number or message differ.
      App.page.noteShown(args, check);
      return {
        "Stall": `${check.seller} (card ${check.card_id}, ${check.issuer})`,
        "WhatsApp number on the verified card": check.to,
        "Message": check.message,
        "Pickup": check.pickup_words || "not given",
        "Prices": `as printed on the card on ${check.prices_as_printed}`,
      };
    }
    return {};
  }

  /**
   * Open the confirmation dialog: a question, a plain sentence, the readable details,
   * the exact call under "Technical details", and two buttons.
   *
   * :param content: What the dialog says, from dialogContent().
   * :param resolve: Receives true when the visitor confirms, and false otherwise.
   */
  static openDialog(content, resolve) {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");
    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = content.title;
    // Start on the heading, which Enter cannot activate, so a stray Enter confirms nothing.
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement("p");
    sentence.textContent = content.sentence;
    dialog.append(heading, sentence);
    const exact = document.createElement("details");
    const exactLabel = document.createElement("summary");
    exactLabel.textContent = "Technical details";
    const exactText = document.createElement("pre");
    exactText.textContent = content.exact;
    exact.append(exactLabel, exactText);
    const entries = Object.entries(content.details);
    if (entries.length) {
      const list = document.createElement("dl");
      for (const [label, value] of entries) {
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = String(value);
        list.append(term, description);
      }
      dialog.append(list);
    } else {
      // Without readable details, open the exact call, so the visitor still sees it.
      exact.open = true;
    }
    const confirmButton = document.createElement("button");
    confirmButton.textContent = content.confirm;
    confirmButton.addEventListener("click", dialog.close.bind(dialog, "confirm"));
    const declineButton = document.createElement("button");
    declineButton.className = "assistant-decline";
    declineButton.textContent = content.decline;
    declineButton.addEventListener("click", dialog.close.bind(dialog, "decline"));
    // Escape also closes the dialog, without "confirm".
    dialog.addEventListener("close", AssistantMount.finishDialog.bind(null, dialog, resolve));
    dialog.append(exact, confirmButton, declineButton);
    document.body.append(dialog);
    dialog.showModal();
  }

  /**
   * Remove the closed dialog and report the visitor's choice.
   *
   * :param dialog: The dialog that just closed.
   * :param resolve: Receives true when the visitor pressed the confirm button.
   */
  static finishDialog(dialog, resolve) {
    dialog.remove();
    resolve(dialog.returnValue === "confirm");
  }

  /**
   * Put focus back in the chat input when a dialog or the consent card left it on the
   * page body. A chat form disables its controls when it is sent, so focus can fall to
   * the body, and the next Tab would start at the top of the page.
   */
  static keepFocusInChat() {
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector("#ns-input")?.focus();
    }
  }
}

// Boot only in a browser. Node tests import this file to check the dialog's words.
if (typeof window !== "undefined") {
  await AssistantMount.start();
}
