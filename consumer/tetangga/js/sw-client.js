// The page's side of the Service Worker pin: register it, talk to it, and know whether it controls us.
// Trusted Types: serviceWorker.register() takes a TrustedScriptURL. This site's one policy allows
// exactly one script URL, its own Service Worker. (The runtime keeps its own policy.)
let policy = null;
function swScriptUrl(url) {
  if (!globalThis.trustedTypes) return url;
  policy ||= globalThis.trustedTypes.createPolicy("tetangga", {
    createScriptURL: (u) => { if (u !== "/sw.js") throw new TypeError(`tetangga policy: refused script URL ${u}`); return u; },
  });
  return policy.createScriptURL(url);
}

export const hasController = () => Boolean(globalThis.navigator?.serviceWorker?.controller);

export async function ensureServiceWorker(url = "/sw.js") {
  if (!("serviceWorker" in navigator)) throw new Error("This browser has no Service Worker: this page cannot pin a verified card");
  await navigator.serviceWorker.register(swScriptUrl(url), { scope: "/" });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    // clients.claim() normally takes the page over at once; a hard reload bypasses the worker for one load.
    await Promise.race([
      new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  }
  return hasController();
}

/** Ask the worker to do something; resolves with its reply (the pin ack gate). */
export async function swCall(message, timeoutMs = 5000) {
  const reg = await navigator.serviceWorker.ready;
  const target = navigator.serviceWorker.controller || reg.active;
  if (!target) throw new Error("Service Worker not active");
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => { ch.port1.close(); reject(new Error("Service Worker did not answer")); }, timeoutMs);
    ch.port1.onmessage = (e) => { clearTimeout(t); ch.port1.close(); e.data?.ok ? resolve(e.data) : reject(new Error(e.data?.error || "Service Worker refused")); };
    target.postMessage(message, [ch.port2]);
  });
}

export const browserSw = Object.freeze({
  active: hasController,
  pin: (cardId, networkUrl, files) => swCall({ type: "pin", cardId, networkUrl, files }),
  release: (cardId, { revoked }) => swCall({ type: revoked ? "revoke" : "unpin", cardId }),
  pins: () => swCall({ type: "pins" }),
});
