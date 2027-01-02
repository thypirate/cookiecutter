// Auto-reject website cookie-consent banners (the OneTrust / Cookiebot / etc.
// popups). Runs in every frame so it can also reach CMP banners rendered inside
// iframes. Strategy:
//   1. Click a vendor's own reject button inside its own banner container.
//   2. Otherwise click an ordinary reject button with strict label and banner checks.
//   3. If nothing was clickable after a short window, hide known banners.
//
// Plain (non-module) content script: use the chrome/browser global directly.
(function () {
  "use strict";
  type Root = Document | ShadowRoot;
  type DomNode = Node & {
    data?: string;
    disabled?: boolean;
    host?: Element;
    inert?: boolean;
    shadowRoot?: ShadowRoot | null;
  };
  type PageElement = Element & {
    click?: () => void;
    disabled?: boolean;
    form?: Element | null;
    hidden?: boolean | "until-found";
    href?: unknown;
    inert?: boolean;
    innerText?: string;
    style?: CSSStyleDeclaration;
    value?: unknown;
  };
  type VendorRule = {
    labels?: string[]; // Reject words that only this vendor uses.
    id: string;
    buttons: string[];
    containers: string[];
  };
  type CopyBlock = {
    el: PageElement;
    text: string;
  };
  type Candidate = {
    el: PageElement;
    vendorIds: Set<string>;
    strict: boolean;
  };
  type BannerOutcome = "rejected" | "hidden";
  const api = globalThis.browser ?? globalThis.chrome;

  // Each vendor's own reject buttons and the container they belong in.
  const VENDOR_RULES = [
    {
      id: "onetrust",
      buttons: ["#onetrust-reject-all-handler", ".ot-pc-refuse-all-handler"],
      containers: ["#onetrust-consent-sdk"],
    },
    {
      id: "cookiebot",
      buttons: [
        "#CybotCookiebotDialogBodyButtonDecline",
        "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll",
      ],
      containers: ["#CybotCookiebotDialog"],
    },
    {
      id: "usercentrics",
      buttons: ["[data-testid='uc-deny-all-button']"],
      containers: ["#usercentrics-root"],
    },
    {
      id: "didomi",
      buttons: [
        "#didomi-notice-disagree-button",
        ".didomi-continue-without-agreeing",
      ],
      containers: ["#didomi-host"],
    },
    {
      id: "cookieyes",
      buttons: [".cky-btn-reject", "[data-cky-tag='reject-button']"],
      containers: [".cky-consent-container", ".cky-modal"],
    },
    {
      id: "osano",
      buttons: [".osano-cm-denyAll", ".osano-cm-button--type_denyAll"],
      containers: [".osano-cm-window"],
    },
    {
      id: "trustarc",
      buttons: ["#truste-consent-required"],
      containers: ["#truste-consent-track"],
    },
    {
      id: "complianz",
      buttons: [".cmplz-deny"],
      containers: [".cmplz-cookiebanner"],
    },
    {
      id: "cookie-info",
      buttons: ["#declineButton"],
      containers: [".coi-banner__wrapper"],
    },
    {
      id: "sourcepoint", // Its banner is the page of a frame.
      buttons: [".sp_choice_type_13", ".sp_choice_type_REJECT_ALL", ".sp_choice_type_SE"],
      containers: [".message-container"],
    },
    {
      id: "consentmanager",
      buttons: [".cmpboxbtnno"],
      containers: ["#cmpbox"],
    },
    {
      id: "ryanair",
      buttons: ["[data-ref='cookie.no-thanks']"],
      containers: ["#cookie-popup-with-overlay"],
      labels: ["no, thanks"],
    },
  ];

  // Unpaired CMP selectors may only use the strict path.
  const UNPAIRED_SELECTORS = [
    ".qc-cmp2-summary-buttons button[mode='secondary']", // Quantcast
    "[data-tid='banner-decline']", // Termly
    ".t-declineAllButton",
    "[onclick*='declineAllCategories']",
    "button[title='Reject All']",
    "._brlbs-refuse-btn", // Borlabs
    "#cookiescript_reject", // CookieScript
    ".cc-nb-reject", // Termly/cookieconsent variants
    ".trustarc-decline-btn",
    ".iubenda-cs-reject-btn", // iubenda
    ".fc-cta-do-not-consent", // Google Funding Choices
    "#tarteaucitronAllDenied2", // tarteaucitron.js
    "[data-cc-action='reject']", // cookieconsent v3
  ];

  // Container elements to hide if no reject button could be clicked.
  const HIDE_SELECTORS = [
    "#onetrust-consent-sdk",
    "#CybotCookiebotDialog",
    "#usercentrics-root",
    "#didomi-host",
    ".qc-cmp2-container",
    "#qc-cmp2-container",
    ".cky-consent-container",
    ".cky-modal",
    ".osano-cm-window",
    "#truste-consent-track",
    ".coi-banner__wrapper",
    "[class^='sp_message_container']",
    "[id^='sp_message_container']",
    ".cmplz-cookiebanner",
  ];

  const STRICT_REJECT_LABELS = new Set([
    "reject all",
    "reject all cookies",
    "reject non-essential",
    "reject optional",
    "decline all",
    "decline",
    "i decline",
    "deny all",
    "refuse all",
    "only necessary",
    "only essential",
    "necessary only",
    "necessary cookies only",
    "do not consent",
  ]);

  const VENDOR_REJECT_LABELS = new Set([
    ...STRICT_REJECT_LABELS,
    "reject",
    "deny",
    "disagree",
    "disagree and close",
    "i do not agree",
    "continue without agreeing",
    "continue without accepting",
    "use necessary cookies only",
    "rejeitar",
    "rejeitar tudo",
    "rejeitar todos",
    "recusar",
    "recusar tudo",
    "continuar sem aceitar",
    "rechazar",
    "rechazar todo",
    "rechazar todas",
    "denegar",
    "continuar sin aceptar",
    "refuser",
    "tout refuser",
    "continuer sans accepter",
    "ablehnen",
    "alle ablehnen",
    "alles ablehnen",
    "rifiuta",
    "rifiuta tutto",
    "continua senza accettare",
    "すべて拒否",
  ]);

  // A button that says itself that it refuses cookies: "Reject optional cookies".
  // The whole label must match, so "Reject all cookies and subscribe" does not.
  const COOKIE_REJECT_LABEL = new RegExp(
    "^(?:" +
      [
        "(?:reject|decline|refuse|deny)(?: all)?(?: (?:optional|additional|non-essential|non-necessary|unnecessary))? cookies",
        "(?:use )?only (?:strictly )?(?:essential|necessary) cookies",
        "(?:use )?(?:strictly )?(?:essential|necessary) cookies only",
        "(?:rejeitar|recusar)(?: todos)?(?: os)? cookies(?: (?:opcionais|não essenciais|não necessários))?",
        "(?:apenas|só|somente) cookies (?:essenciais|necessários)",
        "(?:rechazar|denegar)(?: todas)?(?: las)? cookies(?: (?:opcionales|no esenciales|no necesarias))?",
        "s[oó]lo cookies (?:esenciales|necesarias)",
        "(?:refuser|rejeter)(?: tous)?(?: les)? cookies(?: (?:optionnels|non essentiels|non nécessaires))?",
        "(?:alle |optionale )?cookies ablehnen",
        "nur (?:notwendige|essenzielle|erforderliche) cookies",
        "rifiuta(?: tutti)?(?: i)? cookie(?: (?:opzionali|non necessari))?",
        "solo cookie (?:necessari|essenziali)",
      ].join("|") +
      ")$"
  );
  // "5 a month", "1.50 weekly", "annual access: 40": a price without a currency sign.
  const PERIOD =
    "(?:day|week|month|year|dia|semana|mes|ano|jour|semaine|mois|an|tag|woche|monat|jahr|giorno|settimana|mese|anno)";
  const EACH = "(?:/|per|an?|each|every|por|ao?|cada|al|par|chaque|pro|im|je|jede[nrs]?|ogni|all['’])";
  const REGULAR =
    "(?:weekly|yearly|annual(?:ly)?|semana(?:l|is|les)|anua(?:l|is|les)|mensais|hebdo\\w*|annuel\\w*|wochentlich\\w*|jahrlich\\w*|settimanal[ei]|annual[ei]|mensili)";
  const FROM = "(?:from|for|a partir de|desde|por|des|a|ab|fur|da|per)";
  // Here refusing can cost money or start a subscription. Compared without accents.
  const PAID = new RegExp(
    // The number stands right before the period, so "24 hours a day" is no price.
    `\\d ?p? ?${EACH} ?${PERIOD}\\b|(?<!\\d{3})\\d ${REGULAR}\\b|\\b${REGULAR}(?: [a-z]+)?(?: ?:| ${FROM}) ?\\d{1,3}\\b(?!\\d)|` +
      "\\bcosta(?:no)?(?: (?:solo|soli|appena|da))? \\d|\\b\\d+ ?p\\b|" +
      "subscri|suscri|subscrev|assinatura|abon[an]|abbona|ad-lite|[€£$¥]|\\b(?:" +
      [
        "eur|euros?|usd|dollars?|gbp|pounds?|cents?|chf|reais|prices?|costs?|fees?|pay|paying|paid|premium|membership",
        "dolar|dolares|libras?|centimos?|centavos?|centimes?|franken|francs",
        "bucks?|pence|quid|pesos|couronnes?|kronen|corone|coroas|coronas|francos|franchi",
        "custam?|cuestan?|coutent?|coute|kostet|kosten|tarif(?:a|as|e|s)?|tariff[ae]",
        "assin(?:e|a|o|am|ar|em|ante|antes)|(?:pur|plus|digital|probe|jahres|monats|wochen|test|mini|schnupper)?abos?",
        "(?:kauf|monats|jahres|wochen|einzel|sonder|aktions)preise?|(?:monats|jahres|mitglieds)beitrag|sottoscriv\\w*",
        "preco|precos|precio|precios|prix|preis|preise|prezzo|prezzi",
        "pag(?:a|ar|are|o|ue|hi|amento)|pay(?:er|ez)|payant\\w*|bezahl\\w*|kostenpflichtig\\w*",
        "per month|a month|monthly|mensal|mensual|mensuel\\w*|monatlich\\w*|mensile",
        "ad-free|(?:without|no|fewer) (?:ads|adverts|advertising)|sem (?:anuncios|publicidade)|sin (?:anuncios|publicidad)",
        "sans (?:publicite|pub)|ohne werbung|werbefrei\\w*|senza (?:pubblicita|annunci)",
      ].join("|") +
      ")\\b"
  );

  const ACCEPT_VETO =
    /accept|agree|allow|got it|aceitar|aceito|permitir|concordo|aceptar|accepter|autoriser|akzeptieren|zustimmen|accetta|enable|sounds good|允许所有|すべて同意|(?:^|[^a-z])ok(?:$|[^a-z])/i;

  const CONTROL_CANDIDATE_SELECTOR = "button, input, a, [role='button']";
  const SKIP_COPY_TAGS = new Set(["script", "style", "noscript", "template"]);
  const INLINE_TAGS = new Set([
    "span", "b", "strong", "em", "i", "u", "small", "br", "mark", "sup", "sub", "abbr", "font",
  ]);
  const COOKIE_TOPIC = /cookie|privacy|consent/;
  const INTERACTIVE_TAGS = new Set([
    "button",
    "a",
    "input",
    "select",
    "textarea",
    "option",
  ]);
  const INTERACTIVE_ROLES = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "switch",
    "menuitem",
    "tab",
  ]);

  function safeQueryAll(root: Root | PageElement | null | undefined, selector: string): PageElement[] {
    try {
      if (!root || typeof root.querySelectorAll !== "function") return [];
      return Array.from(root.querySelectorAll(selector)) as PageElement[];
    } catch {
      return [];
    }
  }

  function matchesSelector(el: PageElement | null | undefined, selector: string): boolean {
    if (!el || typeof el.matches !== "function") return false;
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  }

  function matchesAny(el: PageElement, selectors: string[]): boolean {
    for (const selector of selectors) {
      if (matchesSelector(el, selector)) return true;
    }
    return false;
  }

  function isElement(node: unknown): node is PageElement {
    return Boolean(node) && (node as Node).nodeType === 1;
  }

  function parentOf(node: Node | null | undefined): DomNode | null {
    if (!node) return null;
    if (node.parentNode) return node.parentNode as DomNode;
    if ((node as ShadowRoot).host) return (node as ShadowRoot).host as DomNode;
    return null;
  }

  // A slot shows the nodes that the page puts into it, not its own children.
  function shownChildrenOf(node: DomNode): DomNode[] {
    if (node.nodeType === 1 && tagOf(node as PageElement) === "slot") {
      const slot = node as unknown as HTMLSlotElement;
      const assigned = typeof slot.assignedNodes === "function" ? slot.assignedNodes() : [];
      if (assigned.length) return assigned as DomNode[];
    }
    return Array.from(node.childNodes || []) as DomNode[];
  }

  function shownParentOf(node: DomNode): DomNode | null {
    return ((node as Element).assignedSlot as DomNode | null | undefined) || parentOf(node);
  }

  function tagOf(el: PageElement): string {
    return (el.localName || el.tagName || "").toLowerCase();
  }

  function attr(el: PageElement | null | undefined, name: string): string | null {
    if (!el || typeof el.getAttribute !== "function") return null;
    return el.getAttribute(name);
  }

  function hasAttr(el: PageElement | null | undefined, name: string): boolean {
    return Boolean(
      el && typeof el.hasAttribute === "function" && el.hasAttribute(name)
    );
  }

  function computedStyleOf(el: PageElement): CSSStyleDeclaration | null {
    try {
      return typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    } catch {
      return null;
    }
  }

  function isHiddenByStyle(el: PageElement | null | undefined): boolean {
    if (!el) return true;
    if (el.hidden || hasAttr(el, "hidden") || el.inert || hasAttr(el, "inert")) {
      return true;
    }
    if (attr(el, "aria-hidden") === "true") return true;
    const style = computedStyleOf(el);
    if (!style) return false;
    if (style.display === "none") return true;
    if (style.visibility === "hidden" || style.visibility === "collapse") {
      return true;
    }
    const opacity = parseFloat(style.opacity);
    if (!Number.isNaN(opacity) && opacity <= 0) return true;
    return false;
  }

  function isVisibleInTree(el: PageElement, requireRects: boolean): boolean {
    let node: Node | null = el;
    while (node && node.nodeType !== 9) {
      if (isElement(node)) {
        if (isHiddenByStyle(node)) return false;
        if (node !== el && ((node as PageElement).disabled || hasAttr(node, "disabled"))) {
          return false;
        }
      }
      node = parentOf(node);
    }
    if (!requireRects) return true;
    const rects =
      typeof el.getClientRects === "function" ? el.getClientRects() : null;
    if (!rects || !rects.length) return false;
    let hasNonzero = false;
    for (const rect of rects) {
      if (rect && rect.width > 0 && rect.height > 0) {
        hasNonzero = true;
        break;
      }
    }
    if (!hasNonzero) return false;
    const bounds =
      typeof el.getBoundingClientRect === "function"
        ? el.getBoundingClientRect()
        : rects[0];
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return false;
    // On an old page without a doctype, Firefox gives the window's size on the body.
    const docEl = document.compatMode === "BackCompat" && document.body ? document.body : document.documentElement;
    const width = docEl && docEl.clientWidth;
    const height = docEl && docEl.clientHeight;
    if (
      Number.isFinite(width) &&
      width > 0 &&
      Number.isFinite(height) &&
      height > 0
    ) {
      if (
        !(
          bounds.right > 0 &&
          bounds.bottom > 0 &&
          bounds.left < width &&
          bounds.top < height
        )
      ) {
        return false;
      }
    }
    return true;
  }

  function isInteractive(el: PageElement): boolean {
    if (!isElement(el)) return false;
    if (INTERACTIVE_TAGS.has(tagOf(el))) return true;
    const role = (attr(el, "role") || "").trim().toLowerCase();
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (hasAttr(el, "contenteditable")) return true;
    return false;
  }

  function hasInteractiveAncestor(el: PageElement): boolean {
    let node = parentOf(el);
    while (node && node.nodeType !== 9) {
      if (isElement(node) && isInteractive(node)) return true;
      node = parentOf(node);
    }
    return false;
  }

  function hasAncestorTag(el: PageElement, tag: string): boolean {
    let node = parentOf(el);
    while (node && node.nodeType !== 9) {
      if (isElement(node) && tagOf(node) === tag) return true;
      node = parentOf(node);
    }
    return false;
  }

  function hasFormOwner(el: PageElement): boolean {
    if (el && el.form) return true;
    if (hasAttr(el, "form")) return true;
    return hasAncestorTag(el, "form");
  }

  function stripFragment(value: string): string {
    const index = value.indexOf("#");
    return index === -1 ? value : value.slice(0, index);
  }

  function isSafeAnchor(el: PageElement): boolean {
    const rawLink = attr(el, "href");
    if (rawLink !== null) {
      if (rawLink !== "#") return false;
      const base = document.baseURI;
      const page = document.URL;
      if (typeof base !== "string" || typeof page !== "string") return false;
      if (stripFragment(base) !== stripFragment(page)) return false;
    }
    if (hasAttr(el, "target") || hasAttr(el, "ping") || hasAttr(el, "download")) {
      return false;
    }
    for (const baseEl of safeQueryAll(document, "base")) {
      if (hasAttr(baseEl, "target")) return false;
    }
    return true;
  }

  function checkControl(el: unknown, allowAnchor: boolean): boolean {
    if (!isElement(el)) return false;
    if (!isVisibleInTree(el, true)) return false;
    if (hasInteractiveAncestor(el)) return false;
    if (hasFormOwner(el)) return false;
    if (
      el.disabled ||
      hasAttr(el, "disabled") ||
      attr(el, "aria-disabled") === "true"
    ) {
      return false;
    }
    if (hasAttr(el, "inert") || el.inert) return false;
    for (const child of safeQueryAll(el, "*")) {
      if (isInteractive(child)) return false;
    }
    const tag = tagOf(el);
    if (tag === "a") {
      if (!allowAnchor) return false;
      return isSafeAnchor(el);
    }
    if (tag === "button") {
      const typeValue = attr(el, "type");
      if (
        typeValue !== null &&
        typeValue.trim() !== "" &&
        typeValue.trim().toLowerCase() !== "button"
      ) {
        return false;
      }
      return true;
    }
    if (tag === "input") {
      const typeValue = (attr(el, "type") || "").trim().toLowerCase();
      if (typeValue !== "button") return false;
      return true;
    }
    return false;
  }

  function normalizeText(text: unknown): string {
    if (typeof text !== "string") return "";
    return text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function hasInvisibleChars(text: unknown): boolean {
    if (typeof text !== "string") return false;
    if (/[\p{Cf}]/u.test(text)) return true;
    return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text);
  }

  function visibleTextOf(el: PageElement): string {
    if (!isElement(el)) return "";
    const tag = tagOf(el);
    if (tag === "input") {
      const value = typeof el.value === "string" ? el.value : "";
      const attrValue = attr(el, "value");
      return value || attrValue || "";
    }
    // An empty innerText means that nothing is shown, not that we may guess.
    if (typeof el.innerText === "string") return el.innerText;
    if (typeof el.textContent === "string") return el.textContent;
    return "";
  }

  // A picture can show any words. We cannot read it.
  const PICTURE_TAGS = new Set(["img", "picture", "image", "canvas", "video", "object", "embed", "iframe"]);

  function partStyleOf(el: PageElement, part: string): CSSStyleDeclaration | null {
    try {
      return getComputedStyle(el, part);
    } catch {
      return null;
    }
  }

  function hasPicture(el: PageElement): boolean {
    if (PICTURE_TAGS.has(tagOf(el)) || /url\(/i.test(computedStyleOf(el)?.backgroundImage || "")) return true;
    return ["::before", "::after"].some((part) => {
      const style = partStyleOf(el, part);
      return /url\(/i.test(`${style?.content || ""} ${style?.content === "none" ? "" : style?.backgroundImage || ""}`);
    });
  }

  const MIN_FONT = 6;
  const MIN_OPACITY = 0.3;

  function opacityOf(color: string): number {
    if (color === "transparent") return 0;
    const part = /^rgba\(.*,\s*([\d.]+)\)$/.exec(color) ?? /\/\s*([\d.]+)\)$/.exec(color);
    return part ? parseFloat(part[1] ?? "") : 1;
  }

  function rgbOf(color: string): number[] | null {
    const parts = /^rgba?\(([^)]*)\)$/.exec(color)?.[1]?.split(",").slice(0, 3).map(parseFloat);
    return parts?.length === 3 && !parts.some(Number.isNaN) ? parts : null;
  }

  // The colour behind a text, when one plain colour is there. Null: unknown.
  function colorBehind(el: PageElement): number[] | null {
    let dark = false;
    for (let node: DomNode | null = el; node && node.nodeType !== 9; node = parentOf(node)) {
      const style = isElement(node) ? computedStyleOf(node) : null;
      if (!style) continue;
      if (!/^(?:none)?$/.test(style.backgroundImage || "")) return null;
      if (/dark/.test(style.colorScheme || "")) dark = true;
      const color = style.backgroundColor || "transparent";
      if (opacityOf(color) === 0) continue;
      return opacityOf(color) === 1 ? rgbOf(color) : null;
    }
    return dark ? null : [255, 255, 255];
  }

  function isInkUnseen(el: PageElement, style: CSSStyleDeclaration): boolean {
    const ink = style.webkitTextFillColor || style.color || "";
    if (!ink) return false;
    if (opacityOf(ink) < MIN_OPACITY) return true;
    const front = rgbOf(ink);
    const back = front && colorBehind(el);
    return Boolean(front && back && front.every((value, index) => Math.abs(value - (back[index] ?? 0)) < 24));
  }

  // Something around the button makes it almost clear. A fade ends, so the
  // next look may see it.
  function isFadedAround(el: PageElement): boolean {
    for (let node = parentOf(el); node && node.nodeType !== 9; node = parentOf(node)) {
      const style = isElement(node) ? computedStyleOf(node) : null;
      if (style && (parseFloat(style.opacity) < MIN_OPACITY || /opacity|blur/.test(style.filter || ""))) return true;
    }
    return false;
  }

  // Every piece of the label must lie inside the button, and inside each part
  // of the button that cuts off what does not fit.
  function isTextCut(el: PageElement): boolean {
    const visit = (node: Node, boxes: DOMRect[]): boolean => {
      if (node.nodeType === 3) {
        if (!(node.textContent || "").trim()) return false;
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].some(({ left, right, top, bottom }) => {
          const middle = (top + bottom) / 2;
          // A transform can make the letters tiny.
          if (bottom - top < MIN_FONT) return true;
          return boxes.some((box) => left < box.left - 2 || right > box.right + 2 || middle < box.top || middle > box.bottom);
        });
      }
      if (!isElement(node)) return false;
      const cuts = node === el || !/^(?:visible)?$/.test(computedStyleOf(node)?.overflow || "");
      const inside = cuts ? [...boxes, node.getBoundingClientRect()] : boxes;
      return [...node.childNodes].some((child) => visit(child, inside));
    };
    return visit(el, []);
  }

  // Words that the style sheet adds, or a label that is there but not seen.
  function hasUnseenLabel(el: PageElement): boolean {
    for (const part of ["::before", "::after"]) {
      if (/\p{L}/u.test((partStyleOf(el, part)?.content || "").replace(/^(?:none|normal)$|url\([^)]*\)/g, ""))) return true;
    }
    if (!visibleTextOf(el).trim() && !(el.textContent || "").trim()) return false;
    const style = computedStyleOf(el);
    if (!style) return false;
    const { width, height } = el.getBoundingClientRect();
    return (
      width < 2 ||
      height < 2 ||
      !/^(?:none)?$/.test(style.clipPath || "") ||
      !/^(?:auto)?$/.test(style.clip || "") ||
      !/^(?:none)?$/.test(style.filter || "") ||
      parseFloat(style.opacity) < MIN_OPACITY ||
      parseFloat(style.fontSize) < MIN_FONT ||
      Math.abs(parseFloat(style.textIndent)) > 40 ||
      isInkUnseen(el, style)
    );
  }

  // A part of the button may say something else than its text. A label kept
  // elsewhere, in a slot or in a shadow root counts as different: we cannot be sure.
  function hasOtherLabel(el: PageElement, norm: string): boolean {
    if (hasUnseenLabel(el) || hasPicture(el) || isTextCut(el) || isFadedAround(el)) return true;
    const box = el.getBoundingClientRect();
    for (const child of safeQueryAll(el, "*")) {
      if (hasPicture(child)) return true;
      const { left, right, top, bottom } = child.getBoundingClientRect();
      const outside = right <= box.left || left >= box.right || bottom <= box.top || top >= box.bottom;
      if (outside && (child.textContent || "").trim()) return true;
      if (child.shadowRoot || tagOf(child) === "slot" || hasAttr(child, "aria-labelledby")) return true;
      if (hasUnseenLabel(child)) return true;
      const labels = [attr(child, "alt"), attr(child, "aria-label"), attr(child, "title")];
      if (tagOf(child) === "title") labels.push(child.textContent);
      for (const label of labels) {
        const text = normalizeText(label);
        if (text && text !== norm) return true;
      }
    }
    return false;
  }

  function getLabel(el: PageElement): string | null {
    const rawVisible = visibleTextOf(el);
    if (hasInvisibleChars(rawVisible)) return null;
    const norm = normalizeText(rawVisible);
    if (!norm) return null;
    if (hasOtherLabel(el, norm)) return null;
    // A description may add words, but not say "accept".
    const described = referencedText(el, "aria-describedby");
    if (described === null || ACCEPT_VETO.test(`${attr(el, "aria-description") || ""} ${described}`)) return null;
    if (hasAttr(el, "title")) {
      const rawTitle = attr(el, "title");
      if (hasInvisibleChars(rawTitle)) return null;
      const titleNorm = normalizeText(rawTitle);
      if (titleNorm && titleNorm !== norm) return null;
    }
    if (hasAttr(el, "aria-label")) {
      const rawAria = attr(el, "aria-label");
      if (hasInvisibleChars(rawAria)) return null;
      const ariaNorm = normalizeText(rawAria);
      if (!ariaNorm || ariaNorm !== norm) return null;
    }
    if (hasAttr(el, "aria-labelledby")) {
      const rawIds = attr(el, "aria-labelledby");
      if (hasInvisibleChars(rawIds)) return null;
      const ids = (rawIds as string).trim().split(/\s+/).filter(Boolean);
      if (!ids.length) return null;
      const root = typeof el.getRootNode === "function" ? el.getRootNode() as Root : document;
      const parts: string[] = [];
      for (const id of ids) {
        const ref =
          root && typeof root.getElementById === "function"
            ? root.getElementById(id)
            : null;
        if (!ref) return null;
        const refText = visibleTextOf(ref as PageElement);
        if (hasInvisibleChars(refText)) return null;
        parts.push(refText);
      }
      const refNorm = normalizeText(parts.join(" "));
      if (!refNorm || refNorm !== norm) return null;
    }
    return norm;
  }

  function isControlLabelElement(el: PageElement): boolean {
    if (!isElement(el)) return false;
    const tag = tagOf(el);
    if (
      tag === "button" ||
      tag === "a" ||
      tag === "input" ||
      tag === "select" ||
      tag === "textarea" ||
      tag === "option" ||
      tag === "label"
    ) {
      return true;
    }
    const role = (attr(el, "role") || "").trim().toLowerCase();
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (hasAttr(el, "contenteditable")) return true;
    return false;
  }

  function boundaryFlags(el: PageElement) {
    if (!isElement(el)) return null;
    const tag = tagOf(el);
    if (tag === "html" || tag === "body") return null;
    const role = (attr(el, "role") || "").trim().toLowerCase();
    const style = computedStyleOf(el);
    const fixed = Boolean(style && style.position === "fixed");
    const dialog =
      tag === "dialog" ||
      role === "dialog" ||
      role === "alertdialog" ||
      attr(el, "aria-modal") === "true";
    const hide = matchesAny(el, HIDE_SELECTORS);
    if (!dialog && !fixed && !hide) return null;
    return { dialog, fixed, hide, generic: dialog || fixed };
  }

  function findBoundary(candidate: PageElement) {
    let node = parentOf(candidate);
    while (node && node.nodeType !== 9) {
      if (node.nodeType === 11) {
        if (!(node as ShadowRoot).host) return null;
      } else if (isElement(node)) {
        const flags = boundaryFlags(node);
        if (flags) return { el: node, ...flags };
      }
      node = parentOf(node);
    }
    return null;
  }

  // Site-wide small print, not part of what the buttons ask.
  function isSidePart(el: PageElement): boolean {
    const tag = tagOf(el);
    if (tag === "footer" || tag === "aside") return true;
    const role = (attr(el, "role") || "").trim().toLowerCase();
    return role === "contentinfo" || role === "complementary";
  }

  function isHeading(el: PageElement): boolean {
    if (/^h[1-6]$/.test(tagOf(el))) return true;
    return (attr(el, "role") || "").trim().toLowerCase() === "heading";
  }

  // The panel's own text, one entry per paragraph, heading or other block.
  function collectCopyBlocks(panel: PageElement): CopyBlock[] {
    const blocks: CopyBlock[] = [];
    function visit(node: DomNode | null | undefined, isPanelRoot: boolean, block: PageElement): void {
      if (!node) return;
      if (node.nodeType === 3) {
        const raw =
          typeof node.data === "string" ? node.data : node.textContent || "";
        const data = raw.replace(/\s+/g, " ");
        if (!data.trim()) return;
        const last = blocks[blocks.length - 1];
        if (last && last.el === block) last.text += " " + data;
        else blocks.push({ el: block, text: data });
        return;
      }
      if (node.nodeType === 11) {
        for (const child of node.childNodes || []) visit(child, false, block);
        return;
      }
      if (node.nodeType !== 1) return;
      if (isHiddenByStyle(node as PageElement)) return;
      if (!isPanelRoot) {
        if (SKIP_COPY_TAGS.has(tagOf(node as PageElement))) return;
        if (isControlLabelElement(node as PageElement)) return;
        if (boundaryFlags(node as PageElement)) return;
        if (isSidePart(node as PageElement)) return;
        if (tagOf(node as PageElement) === "br") {
          const last = blocks[blocks.length - 1];
          if (last) last.text += "\n";
          return;
        }
        if (!INLINE_TAGS.has(tagOf(node as PageElement))) block = node as PageElement;
      }
      if (node.shadowRoot) {
        visit(node.shadowRoot, false, block);
        return;
      }
      for (const child of shownChildrenOf(node)) visit(child, false, block);
    }
    visit(panel, true, panel);
    return blocks;
  }

  // What names or describes the panel. Null: it is missing, so we cannot be sure.
  function referencedText(panel: PageElement, name: string): string | null {
    const ids = (attr(panel, name) || "").trim().split(/\s+/).filter(Boolean);
    const root = typeof panel.getRootNode === "function" ? panel.getRootNode() as Root : document;
    const parts: string[] = [];
    for (const id of ids) {
      const ref = typeof root.getElementById === "function" ? root.getElementById(id) : null;
      if (!ref) return null;
      parts.push(ref.textContent || "");
    }
    return normalizeText(parts.join(" "));
  }

  // "Accept or reject all invitations": the answer is about something else.
  const ANSWERS =
    /\b(?:accept|reject|decline|refuse|deny|approve|allow|confirm|join|select|choose)(?: (?:or|and) (?:accept|reject|decline|refuse|deny|approve|allow))?(?: (?:all|any|both|the|these|those|this|your|our|incoming|pending|new|team))* (\p{L}+)/gu;
  const ANSWERED =
    /^(?:cookies?|consent|privacy|optional|essential|non|necessary|only|all|or|and|to|if|below|button|buttons|settings|preferences|choices|options|them|it|us|analytics|advertising|ads|marketing|tracking|trackers|technologies|similar|individual|additional|unnecessary|personali[sz]ed|targeted|analytical|social|functional|performance|statistics|statistical|third|data|partners|purposes|categories|which|what|how|by|you|more|manage|use|using|storing|everything|some|at|in|later|anytime|accept|reject|decline|refuse|deny)$/;

  // Names of cookie categories, as headings inside a banner.
  const CATEGORY_HEADING =
    /^(?:(?:strictly|always|and|or|&) ?|(?:necessary|essential|required|active|functional|functionality|preferences?|settings|analytics?|analytical|statistics?|statistical|performance|measurement|marketing|advertising|ads|targeting|tracking|personali[sz]ation|social media|unclassified|optional)\b ?)+$/;

  // A sentence after "we use cookies" must be one that cookie banners have. It
  // needs one of these words or forms. "Data", "site" or "device" alone do not count.
  const BANNER_WORDS =
    /\bstor(?:e|es|ed|ing)\b.*\bdevices?\b|privacy|consent|\btrack|personal|partner|vendor|third.part|advert|\bads\b|analy|statisti|marketing|preference|setting|\bchoices?\b|\bchoose\b|experience|traffic|brows|polic|learn more|read more|more info|find out|any ?time|necessary|essential|function|technolog|improve|measur|text files|can (?:always )?change|withdraw/;
  // And it may have no word that is not here. A new word can change what it asks.
  const BANNER_TEXT = new Set(
    (
      "a about above access accessed accessing accept accepted accepting accurate accurately across actively ad address addresses ads advert advertise advertisement " +
      "advertisements advertiser advertisers advertising adverts after again against aggregate aggregated agree agreeing agreement all allow allowed allowing also " +
      "always am an analyse analysed analyses analysing analysis analytical analytics analyze analyzed analyzing and anonymised anonymized anonymous " +
      "anonymously any anytime applied apply are as at audience audiences available back banner base based basis be because been before behavior behaviour being below " +
      "best better between both bottom browse browser browsers browsing but button buttons by campaign campaigns can cannot categories category certain " +
      "change changed changes changing characteristics choice choices choose clicking click close collect collected collecting collection combine " +
      "combined computer consent consents content continue continued continuing control controls could create creation customise customised customize " +
      "customized data decision decisions decline declining default depending describe described detail detailed details develop development device " +
      "devices did different disable disabled disabling display displayed displaying do does doing don't each effect either enable enabled enables " +
      "enabling enhance enhanced enhancing ensure essential etc even every everything exact example except experience experiences explain explained " +
      "explicit features few file files find first first-party following footer for from full fully function functional functionalities functionality " +
      "functioning functions further general geolocation get give given giving go has have having help helping helps here how however i icon id ids " +
      "identification identifier identifiers identify if important improve improved improvement improvements improving in include includes including " +
      "individual individually information insight insights interact interaction interactions interest interests internet into ip is it it's its just keep " +
      "kind kinds know known later law learn learned leave leaving legal legitimate less let like limited link linked maintain links language list listed load loaded " +
      "loading longer look made mainly make makes making manage managed management managing manner many marketing may means measure measured measurement " +
      "measurements measuring media might mind mobile modify more most much must navigate navigation necessary need needed needs network networks neither " +
      "never no non non-essential non-necessary nor not nothing now number object of off offer offered offers on once one ones only operate operates " +
      "operating operation optimal optimise optimising optimize optimized optimizing option optional options or order other others otherwise our out " +
      "outside own page pages part parties partner partners party per perform performance performing permission permit personal personalisation " +
      "personalise personalised personalising personalization personalize personalized personalizing place placed please policies policy possible " +
      "powerful precise prefer preference preferences preferred previously privacy process processed processing product products profile profiles " +
      "profiling proper properly protect provide provided provider providers provides providing purpose purposes read reading reasons refuse refused " +
      "refusing real-time regarding reject rejected rejecting relating relevant rely remember remembering remembers require required research respect respects " +
      "retain return right rights run running safe same save saving scanning screen search secure securely security see select selected selecting " +
      "selection serve served service session sessions services set sets setting settings several share shared shares sharing should show showing shown similar similarly " +
      "simply since site site's sites small smooth smoothly so social some specific specified standard statistical statistics still storage store " +
      "stored stores storing strictly such support supports sure switch tailor tailored target targeted targeting technical technically technologies " +
      "technology text than thank that that's the their them then there these they they're they've third third-party this those through time times to toggle too tool " +
      "tools top track tracked tracker trackers tracking traffic transfer transferred turn type types under understand unique unless until up us usage " +
      "use used useful user user's users uses using value various vendor vendors version very via view viewing visit visited visiting visitor visitors " +
      "visits was way ways we we'd we'll we're we've web website website's websites welcome well were what when where whether which while who why will " +
      "window wish with withdraw withdrawal withdrawing withdrawn within without won't work working works would year years yes yet you you'd you'll " +
      "you're you've your yours"
    ).split(" ")
  );

  function isBannerSentence(text: string): boolean {
    if (!BANNER_WORDS.test(text)) return false;
    return (text.replace(/’/g, "'").match(/\p{L}[\p{L}\p{N}'-]*/gu) || []).every((word) => BANNER_TEXT.has(word.replace(/['-]+$/, "")));
  }

  const USES_COOKIES = /\b(?:we|(?:our|this) (?:web)?site) uses? cookies\b/;
  const OTHER_SUBJECT =
    /\b(?:payments?|orders|messages?|subscriptions?|newsletters?|accounts?|purchases?|deliver\w*|comments?|calls?|passwords?|edits?|photos?|documents?)\b/;
  // A dialog about these is never a cookie banner, also not in a sentence with "cookies".
  const OTHER_DECISION =
    /\b(?:pending|invit\w*|friends?|bookings?|reservations?|invoices?|members?|meetings?|requests?|teams?|followers?|approvals?|admi(?:t|ts|tted|ssions?)|wants? (?:to )?access)\b/;

  function asksForSomethingElse(text: string): boolean {
    for (const [, noun] of text.matchAll(ANSWERS)) if (!ANSWERED.test(noun ?? "")) return true;
    return false;
  }

  // An ordinary dialog may only mention cookies in passing. Its name, its first
  // headings, each sentence before "we use cookies", each question and each
  // answer it asks for must be about cookies too. Later sentences must be
  // ones that a cookie banner has.
  function asksAboutCookies(panel: PageElement, blocks: CopyBlock[]): boolean {
    const name = normalizeText(attr(panel, "aria-label"));
    if (name && !COOKIE_TOPIC.test(name)) return false;
    for (const source of ["aria-labelledby", "aria-describedby"]) {
      const text = referencedText(panel, source);
      if (text === null || (text && !COOKIE_TOPIC.test(text))) return false;
    }
    for (const block of blocks) {
      const heading = isHeading(block.el) ? normalizeText(block.text) : "";
      if (!/\p{L}/u.test(heading) || CATEGORY_HEADING.test(heading)) continue;
      if (!COOKIE_TOPIC.test(heading)) return false;
    }
    let found = false;
    for (const block of blocks) {
      for (const sentence of block.text.match(/[^.!?\n:;|–—]+[.!?\n:;|–—]*/g) || []) {
        const text = normalizeText(sentence);
        if (!/\p{L}/u.test(text)) continue;
        if (asksForSomethingElse(text) || OTHER_DECISION.test(text)) return false;
        if (USES_COOKIES.test(text)) found = true;
        else if (COOKIE_TOPIC.test(text)) continue;
        else if (!found || text.includes("?") || !isBannerSentence(text) || OTHER_SUBJECT.test(text)) return false;
      }
    }
    return found;
  }

  function hasPhrase(text: string, phrase: string): boolean {
    return new RegExp("\\b" + phrase + "\\b").test(text);
  }

  function isAcceptChoiceControl(el: PageElement): boolean {
    const tag = tagOf(el);
    if (tag === "button" || tag === "input" || tag === "a") return true;
    const role = (attr(el, "role") || "").trim().toLowerCase();
    return role === "button" || role === "link";
  }

  function hasAcceptChoice(panel: PageElement, candidate: PageElement): boolean {
    let found = false;
    function visit(node: DomNode | null | undefined, isRoot: boolean): void {
      if (found || !node) return;
      if (node.nodeType === 3) return;
      if (node.nodeType === 11) {
        for (const child of node.childNodes || []) {
          visit(child, false);
          if (found) return;
        }
        return;
      }
      if (node.nodeType !== 1) return;
      if (isHiddenByStyle(node as PageElement)) return;
      if (!isRoot && boundaryFlags(node as PageElement)) return;
      if (node !== candidate && isAcceptChoiceControl(node as PageElement)) {
        if (
          isVisibleInTree(node as PageElement, true) &&
          !(node as PageElement).disabled &&
          !hasAttr(node as PageElement, "disabled") &&
          attr(node as PageElement, "aria-disabled") !== "true" &&
          !node.inert &&
          !hasAttr(node as PageElement, "inert")
        ) {
          const raw = visibleTextOf(node as PageElement);
          if (!hasInvisibleChars(raw)) {
            const norm = normalizeText(raw);
            if (norm === "accept all" || norm === "accept all cookies") {
              found = true;
              return;
            }
          }
        }
      }
      if (node.shadowRoot) {
        visit(node.shadowRoot, false);
        return;
      }
      for (const child of node.childNodes || []) {
        visit(child, false);
        if (found) return;
      }
    }
    visit(panel, true);
    return found;
  }

  function hasStrictBannerEvidence(candidate: PageElement): boolean {
    const boundary = findBoundary(candidate);
    if (!boundary) return false;
    const blocks = collectCopyBlocks(boundary.el);
    if (boundary.generic) {
      if (!asksAboutCookies(boundary.el, blocks)) return false;
      return hasAcceptChoice(boundary.el, candidate);
    }
    const copy = normalizeText(blocks.map((block) => block.text).join(" "));
    if (OTHER_DECISION.test(copy)) return false;
    return (
      hasPhrase(copy, "we use cookies") ||
      hasPhrase(copy, "cookie preferences") ||
      hasPhrase(copy, "cookie consent")
    );
  }

  // What a vendor's banner is about, in the languages of the reject labels.
  const VENDOR_TOPIC =
    /privacy|privacidad|privacidade|privat|datenschutz|confidentialit|vie privée|consent|consenso|einwillig|zustimm|personal data|プライバシー|同意/;

  // The words of a container without its controls. None yet: the button decides.
  function isVendorText(node: PageElement): boolean {
    const text = normalizeText(shownText(node, true));
    return !/\p{L}/u.test(text) || COOKIE_WORD.test(text) || VENDOR_TOPIC.test(text);
  }

  function vendorContainerFor(el: PageElement, vendor: VendorRule): boolean {
    let paired = false;
    let node = parentOf(el);
    while (node && node.nodeType !== 9) {
      if (node.nodeType === 11) {
        if (!node.host) return false;
      } else if (isElement(node)) {
        for (const other of VENDOR_RULES) {
          if (other.id === vendor.id) continue;
          if (matchesAny(node, other.containers)) return false;
        }
        if (matchesAny(node, vendor.containers)) {
          // A page may use a vendor's names for a dialog about something else.
          if (subtreeMatches(node, (part) => isHeading(part) && OTHER_DECISION.test(normalizeText(shownText(part))))) return false;
          const name = referencedText(node, "aria-labelledby");
          if (name === null || OTHER_DECISION.test(`${normalizeText(attr(node, "aria-label"))} ${name}`)) return false;
          if (!isVendorText(node) || namesPrice(node)) return false;
          paired = true;
        }
      }
      node = parentOf(node);
    }
    return paired;
  }

  function isVendorEligible(el: PageElement, vendor: VendorRule): boolean {
    if (!vendorContainerFor(el, vendor)) return false;
    if (!checkControl(el, true)) return false;
    const norm = getLabel(el);
    if (!norm) return false;
    if (VENDOR_REJECT_LABELS.has(norm) || vendor.labels?.includes(norm) || COOKIE_REJECT_LABEL.test(norm)) return !mayCostMoney(el);
    if (ACCEPT_VETO.test(norm)) return false;
    return false;
  }

  function namesPrice(part: PageElement): boolean {
    return PAID.test(normalizeText(shownText(part)).normalize("NFD").replace(/\p{M}/gu, ""));
  }

  // Looks at the banner and at every dialog or fixed layer around it, not at the page.
  function mayCostMoney(el: PageElement): boolean {
    for (let node = parentOf(el); node; node = parentOf(node)) {
      if (isElement(node) && boundaryFlags(node) && namesPrice(node)) return true;
    }
    return false;
  }

  function isStrictEligible(el: PageElement): boolean {
    const tag = tagOf(el);
    if (tag !== "button" && tag !== "input") return false;
    const norm = getLabel(el);
    if (!norm) return false;
    if (ACCEPT_VETO.test(norm)) return false;
    const namesCookies = COOKIE_REJECT_LABEL.test(norm);
    if (!namesCookies && !STRICT_REJECT_LABELS.has(norm)) return false;
    if (!checkControl(el, false)) return false;
    if (mayCostMoney(el)) return false;
    // Such a button names cookies itself: it needs a banner, but no check of the words around it.
    return namesCookies ? Boolean(findBoundary(el)) : hasStrictBannerEvidence(el);
  }

  function collectCandidates(): Candidate[] {
    const map = new Map<PageElement, Candidate>();
    const touch = (el: unknown) => {
      if (!isElement(el)) return null;
      let rec = map.get(el);
      if (!rec) {
        rec = { el, vendorIds: new Set(), strict: false };
        map.set(el, rec);
      }
      return rec;
    };
    for (const root of allRoots(document)) {
      for (const vendor of VENDOR_RULES) {
        for (const selector of vendor.buttons) {
          for (const el of safeQueryAll(root, selector)) {
            const rec = touch(el);
            if (rec) rec.vendorIds.add(vendor.id);
          }
        }
      }
      for (const selector of UNPAIRED_SELECTORS) {
        for (const el of safeQueryAll(root, selector)) {
          const rec = touch(el);
          if (rec) rec.strict = true;
        }
      }
      for (const el of safeQueryAll(root, CONTROL_CANDIDATE_SELECTOR)) {
        const rec = touch(el);
        if (rec) rec.strict = true;
      }
    }
    return Array.from(map.values());
  }

  function isEligibleCandidate(rec: Candidate): boolean {
    if (rec.vendorIds.size > 0) {
      if (rec.vendorIds.size > 1) return false;
      const vendorId = rec.vendorIds.values().next().value;
      const vendor = VENDOR_RULES.find((rule) => rule.id === vendorId);
      if (!vendor) return false;
      return isVendorEligible(rec.el, vendor);
    }
    if (rec.strict) return isStrictEligible(rec.el);
    return false;
  }

  // Walk the document and all open shadow roots.
  function* allRoots(root: Root): Generator<Root, void, unknown> {
    yield root;
    const hosts = root.querySelectorAll("*");
    for (const el of hosts) {
      if (el.shadowRoot) yield* allRoots(el.shadowRoot);
    }
  }

  function elementAt(x: number, y: number): Element | null {
    let found = document.elementFromPoint(x, y);
    while (found?.shadowRoot) {
      const inner: Element | null = found.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === found) break;
      found = inner;
    }
    return found;
  }

  // Can a person read the label now? Nothing may lie over it or cut it off.
  function isLabelSeen(el: PageElement): boolean {
    const boxes: DOMRect[] = [];
    const visit = (node: Node): void => {
      const isText = node.nodeType === 3 && Boolean((node.textContent || "").trim());
      if (isText || tagOf(el) === "input") {
        const range = document.createRange();
        if (isText) range.selectNodeContents(node);
        else range.selectNode(node);
        boxes.push(...range.getClientRects());
        return;
      }
      for (const child of node.childNodes) visit(child);
    };
    visit(el);
    return boxes.length > 0 && boxes.every(({ left, top, width, height }) =>
      [0.1, 0.5, 0.9].every((across) => [0.25, 0.75].every((down) => {
        let node: DomNode | null = elementAt(left + width * across, top + height * down);
        while (node && node !== el) node = parentOf(node);
        return node === el;
      }))
    );
  }

  // A layer with "pointer-events: none" lets a click through, so the test above
  // cannot see it. If a fixed one may hide the button, leave the button alone.
  function isUnderGlass(el: PageElement): boolean {
    const box = el.getBoundingClientRect();
    const misses = (left: number, top: number, right: number, bottom: number) =>
      left >= box.right || right <= box.left || top >= box.bottom || bottom <= box.top;
    const isPainted = (style: CSSStyleDeclaration) =>
      Number(/^rgba\(.*, ([\d.]+)\)$/.exec(style.backgroundColor)?.[1] ?? "1") >= 0.5 || style.backgroundImage !== "none";
    for (const root of allRoots(document)) {
      for (const one of root.querySelectorAll("*")) {
        // A layer that only the style sheet adds, such as body::after.
        for (const part of ["::before", "::after"]) {
          const added = getComputedStyle(one, part);
          if (added.position !== "fixed" || added.pointerEvents !== "none" || added.visibility !== "visible") continue;
          if (["none", "normal"].includes(added.content) || added.display === "none" || !isPainted(added)) continue;
          if (Number(added.opacity) < 0.5 || Number(added.zIndex) < 0) continue;
          const [x, y, width, height] = [added.left, added.top, added.width, added.height].map(parseFloat);
          // A size that we cannot read may be anywhere.
          if (!misses(x, y, x + width, y + height)) return true;
        }
        const style = getComputedStyle(one);
        if (style.pointerEvents !== "none" || style.visibility !== "visible") continue;
        const { left, top, right, bottom } = one.getBoundingClientRect();
        if (misses(left, top, right, bottom)) continue;
        if (!isPainted(style) && !["img", "svg", "video", "canvas", "iframe"].includes(one.localName)) continue;
        let opacity = 1;
        let isFixed = false;
        let isBehind = false;
        let node: DomNode | null = one as unknown as DomNode;
        while (node && node !== el) {
          if (node.nodeType === 1) {
            const layer = getComputedStyle(node as unknown as Element);
            opacity *= Number(layer.opacity);
            // Inside a fixed layer, a negative place is still in front of the page.
            if (layer.position === "fixed") {
              isFixed = true;
              isBehind = false;
            }
            if (isFixed && Number(layer.zIndex) < 0) isBehind = true;
          }
          node = parentOf(node);
        }
        if (!node && isFixed && !isBehind && opacity >= 0.5 && !isInside(el, one)) return true;
      }
    }
    return false;
  }

  function isInside(el: PageElement, outer: Element): boolean {
    let node: DomNode | null = el;
    while (node && node !== (outer as unknown as DomNode)) node = parentOf(node);
    return Boolean(node);
  }

  const MOSTLY = 0.9;
  let watched: { el: PageElement; seen: boolean; watcher: IntersectionObserver } | null = null;

  function stopWatching(): void {
    watched?.watcher.disconnect();
    watched = null;
  }

  // A frame does not know where it lies in the page. The browser does, and it
  // answers a moment later: then we look again.
  function isOnScreen(el: PageElement): boolean {
    if (window.top === window) return true;
    if (watched?.el === el) return watched.seen;
    stopWatching();
    const watcher = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (watched?.el !== el || !last) return;
      watched.seen = last.intersectionRatio >= MOSTLY;
      if (watched.seen) visibleAttempt();
    }, { threshold: MOSTLY });
    watched = { el, seen: false, watcher };
    watcher.observe(el);
    return false;
  }

  let clickedOnce = false;
  let outcome: BannerOutcome | null = null;

  function clickReject(): boolean {
    if (clickedOnce) return false;
    const eligible = [];
    for (const rec of collectCandidates()) {
      if (isEligibleCandidate(rec)) eligible.push(rec);
    }
    if (eligible.length !== 1) return false;
    const target = eligible[0];
    if (!isEligibleCandidate(target)) return false;
    // An SVG link has no click(). Leave it, so its banner can still be hidden.
    const el = target.el;
    if (typeof el.click !== "function") return false;
    if (!isLabelSeen(el) || isUnderGlass(el) || !isOnScreen(el)) return false;
    clickedOnce = true;
    el.click();
    outcome = "rejected";
    return true;
  }

  // EasyList Cookie List generic hide selectors (loaded by banner-db.js),
  // batched into combined selectors so the one-shot fallback stays fast.
  const EASYLIST_HIDE = (() => {
    const list = globalThis.__CG_EASYLIST_HIDE;
    if (!Array.isArray(list)) return [];
    const chunks = [];
    for (let i = 0; i < list.length; i += 400) {
      chunks.push(list.slice(i, i + 400).join(","));
    }
    return chunks;
  })();

  const PROTECTED_NOTICE_SELECTORS = [
    "#alert-privacy-update",
    "#privacy-policy-updated",
    "#privacyNoticeUpdate",
    "#privacy-policy-notice",
    ".privacy-policy-notice",
    ".privacy-policy-notice-bar",
    "#privacy-alert",
    "#privacy-alert-blur",
    ".privacy-alert",
    ".rhweb-overlay-cookie-change",
  ];
  const MAIN_CONTENT_TAGS = new Set(["html", "body", "main", "article"]);

  function isProtectedNotice(el: PageElement): boolean {
    return isElement(el) && matchesAny(el, PROTECTED_NOTICE_SELECTORS);
  }

  function isMainContent(el: PageElement): boolean {
    if (!isElement(el)) return false;
    if (MAIN_CONTENT_TAGS.has(tagOf(el))) return true;
    return (attr(el, "role") || "").trim().toLowerCase() === "main";
  }

  function subtreeMatches(root: DomNode | null | undefined, predicate: (el: PageElement) => boolean): boolean {
    if (!root) return false;
    if (root.nodeType === 1) {
      if (predicate(root as PageElement)) return true;
      if (root.shadowRoot && subtreeMatches(root.shadowRoot, predicate)) {
        return true;
      }
    }
    for (const child of shownChildrenOf(root)) {
      if (child.nodeType === 1 && subtreeMatches(child, predicate)) return true;
    }
    return false;
  }

  // "Cookie" in the languages that do not use the English word.
  const COOKIE_WORD =
    /cookie|kuki|küpsis|evästee|informasjonskaps|kakor|ciastecz|çerez|süti|クッキー|쿠키|куки|печиво|עוגיות|ملفات تعريف الارتباط/i;
  const CONSENT_NAME = /cookie|consent|gdpr|rgpd|dsgvo|lgpd|ccpa/i;
  const POLICY_UPDATE = new RegExp(
    [
      "\\b(?:updated|changed|revised|amended|changes to|updates? to|new)\\b[^.]{0,60}\\b(?:privacy|terms|polic(?:y|ies))\\b",
      "\\b(?:policy|policies|privacy notice|terms(?: of \\w+)?) (?:has|have|was|were|is|are)(?: been)?(?: recently)? (?:updated|changed|revised|amended|changing)\\b",
      "\\b(?:updating|changing|revising|amending)\\b[^.]{0,60}\\b(?:privacy|terms|polic(?:y|ies))\\b",
      "\\b(?:policy|policies|notice|terms(?: of \\w+)?)\\b[^.]{0,30}\\b(?:takes? effect|comes? into (?:effect|force)|effective)\\b",
      "\\b(?:policy|policies|privacy|privacy notice|terms(?: of \\w+)?) (?:updates?|changes?|will (?:be )?(?:chang|updat|revis|amend)\\w*)\\b",
      "(?:atualiz|actualiz|mise? à jour|aktualisiert|geändert)[^.]{0,60}(?:privacidad|política|termos|términos|confidentialité|conditions|datenschutz|nutzungsbedingungen)",
    ].join("|"),
    "i"
  );
  const LONG_TEXT = 2000;
  const SHORT_NOTE = 400;
  const POLICY_HEADING =
    /\b(?:policy|policies|notice|statement|how long|retention|rights|what (?:data|information|we)|how we|política|politique|informativa)\b|richtlinie|erklärung/i;
  const CLOSE_LABEL =
    /^(?:[x×✕✖]|(?:close|dismiss|hide)(?: (?:this|the))?(?: cookie| privacy)?(?: (?:banner|notice|message|window|pop-?up|dialog))?|(?:ok,? |yes,? )?i understand|understood|got it|fechar|cerrar|entendi|entendido|fermer|j'ai compris|compris|schließen|verstanden|chiudi|(?:ho )?capito)[.!]?$/i;

  function shownText(node: DomNode | null | undefined, withoutControls = false): string {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent || "";
    if (node.nodeType === 1) {
      if (SKIP_COPY_TAGS.has(tagOf(node as PageElement))) return "";
      if (isHiddenByStyle(node as PageElement)) return "";
      if (withoutControls && isControlLabelElement(node as PageElement)) return "";
      if (node.shadowRoot) return shownText(node.shadowRoot, withoutControls);
    }
    let text = "";
    for (const child of shownChildrenOf(node)) text += " " + shownText(child, withoutControls);
    return text;
  }

  function isFloating(el: PageElement): boolean {
    if (boundaryFlags(el)?.generic) return true;
    return computedStyleOf(el)?.position === "sticky";
  }

  // The text that stays in the page when the floating parts are left out.
  function textBelowLayers(node: DomNode): string {
    if (node.nodeType === 3) return node.textContent || "";
    if (node.nodeType === 1) {
      const el = node as PageElement;
      if (SKIP_COPY_TAGS.has(tagOf(el)) || isHiddenByStyle(el) || isFloating(el)) return "";
    }
    let text = "";
    for (const child of node.shadowRoot ? node.shadowRoot.childNodes : shownChildrenOf(node)) text += textBelowLayers(child);
    return text;
  }

  // A banner floats above the page. One floating button in it does not count.
  // In the page it must be about cookies and have a button to answer. A short
  // note may have a button to close it instead.
  function looksLikeLayer(el: PageElement, text: string): boolean {
    if (isInLayer(el) || !textBelowLayers(el).trim()) return true;
    if (!COOKIE_WORD.test(text) || !hasAnswerButton(el)) return false;
    return text.length <= SHORT_NOTE || subtreeMatches(el, (part) => isAnswerButton(part) && !CLOSE_LABEL.test(answerLabel(part)));
  }

  function answerLabel(el: PageElement): string {
    return normalizeText(visibleTextOf(el)) || normalizeText(attr(el, "aria-label") || attr(el, "title"));
  }

  function hasAnswerButton(el: PageElement): boolean {
    return subtreeMatches(el, isAnswerButton);
  }

  function isInLayer(el: PageElement): boolean {
    let node: DomNode | null = el;
    while (node && node.nodeType !== 9) {
      if (isElement(node) && isFloating(node)) return true;
      node = shownParentOf(node);
    }
    return false;
  }

  function isAnswerButton(el: PageElement): boolean {
    const tag = tagOf(el);
    const isButton =
      tag === "button" ||
      (attr(el, "role") || "").trim().toLowerCase() === "button" ||
      (tag === "input" && /^(?:button|submit)$/i.test(attr(el, "type") || ""));
    if (!isButton || !isVisibleInTree(el, false)) return false;
    const label = answerLabel(el);
    if (/\b(?:terms|view|read|show|download)\b/.test(label)) return false;
    return VENDOR_REJECT_LABELS.has(label) || ACCEPT_VETO.test(label) || CLOSE_LABEL.test(label);
  }

  // A page part with its own policy heading is the policy, not a banner.
  function hasPolicyHeading(el: PageElement): boolean {
    return subtreeMatches(el, (node) => isHeading(node) && POLICY_HEADING.test(normalizeText(shownText(node))));
  }

  // Page text may use a banner's name. Leave it unless it looks like a banner:
  // it floats, or it has a button that answers or closes it.
  function looksLikePageText(el: PageElement): boolean {
    const text = shownText(el).replace(/\s+/g, " ").trim();
    if (POLICY_UPDATE.test(text)) return true;
    // A policy text may use a banner's name. In the page we always leave it, and
    // above the page if it has no answer button.
    if (hasPolicyHeading(el) && (!hasAnswerButton(el) || (!isInLayer(el) && textBelowLayers(el).trim()))) return true;
    if (text && !looksLikeLayer(el, text)) return true;
    if (matchesAny(el, HIDE_SELECTORS)) return false;
    if (text.length > LONG_TEXT) return true;
    if (!text) return false;
    if (COOKIE_WORD.test(text)) return false;
    return !CONSENT_NAME.test(`${attr(el, "id") || ""} ${attr(el, "class") || ""}`);
  }

  // Content of the page itself, unless it floats above the page.
  function isInsideMainContent(el: PageElement): boolean {
    if (boundaryFlags(el)?.generic) return false;
    let node = shownParentOf(el);
    while (node && node.nodeType !== 9) {
      if (isElement(node)) {
        const tag = tagOf(node);
        if (tag !== "html" && tag !== "body" && isMainContent(node)) return true;
        if (boundaryFlags(node)?.generic) return false;
      }
      node = shownParentOf(node);
    }
    return false;
  }

  function shouldSkipHide(el: PageElement): boolean {
    if (!isElement(el)) return true;
    if (isMainContent(el)) return true;
    if (subtreeMatches(el, isMainContent)) return true;
    if (isInsideMainContent(el)) return true;
    if (looksLikePageText(el)) return true;
    let node: DomNode | null = el;
    while (node && node.nodeType !== 9) {
      if (isElement(node) && isProtectedNotice(node)) return true;
      node = shownParentOf(node);
    }
    if (subtreeMatches(el, isProtectedNotice)) return true;
    return false;
  }

  // Sites keep an empty or invisible banner after it was answered. Only text
  // about cookies, or a consent frame, that was on screen counts as one that we hid.
  function isShownBanner(el: PageElement): boolean {
    if (subtreeMatches(el, (part) => tagOf(part) === "iframe" && CONSENT_NAME.test(attr(part, "title") || "") && isVisibleInTree(part, true))) return true;
    return COOKIE_WORD.test(shownText(el)) && subtreeMatches(el, (part) =>
      shownChildrenOf(part).some((node) => node.nodeType === 3 && Boolean((node.textContent || "").trim())) &&
      isVisibleInTree(part, true)
    );
  }

  // Hides them and says if one of them could be seen.
  function hideKnownBanners(): boolean {
    if (clickedOnce) return false;
    let hid = false;
    const seen = new Set<PageElement>();
    for (const root of allRoots(document)) {
      for (const sel of [...HIDE_SELECTORS, ...EASYLIST_HIDE]) {
        let nodes;
        try {
          nodes = root.querySelectorAll(sel);
        } catch {
          continue;
        }
        for (const el of nodes) {
          if (!isElement(el) || seen.has(el)) continue;
          seen.add(el);
          if (!el.style || shouldSkipHide(el)) continue;
          if (!hid) hid = isShownBanner(el);
          el.style.setProperty("display", "none", "important");
        }
      }
    }
    return hid;
  }

  const TOTAL_VISIBLE_MS = 8000;
  const POLL_MS = 400;

  let sessionEnded = false;
  let initialReadDone = false;
  let initialOverrideSet = false;
  let initialOverrideValue = false;
  let storageListener: ((changes: UnknownRecord, areaName: string) => void) | null = null;
  let visibilityListener: EventListener | null = null;
  let runningVisible = false;
  let remainingVisible = TOTAL_VISIBLE_MS;
  let visibleSince = 0;
  let observer: MutationObserver | null = null;
  let pollTimer: number | null = null;
  let deadlineTimer: number | null = null;

  function clearVisibleWork() {
    if (observer) {
      try {
        observer.disconnect();
      } catch {}
      observer = null;
    }
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
  }

  function pauseVisible() {
    if (runningVisible) {
      const elapsed = Math.max(0, Date.now() - visibleSince);
      remainingVisible = Math.max(0, remainingVisible - elapsed);
      runningVisible = false;
      visibleSince = 0;
    }
    clearVisibleWork();
  }

  function removeStorageListener() {
    if (!storageListener) return;
    try {
      api.storage.onChanged.removeListener(storageListener);
    } catch {}
    storageListener = null;
  }

  function removeVisibilityListener() {
    if (!visibilityListener) return;
    try {
      document.removeEventListener("visibilitychange", visibilityListener);
    } catch {}
    visibilityListener = null;
  }

  function stopSession() {
    if (sessionEnded) return;
    sessionEnded = true;
    stopWatching();
    pauseVisible();
    removeStorageListener();
    removeVisibilityListener();
  }

  function finishAtDeadline() {
    if (sessionEnded) return;
    if (document.visibilityState !== "visible") {
      pauseVisible();
      return;
    }
    if (!clickedOnce) {
      if (!clickReject() && !clickedOnce) {
        if (hideKnownBanners()) outcome = "hidden";
      }
    }
    stopSession();
  }

  function attemptVisibleClick() {
    if (sessionEnded) return true;
    if (document.visibilityState !== "visible") return false;
    if (clickedOnce) {
      stopSession();
      return true;
    }
    if (clickReject()) {
      stopSession();
      return true;
    }
    return false;
  }

  function visibleAttempt() {
    if (sessionEnded) return;
    if (document.visibilityState !== "visible") {
      pauseVisible();
      return;
    }
    attemptVisibleClick();
  }

  function startVisibleWork() {
    if (sessionEnded || runningVisible) return;
    if (document.visibilityState !== "visible") return;
    runningVisible = true;
    visibleSince = Date.now();
    if (remainingVisible <= 0) {
      finishAtDeadline();
      return;
    }
    observer = new MutationObserver(visibleAttempt);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    pollTimer = setInterval(visibleAttempt, POLL_MS);
    deadlineTimer = setTimeout(() => {
      if (sessionEnded) return;
      if (document.visibilityState !== "visible") {
        pauseVisible();
        return;
      }
      finishAtDeadline();
    }, remainingVisible);
    if (attemptVisibleClick()) return;
  }

  function handleVisibilityChange() {
    if (sessionEnded) return;
    if (document.visibilityState === "visible") {
      if (!runningVisible) startVisibleWork();
    } else {
      pauseVisible();
    }
  }

  function beginSession() {
    if (sessionEnded) return;
    visibilityListener = handleVisibilityChange;
    document.addEventListener("visibilitychange", visibilityListener);
    startVisibleWork();
  }

  function isOurPopup(sender: chrome.runtime.MessageSender): boolean {
    if (sender.id !== api.runtime.id || typeof sender.url !== "string") return false;
    return sender.url.split(/[?#]/)[0] === api.runtime.getURL("src/popup.html");
  }

  api.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isOurPopup(sender) || api.extension.inIncognitoContext !== false) return;
    if (!message || typeof message !== "object") return;
    const type = "type" in message ? message.type : undefined;
    if (type !== "banner-result" || !outcome) return;
    if (outcome === "rejected") {
      sendResponse({ banner: "rejected" });
      return;
    }
    setTimeout(() => {
      if (outcome) sendResponse({ banner: outcome });
    }, 150);
    return true;
  });

  function readInitialSetting() {
    let pending;
    try {
      pending = api.storage.local.get("autoReject");
    } catch {
      stopSession();
      return;
    }
    if (!pending || typeof pending.then !== "function") {
      stopSession();
      return;
    }
    pending.then(
      (result) => {
        if (sessionEnded) return;
        initialReadDone = true;
        if (initialOverrideSet) {
          if (initialOverrideValue) {
            beginSession();
          } else {
            stopSession();
          }
          return;
        }
        const stored = result ? result.autoReject : undefined;
        const enabled = stored === undefined ? true : Boolean(stored);
        if (enabled) {
          beginSession();
        } else {
          stopSession();
        }
      },
      () => {
        initialReadDone = true;
        stopSession();
      }
    );
  }

  storageListener = (changes, areaName) => {
    if (sessionEnded) return;
    if (areaName && areaName !== "local") return;
    if (
      !changes ||
      !Object.prototype.hasOwnProperty.call(changes, "autoReject")
    ) {
      return;
    }
    const change = (changes.autoReject as UnknownRecord) || {};
    const nextValue =
      change.newValue === undefined ? true : Boolean(change.newValue);
    if (!initialReadDone) {
      initialOverrideSet = true;
      initialOverrideValue = nextValue;
      if (!nextValue) {
        initialReadDone = true;
        stopSession();
      }
      return;
    }
    if (!nextValue) {
      stopSession();
    }
  };
  api.storage.onChanged.addListener(storageListener);
  readInitialSetting();
})();
