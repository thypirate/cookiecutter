// Hides a popup that covers the page and lets the page scroll again, only when
// our own popup asks for it. It never clicks, answers nothing and saves nothing.
// Runs in the top frame only. A reload brings everything back.
//
// Plain (non-module) content script: use the chrome/browser global directly.
(function () {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;

  const MAX_LAYERS = 8;
  // A page with less text than this outside the layer may be the layer itself.
  const MIN_TEXT = 200;
  // Slideshows use small numbers. Popups use big ones.
  const HIGH_LAYER = 50;
  // Where to look: in the middle of the window, at these parts of its height.
  const HEIGHTS = [0.5, 0.25, 0.75];

  function parentOf(el: Element): Element | null {
    return el.assignedSlot ?? el.parentElement ?? (el.getRootNode() as Partial<ShadowRoot>).host ?? null;
  }

  // The element and everything in it, also in open shadow roots.
  function* partsOf(el: Element): Generator<Element> {
    const open: Element[] = [el];
    for (let next = open.pop(); next; next = open.pop()) {
      yield next;
      open.push(...next.children, ...(next.shadowRoot?.children ?? []));
    }
  }

  function isMain(el: Element): boolean {
    const role = (el.getAttribute("role") || "").trim().toLowerCase();
    return ["html", "body", "main", "article"].includes(el.localName) || role === "main";
  }

  function holdsMain(el: Element): boolean {
    for (const part of partsOf(el)) if (isMain(part)) return true;
    return false;
  }

  function isLayer(el: Element, x: number, y: number): boolean {
    const { position, zIndex } = getComputedStyle(el);
    if (position === "fixed" || el.matches(":modal")) return true;
    if (position === "absolute" && Number(zIndex) >= HIGH_LAYER) return true;
    // A host whose own box is somewhere else: its closed shadow root covers the page.
    const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
    if (!el.localName.includes("-") && width > 0 && height > 0) return false;
    return x < left || x > right || y < top || y > bottom;
  }

  function elementAt(x: number, y: number): Element | null {
    let found = document.elementFromPoint(x, y);
    while (found?.shadowRoot) {
      const inner = found.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === found) break;
      found = inner;
    }
    return found;
  }

  function textLength(el: Element): number {
    return el instanceof HTMLElement ? el.innerText.trim().length : 0;
  }

  // The outermost layer at this point.
  function layerAt(x: number, y: number): HTMLElement | null {
    let layer: Element | null = null;
    for (let el = elementAt(x, y); el && !isMain(el); el = parentOf(el)) {
      if (isLayer(el, x, y)) layer = el;
    }
    return layer instanceof HTMLElement ? layer : null;
  }

  function isMostlyOutside(layer: HTMLElement): boolean {
    const inside = textLength(layer);
    const outside = textLength(document.body) - inside;
    return outside >= MIN_TEXT && outside > inside;
  }

  // The next layer that is safe to hide. One that could be the page itself ends the search:
  // hiding only the grey layer behind it would help nobody.
  function nextLayer(): HTMLElement | null {
    for (const part of HEIGHTS) {
      const layer = layerAt(innerWidth / 2, innerHeight * part);
      if (layer && !holdsMain(layer)) return isMostlyOutside(layer) ? layer : null;
    }
    return null;
  }

  function hide(layer: HTMLElement): void {
    // An open modal dialog keeps the page locked, even when it is hidden.
    for (const part of partsOf(layer)) {
      if (part instanceof HTMLDialogElement && part.matches(":modal")) part.close();
    }
    layer.style.setProperty("display", "none", "important");
  }

  function hideLayers(): number {
    let hidden = 0;
    for (let layer = nextLayer(); layer && hidden < MAX_LAYERS; layer = nextLayer()) {
      hide(layer);
      hidden++;
    }
    return hidden;
  }

  function unlockScroll(): boolean {
    const roots = [document.documentElement, document.body];
    if (Math.max(...roots.map((root) => root.scrollHeight)) <= innerHeight + 1) return false;
    let changed = false;
    for (const root of roots) {
      const { overflowY, position } = getComputedStyle(root);
      if (overflowY === "hidden" || overflowY === "clip") {
        // Only up and down. Many sites hide what sticks out at the side on purpose.
        root.style.setProperty("overflow-y", "auto", "important");
        changed = true;
      }
      if (position === "fixed") {
        root.style.setProperty("position", "static", "important");
        changed = true;
      }
    }
    return changed;
  }

  function isOurPopup(sender: chrome.runtime.MessageSender): boolean {
    if (sender.id !== api.runtime.id || typeof sender.url !== "string") return false;
    return sender.url.split(/[?#]/)[0] === api.runtime.getURL("src/popup.html");
  }

  api.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (window.top !== window || !isOurPopup(sender)) return;
    if (api.extension.inIncognitoContext !== false) return;
    if (!message || typeof message !== "object") return;
    const { type, url } = message as UnknownRecord;
    if (type !== "unblock" || url !== document.URL || !/^https?:/.test(document.URL)) return;
    if (!document.body) return;
    sendResponse({ url: document.URL, hidden: hideLayers(), scroll: unlockScroll() } satisfies Unblocked);
  });
})();
