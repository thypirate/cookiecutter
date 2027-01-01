// Reads the visible text of the open page, or finds its links to privacy pages,
// only when the popup asks for it.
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
    root: Element;
    lists: number;
    row: number;
    rows: number;
    // Cells seen so far in this row. Counting stops being safe (-1) when a first
    // cell above reaches down into the next rows.
    cells: number;
    skips: number;
  };

  const api = globalThis.browser ?? globalThis.chrome;

  const MAX_CHARS = 500_000;
  const MAX_NODES = 200_000;
  const MAX_DEPTH = 400;
  const MIN_CHARS = 200;
  const HIDDEN_CHARS = 500;
  const MAX_TITLE = 300;
  const MAX_LINKS = 10;
  const MAX_LABEL = 80;
  const MAX_ADDRESS = 2000;
  // Stands for something shown inside the text that we cannot read.
  const GAP = "[…]";

  // Never shown as text.
  const CODE_TAGS = new Set(["script", "style", "noscript", "template", "datalist"]);
  // Not text of the page itself. The popup says that these are left out.
  const SKIP_TAGS = new Set([
    "nav", "iframe", "frame", "object", "embed", "canvas", "video", "audio", "dialog",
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
    if (text.includes(GAP)) walk.gaps = true;
    walk.chars += text.length;
    if (walk.chars > MAX_CHARS) throw new TooLong();
    const block: TextBlock = { kind, text };
    if (kind === "item" && walk.lists > 1) block.level = walk.lists;
    if (walk.row) block.row = walk.row;
    walk.blocks.push(block);
  }

  function addGap(walk: Walk): void {
    walk.skips++;
    walk.text += ` ${GAP} `;
  }

  // Words in a picture, or words that the style sheet adds. A wide picture may
  // hold words too. A square one is most likely an icon.
  function hasPictureWords(el: Element): boolean {
    const { width, height } = el.getBoundingClientRect();
    if (width >= 20 && width > height * 1.5) return true;
    if (el.localName === "img") return /\p{L}/u.test(el.getAttribute("alt") || "");
    return Array.from(el.querySelectorAll("text, foreignObject")).some((part) => /\p{L}/u.test(part.textContent || ""));
  }

  function addsWords(el: Element, part: "::before" | "::after"): boolean {
    const { content, display } = getComputedStyle(el, part);
    return display !== "none" && /^["']/.test(content) && /\p{L}/u.test(content);
  }

  function visit(walk: Walk, el: Element, kind: BlockKind, hidden: boolean, depth: number): void {
    if (depth > MAX_DEPTH) throw new TooLong();
    const tag = el.localName;
    const picture = tag === "svg" || tag === "img";
    if (CODE_TAGS.has(tag)) return;

    const style = getComputedStyle(el);
    const none = hidden || style.display === "none" || parseFloat(style.opacity) === 0;
    const shown = !none && style.visibility === "visible";
    const skipped =
      SKIP_TAGS.has(tag) ||
      SKIP_ROLES.has(roleOf(el)) ||
      el.getAttribute("aria-modal") === "true" ||
      (style.position === "fixed" && el !== walk.root);
    if (skipped || picture) {
      // Inside a sentence it may hold a "not". Alone it is dropped again.
      if (shown && (skipped || hasPictureWords(el))) addGap(walk);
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
    // A table inside a cell must not change the row of the cells after it.
    const { row, cells, skips } = walk;
    const isCell = tag === "td" || tag === "th";
    const isFirst = isCell && walk.cells === 0;
    if (tag === "table") walk.cells = 0;
    if (tag === "tr") {
      walk.row = ++walk.rows;
      if (walk.cells > 0) walk.cells = 0;
    }
    if (isCell && walk.cells >= 0) walk.cells++;
    const firstBlock = walk.blocks.length;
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
    walk.row = row;
    if (tag === "table") walk.cells = cells;
    if (!isFirst) return;
    const [whole, more] = walk.blocks.slice(firstBlock);
    const spans = (name: string) => !/^\s*1?\s*$/.test(el.getAttribute(name) || "");
    if (spans("rowspan")) walk.cells = -1;
    else if (whole && !more && walk.skips === skips && !spans("colspan")) whole.first = true;
  }

  function readText(el: Element): Walk {
    const walk: Walk = { blocks: [], text: "", chars: 0, hidden: 0, nodes: 0, gaps: false, lists: 0, row: 0, rows: 0, cells: -1, skips: 0, root: el };
    visit(walk, el, "paragraph", false, 0);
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
      // The whole page, not only its main part: a policy may have text beside it.
      const walk = readText(document.body);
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

  // The visible name of a link decides, never its address. English only.
  const TOPIC = "(?:privacy|cookies?|data (?:protection|privacy))";
  const PAGE = "(?:policy|policies|notices?|statements?|settings|preferences|choices|options|cent(?:er|re)|information|rights)";
  const PAGE_LABELS = [
    `(?:(?:read|see|view|open|manage|our|your|the|full|website|site|online|consumer) ){0,4}${TOPIC}(?:(?: and | & |/| )${TOPIC})*(?: ${PAGE})*(?:(?: and | & )(?:terms|legal)(?: of (?:use|service))?)?`,
    `(?:terms|legal)(?: of (?:use|service))?(?: and | & )${TOPIC}(?: ${PAGE})?`,
    // With the name of the site: "Acme Shop Privacy Policy".
    `(?!(?:not?|without|fake) )(?:[\\p{L}\\d.'-]+ ){1,2}${TOPIC} (?:policy|notice|statement)`,
    "how (?:we|[\\p{L}\\d.-]+) uses? cookies",
    "do not (?:sell|share)(?: or (?:sell|share))? (?:my|your) (?:personal )?(?:information|info|data)",
  ].map((label) => new RegExp(`^(?:${label})$`, "u"));

  function isPageLabel(label: string): boolean {
    const name = label.toLowerCase().replace(/’/g, "'").replace(/[\s.:>›»→*]+$/, "");
    return label.length <= MAX_LABEL && PAGE_LABELS.some((pattern) => pattern.test(name));
  }

  // Empty when a part of the name cannot be read: then we do not know it.
  function labelOf(link: Element): string {
    const { blocks, skips } = readText(link);
    return skips ? "" : blocks.map((block) => block.text).join(" ");
  }

  const NO_COLOR = /^(?:transparent|rgba\(.*,\s*0\))$/;
  const MIN_FONT = 6;

  // Each piece of the name must have a colour and a size, and no box around it
  // may cut it off. What we can scroll to counts as seen.
  function isReadable(link: Element): boolean {
    const visit = (node: Node): boolean => {
      if (node.nodeType === 3) {
        if (!(node.textContent || "").trim()) return true;
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].every((rect) => isUncut(node, rect));
      }
      if (node.nodeType !== 1) return true;
      const style = getComputedStyle(node as Element);
      if (style.display === "none") return true;
      if (NO_COLOR.test(style.color) || NO_COLOR.test(style.webkitTextFillColor) || parseFloat(style.fontSize) < MIN_FONT) return false;
      return [...shownChildren(node as Element)].every(visit);
    };
    return visit(link);
  }

  function parentOf(node: Node): Element | null {
    const slot = (node as Element | Text).assignedSlot;
    if (slot) return slot;
    return node.parentElement ?? (node.parentNode as ShadowRoot | null)?.host ?? null;
  }

  function isUncut(text: Node, rect: DOMRect): boolean {
    let { left, right, top, bottom } = rect;
    for (let el = parentOf(text); el && el !== document.body && el !== document.documentElement; el = parentOf(el)) {
      const { clipPath, overflowX, overflowY } = getComputedStyle(el);
      if (clipPath !== "none") return false;
      const flows = overflowX === "visible" && overflowY === "visible";
      if (flows) continue;
      const box = el.getBoundingClientRect();
      if (/auto|scroll/.test(overflowX + overflowY)) {
        ({ left, right, top, bottom } = box);
        continue;
      }
      const middle = (top + bottom) / 2;
      if (left < box.left - 2 || right > box.right + 2 || middle < box.top || middle > box.bottom) return false;
    }
    return right + window.scrollX > 0 && bottom + window.scrollY > 0;
  }

  function isSeen(link: HTMLAnchorElement): boolean {
    if (!link.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const { width, height } = link.getBoundingClientRect();
    const { clipPath, clip, color, fontSize } = getComputedStyle(link);
    return (
      width >= 2 && height >= 2 && clipPath === "none" && clip === "auto" &&
      parseFloat(fontSize) >= MIN_FONT && !NO_COLOR.test(color)
    );
  }

  // Only a normal web page, and not a place on this same page.
  function addressOf(link: HTMLAnchorElement): string | null {
    const address: unknown = link.href;
    // A link inside a drawing has no plain address.
    if (typeof address !== "string" || address.length > MAX_ADDRESS) return null;
    if (!/^https?:$/.test(link.protocol) || link.username || link.password) return null;
    return address.split("#")[0] === document.URL.split("#")[0] ? null : address;
  }

  // Menus and banners count too: that is where these links often are.
  function findLinks(): Omit<PrivacyLinks, "url"> {
    const links = new Map<string, PageLink>();
    let nodes = 0;
    const look = (el: Element, depth: number): void => {
      if (depth > MAX_DEPTH) throw new TooLong();
      const style = getComputedStyle(el);
      if (style.display === "none" || parseFloat(style.opacity) === 0) return;
      if (el.localName === "a") {
        const link = el as HTMLAnchorElement;
        const address = addressOf(link);
        const label = address && isSeen(link) ? labelOf(link) : "";
        if (address && !links.has(address) && isPageLabel(label) && isReadable(link)) {
          if (links.size === MAX_LINKS) throw new TooLong();
          links.set(address, { label, address });
        }
        return;
      }
      if (style.contentVisibility === "hidden") return;
      for (const child of shownChildren(el)) {
        if (++nodes > MAX_NODES) throw new TooLong();
        if (child.nodeType === 1) look(child as Element, depth + 1);
      }
    };
    let more = false;
    try {
      if (document.body) look(document.body, 0);
    } catch (error) {
      if (!(error instanceof TooLong)) throw error;
      more = true;
    }
    return { links: [...links.values()], more };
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
    if (url !== document.URL || !/^https?:/.test(document.URL)) return;
    if (type === "read-page") sendResponse(answer(document.URL));
    if (type === "find-privacy-pages") sendResponse({ url: document.URL, ...findLinks() } satisfies PrivacyLinks);
  });
})();
