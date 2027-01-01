// Reads the visible text of the open page, only when the popup asks for it.
// Runs in the top frame only. Answers with text: it never changes the page,
// saves nothing and sends nothing anywhere else.
//
// Plain (non-module) content script: use the chrome/browser global directly.
(function () {
  "use strict";
  type BlockKind = TextBlock["kind"];
  type Walk = {
    blocks: TextBlock[];
    text: string;
    chars: number;
    hidden: number;
    nodes: number;
    gaps: boolean;
    lists: number;
  };

  const api = globalThis.browser ?? globalThis.chrome;

  const MAX_CHARS = 500_000;
  const MAX_NODES = 200_000;
  const MAX_DEPTH = 400;
  const MIN_CHARS = 200;
  const HIDDEN_CHARS = 500;
  const MAX_TITLE = 300;
  // Stands for something shown inside the text that we cannot read.
  const GAP = "[…]";

  // Never text of the page itself. The popup says that these are left out.
  const SKIP_TAGS = new Set([
    "script", "style", "noscript", "template", "nav", "iframe", "frame", "object", "embed",
    "canvas", "video", "audio", "dialog", "datalist",
  ]);
  const SKIP_ROLES = new Set(["navigation", "search", "dialog", "alertdialog", "menu", "menubar"]);
  const FIELD_TAGS = new Set(["input", "select", "textarea", "meter", "progress"]);
  const FIELD_ROLES = new Set([
    "checkbox", "combobox", "listbox", "radio", "searchbox", "slider", "spinbutton", "switch", "textbox",
  ]);

  class TooLong extends Error {}

  function roleOf(el: Element): string {
    return (el.getAttribute("role") || "").trim().toLowerCase();
  }

  function isHeading(el: Element): boolean {
    return /^h[1-6]$/.test(el.localName) || roleOf(el) === "heading";
  }

  function isField(el: Element): boolean {
    const value = el.getAttribute("contenteditable");
    if (value !== null && value.trim().toLowerCase() !== "false") return true;
    return FIELD_TAGS.has(el.localName) || FIELD_ROLES.has(roleOf(el));
  }

  function kindOf(el: Element, around: BlockKind): BlockKind {
    if (around === "heading" || isHeading(el)) return "heading";
    if (el.localName === "li") return "item";
    if (el.localName === "td" || el.localName === "th") return "cell";
    return around;
  }

  // Shadow roots and slots: the nodes that the page shows, in document order.
  function shownChildren(el: Element): Iterable<Node> {
    if (el.shadowRoot) return el.shadowRoot.childNodes;
    if (el.localName === "slot") {
      const assigned = (el as HTMLSlotElement).assignedNodes();
      if (assigned.length) return assigned;
    }
    return el.childNodes;
  }

  function endBlock(walk: Walk, kind: BlockKind): void {
    const text = walk.text.replace(/\s+/g, " ").trim();
    walk.text = "";
    if (!text.split(GAP).join("").trim()) return;
    walk.chars += text.length;
    if (walk.chars > MAX_CHARS) throw new TooLong();
    const nested = kind === "item" && walk.lists > 1;
    walk.blocks.push(nested ? { kind, text, level: walk.lists } : { kind, text });
  }

  function addGap(walk: Walk): void {
    walk.text += ` ${GAP} `;
    walk.gaps = true;
  }

  // Words in a picture, or words that the style sheet adds.
  function hasPictureWords(el: Element): boolean {
    const words = el.localName === "svg" ? el.querySelector("text")?.textContent : el.getAttribute("alt");
    return /\p{L}/u.test(words || "");
  }

  function addsWords(el: Element, part: "::before" | "::after"): boolean {
    const { content, display } = getComputedStyle(el, part);
    return display !== "none" && /^["']/.test(content) && /\p{L}/u.test(content);
  }

  function visit(walk: Walk, el: Element, kind: BlockKind, hidden: boolean, depth: number): void {
    if (depth > MAX_DEPTH) throw new TooLong();
    const tag = el.localName;
    const picture = tag === "svg" || tag === "img";
    if (SKIP_TAGS.has(tag) || SKIP_ROLES.has(roleOf(el))) return;
    if (el.getAttribute("aria-modal") === "true") return;

    const style = getComputedStyle(el);
    if (style.position === "fixed") return;
    const none = hidden || style.display === "none" || parseFloat(style.opacity) === 0;
    const shown = !none && style.visibility === "visible";
    if (picture) {
      if (shown && hasPictureWords(el)) addGap(walk);
      return;
    }
    if (isField(el)) {
      if (shown) addGap(walk);
      return;
    }
    if (tag === "br") {
      walk.text += " ";
      return;
    }

    const own = kindOf(el, kind);
    const ends =
      own !== kind ||
      tag === "li" || tag === "td" || tag === "th" || isHeading(el) ||
      !/^(?:inline|contents|ruby)/.test(style.display);
    // A heading stays one piece, also with blocks inside it.
    const inside = kind === "heading" && !isHeading(el);
    const border = (at: BlockKind) => {
      if (none || !ends) return;
      if (inside) walk.text += " ";
      else endBlock(walk, at);
    };
    border(kind);
    // The box of the element is shown, but what is in it is not.
    const covered = none || style.contentVisibility === "hidden";
    const isList = tag === "ul" || tag === "ol";
    if (isList) walk.lists++;
    if (shown && !covered && addsWords(el, "::before")) addGap(walk);
    for (const child of shownChildren(el)) {
      if (++walk.nodes > MAX_NODES) throw new TooLong();
      if (child.nodeType === 3) {
        const text = child.textContent || "";
        if (shown && !covered) walk.text += text;
        else walk.hidden += text.trim().length;
      } else if (child.nodeType === 1) {
        visit(walk, child as Element, own, covered, depth + 1);
      }
    }
    if (shown && !covered && addsWords(el, "::after")) addGap(walk);
    border(own);
    if (isList) walk.lists--;
  }

  // The whole page, not only its main part: a policy may have text beside it.
  function readPage(): Walk {
    const walk: Walk = { blocks: [], text: "", chars: 0, hidden: 0, nodes: 0, gaps: false, lists: 0 };
    visit(walk, document.body, "paragraph", false, 0);
    endBlock(walk, "paragraph");
    return walk;
  }

  function shortTitle(): string {
    const title = document.title.trim();
    return title.length > MAX_TITLE ? title.slice(0, MAX_TITLE) + "…" : title;
  }

  function answer(url: string): PageReading {
    if (!document.body) return { ok: false, reason: "empty" };
    try {
      const walk = readPage();
      const hiddenText = walk.hidden >= HIDDEN_CHARS;
      if (walk.chars < MIN_CHARS) return { ok: false, reason: hiddenText ? "hidden" : "empty" };
      return {
        ok: true,
        url,
        title: shortTitle(),
        lang: document.documentElement.lang.trim().slice(0, 35),
        hiddenText,
        gaps: walk.gaps,
        blocks: walk.blocks,
      };
    } catch (error) {
      if (error instanceof TooLong) return { ok: false, reason: "too-long" };
      throw error;
    }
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
    if (type !== "read-page" || typeof url !== "string") return;
    if (url !== document.URL || !/^https?:/.test(url)) return;
    sendResponse(answer(url));
  });
})();
