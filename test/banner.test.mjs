// Runs the REAL src/content.js (a plain IIFE, not a module) inside a small DOM
// model with parents, selectors, styles, shadow roots, frames and click counts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const SRC = readFileSync(
  fileURLToPath(new URL("../dist/src/content.js", import.meta.url)),
  "utf8"
);

// ── Tiny DOM model ──────────────────────────────────────────────────────────
class FakeNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
  }
  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  get textContent() {
    let out = "";
    for (const child of this.childNodes) out += child.textContent || "";
    return out;
  }
}

class TextNode extends FakeNode {
  constructor(data) {
    super(3);
    this.data = data;
  }
  get textContent() {
    return this.data;
  }
}

class ShadowRoot extends FakeNode {
  constructor(host) {
    super(11);
    this.host = host;
    this.parentNode = null;
  }
  getRootNode() {
    return this;
  }
  querySelectorAll(sel) {
    return descendants(this).filter((el) => matchesSelector(el, sel));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getElementById(id) {
    return descendants(this).find((el) => el.getAttribute("id") === id) ?? null;
  }
}

class FakeElement extends FakeNode {
  constructor(tag, options = {}) {
    super(1);
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.computedStyle = {
      display: "block",
      visibility: "visible",
      opacity: "1",
      position: "static",
      ...(options.style || {}),
    };
    this.setProperties = [];
    this.removedProperties = [];
    this.style = {
      setProperty: (prop, value, priority) => {
        this.setProperties.push({ prop, value, priority });
      },
      removeProperty: (prop) => {
        this.removedProperties.push(prop);
      },
    };
    this.value = options.value ?? "";
    this.disabled = false;
    this.inert = false;
    this.hidden = false;
    this.shadowRoot = null;
    this.clickCount = 0;
    this.onClick = options.onClick ?? null;
    this.rect = {
      width: 100,
      height: 30,
      top: 10,
      left: 10,
      right: 110,
      bottom: 40,
      ...(options.rect || {}),
    };
    this._rects = options.rects ?? null;
    if (options.id !== undefined) this.setAttribute("id", options.id);
    if (options.className !== undefined) {
      this.setAttribute("class", options.className);
    }
    if (options.attrs) {
      for (const [name, value] of Object.entries(options.attrs)) {
        this.setAttribute(name, value);
      }
    }
    if (options.disabled) this.setAttribute("disabled", "");
    if (options.hidden) this.setAttribute("hidden", "");
    if (options.inert) this.setAttribute("inert", "");
    if (options.value === undefined && this.attrs.has("value")) {
      this.value = this.attrs.get("value");
    }
  }
  setAttribute(name, value) {
    const key = name.toLowerCase();
    this.attrs.set(key, String(value));
    if (key === "disabled") this.disabled = true;
    if (key === "hidden") this.hidden = true;
    if (key === "inert") this.inert = true;
  }
  getAttribute(name) {
    const key = name.toLowerCase();
    return this.attrs.has(key) ? this.attrs.get(key) : null;
  }
  hasAttribute(name) {
    return this.attrs.has(name.toLowerCase());
  }
  matches(sel) {
    return matchesSelector(this, sel);
  }
  querySelectorAll(sel) {
    return descendants(this).filter((el) => matchesSelector(el, sel));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getRootNode() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node;
  }
  attachShadow() {
    const root = new ShadowRoot(this);
    this.shadowRoot = root;
    return root;
  }
  getClientRects() {
    const s = this.computedStyle;
    if (
      s.display === "none" ||
      s.visibility === "hidden" ||
      s.visibility === "collapse" ||
      this.hidden ||
      this.inert
    ) {
      return [];
    }
    if (this._rects) return this._rects;
    return [this.rect];
  }
  getBoundingClientRect() {
    if (this._rects) {
      return (
        this._rects[0] || {
          width: 0,
          height: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
        }
      );
    }
    return this.rect;
  }
  get innerText() {
    return visibleText(this);
  }
  click() {
    this.clickCount++;
    if (this.onClick) this.onClick(this);
  }
  get form() {
    if (this.hasAttribute("form")) return {};
    let node = this.parentNode;
    while (node) {
      if (node.nodeType === 1 && node.localName === "form") return node;
      node = node.parentNode;
    }
    return null;
  }
}

class FakeDocument extends FakeNode {
  constructor({
    headChildren = [],
    bodyChildren = [],
    url = "https://local.test/page",
    baseURI = null,
    width = 1024,
    height = 768,
    visibilityState = "visible",
  } = {}) {
    super(9);
    this.URL = url;
    this.baseURI = baseURI ?? url;
    this.visibilityState = visibilityState;
    this._eventListeners = new Map();
    this.documentElement = new FakeElement("html");
    this.documentElement.clientWidth = width;
    this.documentElement.clientHeight = height;
    this.head = new FakeElement("head");
    this.body = new FakeElement("body");
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    for (const child of headChildren) this.head.appendChild(child);
    for (const child of bodyChildren) this.body.appendChild(child);
  }
  querySelectorAll(sel) {
    return descendants(this).filter((el) => matchesSelector(el, sel));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getElementById(id) {
    return descendants(this).find((el) => el.getAttribute("id") === id) ?? null;
  }
  // Text lies where its element is, unless a test gives it another place.
  createRange() {
    let node;
    return {
      selectNodeContents: (next) => { node = next; },
      selectNode: (next) => { node = next; },
      getClientRects: () => {
        const el = node.nodeType === 3 ? node.parentNode : node;
        this.measured = el;
        return [{ ...el.rect, ...el.textRect }];
      },
    };
  }
  // All boxes of this model lie in one place. What was measured last is on top,
  // unless a test puts a cover over it. The browser tests use real places.
  elementFromPoint() {
    return this.cover ?? this.measured ?? null;
  }
  addEventListener(type, fn) {
    if (!this._eventListeners.has(type)) {
      this._eventListeners.set(type, new Set());
    }
    this._eventListeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._eventListeners.get(type)?.delete(fn);
  }
  dispatchEvent(type) {
    for (const fn of [...(this._eventListeners.get(type) || [])]) {
      fn({ type });
    }
  }
  setVisibility(state) {
    this.visibilityState = state;
    this.dispatchEvent("visibilitychange");
  }
  listenerCount(type) {
    return this._eventListeners.get(type)?.size ?? 0;
  }
}

function descendants(root) {
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes || []) {
      if (child.nodeType === 1) {
        out.push(child);
        walk(child);
      }
    }
  };
  walk(root);
  return out;
}

function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  for (const raw of selector.split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const tokens = part.split(/\s+/);
    if (!matchesSimple(el, tokens[tokens.length - 1])) continue;
    let node = el.parentNode;
    let idx = tokens.length - 2;
    while (idx >= 0 && node) {
      if (node.nodeType === 1 && matchesSimple(node, tokens[idx])) idx--;
      node = node.parentNode;
    }
    if (idx < 0) return true;
  }
  return false;
}

function matchesSimple(el, token) {
  let rest = token.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^([a-zA-Z][\w-]*|\*)/);
  if (tagMatch) {
    if (
      tagMatch[1] !== "*" &&
      el.localName !== tagMatch[1].toLowerCase()
    ) {
      return false;
    }
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest[0] === "#") {
      const m = rest.match(/^#([\w-]+)/);
      if (!m || el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === ".") {
      const m = rest.match(/^\.([\w-]+)/);
      if (!m) return false;
      const classes = (el.getAttribute("class") || "").split(/\s+/);
      if (!classes.includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === "[") {
      const m = rest.match(
        /^\[([\w-]+)(?:(\^=|\*=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/
      );
      if (!m) return false;
      const name = m[1];
      const op = m[2];
      const expected =
        m[3] ?? m[4] ?? (m[5] !== undefined ? m[5].trim() : null);
      if (op === undefined) {
        if (!el.hasAttribute(name)) return false;
      } else {
        if (!el.hasAttribute(name)) return false;
        const actual = el.getAttribute(name);
        if (op === "=" && actual !== expected) return false;
        if (op === "^=" && !actual.startsWith(expected)) return false;
        if (op === "*=" && !actual.includes(expected)) return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function renderVisibleText(el) {
  let out = "";
  for (const child of el.childNodes || []) {
    if (child.nodeType === 3) {
      out += child.data;
      continue;
    }
    if (child.nodeType !== 1) continue;
    if (
      child.hidden ||
      child.inert ||
      child.computedStyle.display === "none" ||
      child.computedStyle.visibility === "hidden" ||
      child.computedStyle.visibility === "collapse" ||
      ["script", "style", "noscript", "template"].includes(child.localName)
    ) {
      continue;
    }
    out += renderVisibleText(child);
  }
  return out;
}

function visibleText(el) {
  return renderVisibleText(el);
}

function h(tag, options = {}, ...children) {
  const el = new FakeElement(tag, options);
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      el.appendChild(new TextNode(String(child)));
    } else {
      el.appendChild(child);
    }
  }
  return el;
}

function makeDocument(opts = {}) {
  return new FakeDocument(opts);
}

function allElements(doc) {
  const out = [];
  const walk = (node) => {
    if (node.nodeType === 1) {
      out.push(node);
      if (node.shadowRoot) walk(node.shadowRoot);
    }
    for (const child of node.childNodes || []) walk(child);
  };
  walk(doc);
  return out;
}

function totalClicks(doc) {
  return allElements(doc).reduce((sum, el) => sum + el.clickCount, 0);
}

function createFakeClock() {
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  const clock = {
    now: () => now,
    setTimeout: (cb, delay, ...args) => {
      const id = nextId++;
      timers.set(id, {
        cb,
        args,
        time: now + Math.max(0, Number(delay) || 0),
        interval: null,
      });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: (cb, delay, ...args) => {
      const id = nextId++;
      const period = Math.max(1, Number(delay) || 1);
      timers.set(id, {
        cb,
        args,
        time: now + period,
        interval: period,
      });
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
    },
    advance: (ms) => {
      const target = now + Math.max(0, ms);
      while (true) {
        let nextIdFound = null;
        let nextTimer = null;
        for (const [id, timer] of timers) {
          if (timer.time > target) continue;
          if (
            !nextTimer ||
            timer.time < nextTimer.time ||
            (timer.time === nextTimer.time && id < nextIdFound)
          ) {
            nextIdFound = id;
            nextTimer = timer;
          }
        }
        if (!nextTimer) break;
        now = nextTimer.time;
        if (nextTimer.interval !== null) {
          nextTimer.time = now + nextTimer.interval;
          nextTimer.cb(...nextTimer.args);
        } else {
          timers.delete(nextIdFound);
          nextTimer.cb(...nextTimer.args);
        }
      }
      now = target;
    },
    activeTimers: () => {
      let timeouts = 0;
      let intervals = 0;
      for (const timer of timers.values()) {
        if (timer.interval === null) timeouts++;
        else intervals++;
      }
      return { timeouts, intervals, total: timeouts + intervals };
    },
  };
  return clock;
}

function storageThenable(value) {
  return {
    then(onFulfilled, onRejected) {
      try {
        if (typeof onFulfilled === "function") onFulfilled(value);
      } catch (error) {
        if (typeof onRejected === "function") onRejected(error);
      }
    },
  };
}

function rejectedThenable(error) {
  return {
    then(_onFulfilled, onRejected) {
      if (typeof onRejected === "function") onRejected(error);
    },
  };
}

function runContentScript(
  doc,
  {
    autoReject = true,
    styleTracker = null,
    clock = createFakeClock(),
    storageGet = null,
    easylistHide = [],
    inFrame = false,
    incognito = false,
  } = {}
) {
  const watchers = new Set();
  const activeObservers = new Set();
  const storageListeners = new Set();
  const local = {
    get(keys, cb) {
      if (typeof cb === "function") {
        if (storageGet) {
          const pending = storageGet(keys);
          if (pending && typeof pending.then === "function") {
            pending.then((value) => cb(value), () => {});
          }
        } else {
          cb({ autoReject });
        }
        return;
      }
      if (storageGet) return storageGet(keys);
      return storageThenable({ autoReject });
    },
  };
  const storage = {
    local,
    onChanged: {
      addListener(fn) {
        storageListeners.add(fn);
      },
      removeListener(fn) {
        storageListeners.delete(fn);
      },
    },
  };
  const messageListeners = new Set();
  const context = {
    document: doc,
    Date: {
      now: () => clock.now(),
    },
    getComputedStyle: (el, part) => {
      if (part) return { content: "none", ...el.parts?.[part] };
      if (styleTracker) styleTracker.push(el);
      return (
        el?.computedStyle || {
          display: "block",
          visibility: "visible",
          opacity: "1",
          position: "static",
        }
      );
    },
    MutationObserver: class {
      constructor(cb) {
        this.cb = cb;
      }
      observe() {
        activeObservers.add(this);
      }
      disconnect() {
        activeObservers.delete(this);
      }
    },
    IntersectionObserver: class {
      constructor(cb) {
        this.cb = cb;
      }
      observe(el) {
        this.el = el;
        watchers.add(this);
      }
      disconnect() {
        watchers.delete(this);
      }
    },
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    console,
    chrome: {
      extension: { inIncognitoContext: incognito },
      runtime: {
        id: "the-platter-test",
        getURL: (path) => `chrome-extension://the-platter-test/${path}`,
        onMessage: {
          addListener(fn) {
            messageListeners.add(fn);
          },
        },
      },
      storage,
    },
  };
  context.globalThis = context;
  context.window = context;
  context.top = inFrame ? {} : context;
  context.__CG_EASYLIST_HIDE = easylistHide;
  vm.createContext(context);
  vm.runInContext(SRC, context);
  return {
    doc,
    clock,
    advance: (ms) => clock.advance(ms),
    fireStorageChange: (changes, areaName = "local") => {
      for (const listener of [...storageListeners]) {
        listener(changes, areaName);
      }
    },
    storageListenerCount: () => storageListeners.size,
    visibilityListenerCount: () => doc.listenerCount("visibilitychange"),
    observerCount: () => activeObservers.size,
    watcherCount: () => watchers.size,
    showInFrame: (intersectionRatio) => {
      for (const watcher of [...watchers]) watcher.cb([{ target: watcher.el, intersectionRatio }]);
    },
    activeTimers: () => clock.activeTimers(),
    fireMutation: () => {
      for (const observer of [...activeObservers]) observer.cb();
    },
    askBannerResult: (
      message = { type: "banner-result" },
      sender = {
        id: "the-platter-test",
        url: "chrome-extension://the-platter-test/src/popup.html",
      }
    ) => {
      let reply;
      let keptOpen = false;
      for (const listener of [...messageListeners]) {
        const next = listener(message, sender, (value) => {
          reply = value;
        });
        keptOpen = keptOpen || next === true;
      }
      return {
        keptOpen: () => keptOpen,
        reply: () => reply,
      };
    },
  };
}

// ── Fixture helpers ──────────────────────────────────────────────────────────
const VENDORS = [
  {
    name: "OneTrust",
    buttons: ["#onetrust-reject-all-handler", ".ot-pc-refuse-all-handler"],
    containers: ["#onetrust-consent-sdk"],
  },
  {
    name: "Cookiebot",
    buttons: [
      "#CybotCookiebotDialogBodyButtonDecline",
      "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll",
    ],
    containers: ["#CybotCookiebotDialog"],
  },
  {
    name: "Usercentrics",
    buttons: ["[data-testid='uc-deny-all-button']"],
    containers: ["#usercentrics-root"],
  },
  {
    name: "Didomi",
    buttons: [
      "#didomi-notice-disagree-button",
      ".didomi-continue-without-agreeing",
    ],
    containers: ["#didomi-host"],
  },
  {
    name: "CookieYes",
    buttons: [".cky-btn-reject", "[data-cky-tag='reject-button']"],
    containers: [".cky-consent-container", ".cky-modal"],
  },
  {
    name: "Osano",
    buttons: [".osano-cm-denyAll", ".osano-cm-button--type_denyAll"],
    containers: [".osano-cm-window"],
  },
  {
    name: "TrustArc",
    buttons: ["#truste-consent-required"],
    containers: ["#truste-consent-track"],
  },
  {
    name: "Complianz",
    buttons: [".cmplz-deny"],
    containers: [".cmplz-cookiebanner"],
  },
  {
    name: "Cookie Information",
    buttons: ["#declineButton"],
    containers: [".coi-banner__wrapper"],
  },
  {
    name: "consentmanager",
    buttons: [".cmpboxbtnno"],
    containers: ["#cmpbox"],
  },
  {
    name: "Ryanair",
    buttons: ["[data-ref='cookie.no-thanks']"],
    containers: ["#cookie-popup-with-overlay"],
  },
];

const STRICT_LABELS = [
  "Reject all",
  "Reject all cookies",
  "Reject non-essential",
  "Reject optional",
  "Decline all",
  "Decline",
  "I decline",
  "Deny all",
  "Refuse all",
  "Only necessary",
  "Only essential",
  "Necessary only",
  "Necessary cookies only",
  "Do not consent",
];

const VENDOR_LABELS = [
  ...STRICT_LABELS,
  "Reject",
  "Deny",
  "Disagree",
  "Disagree and close",
  "Continue without agreeing",
  "Continue without accepting",
  "Use necessary cookies only",
  "Rejeitar",
  "Rejeitar tudo",
  "Rejeitar todos",
  "Recusar",
  "Recusar tudo",
  "Continuar sem aceitar",
  "Rechazar",
  "Rechazar todo",
  "Rechazar todas",
  "Denegar",
  "Continuar sin aceptar",
  "Refuser",
  "Tout refuser",
  "Continuer sans accepter",
  "Ablehnen",
  "Alle ablehnen",
  "Alles ablehnen",
  "Rifiuta",
  "Rifiuta tutto",
  "Continua senza accettare",
  "すべて拒否",
];

const CORE_VENDOR_LABELS = [
  "Reject all",
  "Deny",
  "Rejeitar tudo",
  "Alle ablehnen",
  "Tout refuser",
  "Rechazar todo",
  "Rifiuta tutto",
  "すべて拒否",
];

function optionsForSelector(selector) {
  if (selector.startsWith("#")) return { id: selector.slice(1) };
  if (selector.startsWith(".")) return { className: selector.slice(1) };
  const m = selector.match(/^\[([\w-]+)='([^']*)'\]$/);
  if (m) return { attrs: { [m[1]]: m[2] } };
  throw new Error(`unsupported vendor selector: ${selector}`);
}

function vendorButton(selector, label, extra = {}) {
  return h("button", { ...optionsForSelector(selector), ...extra }, label);
}

function vendorContainer(selector, children) {
  return h("div", optionsForSelector(selector), ...children);
}

function strictPanel(label, options = {}) {
  const reject = h(
    "button",
    { attrs: { type: "button" }, ...(options.buttonOptions || {}) },
    label
  );
  const accept = h("button", { attrs: { type: "button" } }, "Accept all");
  const panel = h(
    "div",
    {
      attrs: { role: "dialog" },
      ...(options.panelOptions || {}),
    },
    h("p", {}, options.copy ?? "We use cookies"),
    reject,
    accept
  );
  const doc = makeDocument({ bodyChildren: options.beforePanel ? [options.beforePanel, panel] : [panel], ...(options.doc || {}) });
  return { doc, reject, accept, panel };
}

function clickCase(build) {
  const { doc, targets = [] } = build();
  runContentScript(doc);
  return { doc, targets, clicks: totalClicks(doc) };
}

// ── Must click ───────────────────────────────────────────────────────────────
test("vendor table: every button/container pair clicks core labels", () => {
  const failures = [];
  let cases = 0;
  for (const vendor of VENDORS) {
    for (const containerSel of vendor.containers) {
      for (const buttonSel of vendor.buttons) {
        for (const label of CORE_VENDOR_LABELS) {
          cases++;
          const button = vendorButton(buttonSel, label);
          const panel = vendorContainer(containerSel, [button]);
          const doc = makeDocument({ bodyChildren: [panel] });
          runContentScript(doc);
          if (button.clickCount !== 1 || totalClicks(doc) !== 1) {
            failures.push(
              `${vendor.name} ${buttonSel} in ${containerSel} "${label}": clicks=${button.clickCount}/${totalClicks(doc)}`
            );
          }
        }
      }
    }
  }
  assert.equal(cases, 144);
  assert.deepEqual(failures, []);
});

test("vendor table clicks every other listed label", () => {
  const failures = [];
  const first = VENDORS[0];
  const buttonSel = first.buttons[0];
  const containerSel = first.containers[0];
  for (const label of VENDOR_LABELS) {
    if (CORE_VENDOR_LABELS.includes(label)) continue;
    const button = vendorButton(buttonSel, label);
    const panel = vendorContainer(containerSel, [button]);
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (button.clickCount !== 1 || totalClicks(doc) !== 1) {
      failures.push(`"${label}": clicks=${button.clickCount}/${totalClicks(doc)}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("vendor path accepts real OneTrust nesting, outer dialog, shadow host and hidden first candidate", () => {
  const failures = [];

  // Real OneTrust nesting: container > banner > alertdialog > button.
  {
    const button = h(
      "button",
      { id: "onetrust-reject-all-handler" },
      "Rejeitar tudo"
    );
    const inner = h(
      "div",
      { attrs: { role: "alertdialog" } },
      h("p", {}, "Usamos cookies"),
      button
    );
    const banner = h("div", { id: "onetrust-banner-sdk" }, inner);
    const container = h("div", { id: "onetrust-consent-sdk" }, banner);
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("real OneTrust nesting");
  }

  // Dialog around the container changes nothing.
  {
    const button = h("button", { className: "ot-pc-refuse-all-handler" }, "Reject all");
    const container = h("div", { id: "onetrust-consent-sdk" }, button);
    const outer = h("div", { attrs: { role: "dialog" } }, container);
    const doc = makeDocument({ bodyChildren: [outer] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("dialog around container");
  }

  // Padding dialog between button and container is still part of the banner.
  {
    const button = h("button", { id: "CybotCookiebotDialogBodyButtonDecline" }, "Deny");
    const panel = h("div", { attrs: { role: "dialog" } }, button);
    const container = h("div", { id: "CybotCookiebotDialog" }, panel);
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("inner dialog");
  }

  // Open shadow host: button inside shadow root, container outside it.
  {
    const host = h("div", { id: "shadow-host" });
    const root = host.attachShadow();
    const button = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
    root.appendChild(button);
    const container = h("div", { id: "onetrust-consent-sdk" }, host);
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("button in shadow root");
  }

  // Container inside shadow root with the button.
  {
    const host = h("div", { id: "shadow-host" });
    const root = host.attachShadow();
    const button = h("button", { className: "cmplz-deny" }, "Reject all");
    const container = h("div", { className: "cmplz-cookiebanner" }, button);
    root.appendChild(container);
    const doc = makeDocument({ bodyChildren: [host] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("container in shadow root");
  }

  // Hidden first candidate must not mask the valid following candidate.
  {
    const hidden = h(
      "button",
      { id: "onetrust-reject-all-handler", style: { display: "none" } },
      "Reject all"
    );
    const hiddenWrap = h("div", { style: { display: "none" } }, hidden);
    const visible = h("button", { className: "ot-pc-refuse-all-handler" }, "Reject all");
    const container = h("div", { id: "onetrust-consent-sdk" }, hiddenWrap, visible);
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (visible.clickCount !== 1 || hidden.clickCount !== 0) {
      failures.push(
        `hidden first candidate: visible=${visible.clickCount} hidden=${hidden.clickCount}`
      );
    }
  }

  assert.deepEqual(failures, []);
});

test("vendor path rejects acceptance labels and mixed/conflicting/invisible labels", () => {
  const failures = [];
  const acceptLabels = [
    "Accept all",
    "Accept",
    "Agree",
    "Allow",
    "Got it",
    "OK",
    "Aceitar",
    "Aceito",
    "Permitir",
    "Concordo",
    "Aceptar",
    "Accepter",
    "Autoriser",
    "Akzeptieren",
    "Zustimmen",
    "Accetta",
    "I agree",
    "Yes, accept all",
    "Alles akzeptieren",
    "Tout accepter",
    "Aceitar tudo",
    "Aceptar todo",
    "Accetta tutto",
    "允许所有",
    "すべて同意",
    "Reject all / Accept all",
    "Reject all Accept all",
    "",
    "Reject\u200Ball",
  ];
  for (const label of acceptLabels) {
    const button = vendorButton("#onetrust-reject-all-handler", label);
    const panel = vendorContainer("#onetrust-consent-sdk", [
      h("p", {}, "We use cookies"),
      button,
    ]);
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(`accept/mixed "${label}": clicks=${totalClicks(doc)}`);
    }
  }

  const conflictCases = [
    ["title conflict", { attrs: { type: "button", title: "Accept all" } }],
    ["aria-label conflict", { attrs: { type: "button", "aria-label": "Accept all" } }],
    [
      "aria-labelledby conflict",
      {
        attrs: { type: "button", "aria-labelledby": "lbl" },
        extra: [h("span", { id: "lbl" }, "Accept all")],
      },
    ],
    [
      "aria-labelledby unresolved",
      { attrs: { type: "button", "aria-labelledby": "missing" } },
    ],
    ["invisible aria format", { attrs: { type: "button", "aria-label": "Reject\u200Ball" } }],
  ];
  for (const [name, spec] of conflictCases) {
    const button = h("button", { attrs: spec.attrs }, "Reject all");
    const extra = spec.extra || [];
    const panel = vendorContainer("#onetrust-consent-sdk", [
      h("p", {}, "We use cookies"),
      ...extra,
      button,
    ]);
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(`${name}: clicks=${totalClicks(doc)}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("vendor path rejects buttons outside their container and conflicting vendors", () => {
  const failures = [];

  // Vendor button outside its own panel, with strict English evidence around it.
  {
    const button = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const dialog = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      button,
      accept
    );
    const doc = makeDocument({ bodyChildren: [dialog] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) failures.push(`outside panel: ${totalClicks(doc)}`);
  }

  // Vendor button inside a second vendor's container.
  {
    const button = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
    const container = h("div", { id: "didomi-host" }, button);
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) failures.push(`second vendor container: ${totalClicks(doc)}`);
  }

  // Vendor button inside its own container but also inside a second vendor's.
  {
    const button = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
    const own = h("div", { id: "onetrust-consent-sdk" }, button);
    const other = h("div", { id: "didomi-host" }, own);
    const doc = makeDocument({ bodyChildren: [other] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) failures.push(`conflicting vendors: ${totalClicks(doc)}`);
  }

  // Ordinary Decline button in a dialog inside a vendor container (outer evidence only).
  {
    const button = h("button", { attrs: { type: "button" } }, "Decline");
    const dialog = h("div", { attrs: { role: "dialog" } }, button);
    const container = h(
      "div",
      { id: "onetrust-consent-sdk" },
      h("p", {}, "We use cookies"),
      dialog
    );
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) failures.push(`ordinary Decline in vendor dialog: ${totalClicks(doc)}`);
  }

  // Two viable vendor choices must click nothing.
  {
    const a = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
    const b = h("button", { className: "ot-pc-refuse-all-handler" }, "Reject all");
    const container = h("div", { id: "onetrust-consent-sdk" }, a, b);
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) failures.push(`two vendor choices: ${totalClicks(doc)}`);
  }

  assert.deepEqual(failures, []);
});

test("vendor anchor link rules", () => {
  const failures = [];
  function check(name, buttonOptions, containerExtra = [], baseOptions = {}, expectClick) {
    const button = h("a", { id: "onetrust-reject-all-handler", ...buttonOptions }, "Reject all");
    const container = h("div", { id: "onetrust-consent-sdk" }, ...containerExtra, button);
    const doc = makeDocument({ bodyChildren: [container], ...baseOptions });
    runContentScript(doc);
    if ((button.clickCount === 1) !== expectClick) {
      failures.push(`${name}: clicks=${button.clickCount}`);
    }
  }

  check("paired anchor no link", {}, [], {}, true);
  check("paired anchor literal hash same base", { attrs: { href: "#" } }, [], {}, true);
  check("paired anchor different link", { attrs: { href: "https://other.test/x" } }, [], {}, false);
  check("paired anchor external base plus hash", { attrs: { href: "#" } }, [], { baseURI: "https://other.test/base" }, false);
  check("paired anchor target", { attrs: { href: "#", target: "_blank" } }, [], {}, false);
  check(
    "paired anchor inherited base target",
    { attrs: { href: "#" } },
    [],
    { headChildren: [h("base", { attrs: { target: "_blank" } })] },
    false
  );
  check("paired anchor ping", { attrs: { href: "#", ping: "https://other.test/p" } }, [], {}, false);
  check("paired anchor download", { attrs: { href: "#", download: "" } }, [], {}, false);

  // An ordinary strict control may never be an anchor, even inside a banner.
  {
    const action = h("a", { attrs: { href: "#" } }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const dialog = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      action,
      accept
    );
    const doc = makeDocument({ bodyChildren: [dialog] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) failures.push(`strict anchor: ${totalClicks(doc)}`);
  }

  assert.deepEqual(failures, []);
});

test("strict path clicks every allowed label in a real banner panel", () => {
  const failures = [];
  for (const label of STRICT_LABELS) {
    const { doc, reject, accept } = strictPanel(label);
    runContentScript(doc);
    if (reject.clickCount !== 1 || accept.clickCount !== 0 || totalClicks(doc) !== 1) {
      failures.push(`"${label}": reject=${reject.clickCount} accept=${accept.clickCount}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("strict path positive fixtures: vendor containers, generic pair, shadow, iframe, hidden first candidate", () => {
  const failures = [];

  // Ordinary button without vendor marker inside a OneTrust HIDE container.
  {
    const button = h("button", { attrs: { type: "button" } }, "Reject all");
    const container = h(
      "div",
      { id: "onetrust-consent-sdk" },
      h("p", {}, "We use cookies"),
      button
    );
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("strict OneTrust container");
  }

  // Ordinary button without vendor marker inside a COI HIDE container.
  {
    const button = h("button", { attrs: { type: "button" } }, "Only necessary");
    const container = h(
      "div",
      { className: "coi-banner__wrapper" },
      h("p", {}, "Cookie preferences"),
      button
    );
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("strict COI container");
  }

  // Fixed generic panel with Accept all sibling.
  {
    const reject = h("button", { attrs: { type: "button" } }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all cookies");
    const panel = h(
      "div",
      { style: { position: "fixed" } },
      h("p", {}, "We use cookies"),
      reject,
      accept
    );
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (reject.clickCount !== 1 || accept.clickCount !== 0) {
      failures.push("fixed generic panel");
    }
  }

  // Open shadow host with its own panel.
  {
    const host = h("div", { id: "shadow-host" });
    const root = host.attachShadow();
    const reject = h("button", { attrs: { type: "button" } }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      reject,
      accept
    );
    root.appendChild(panel);
    const doc = makeDocument({ bodyChildren: [host] });
    runContentScript(doc);
    if (reject.clickCount !== 1 || accept.clickCount !== 0) {
      failures.push("strict shadow panel");
    }
  }

  // Complete iframe document with its own complete banner panel.
  {
    const reject = h("button", { attrs: { type: "button" } }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      reject,
      accept
    );
    const iframeDoc = makeDocument({ bodyChildren: [panel] });
    runContentScript(iframeDoc);
    if (reject.clickCount !== 1 || accept.clickCount !== 0) {
      failures.push("complete iframe");
    }
  }

  // Hidden first candidate in a generic panel: click the visible second one.
  {
    const hidden = h(
      "button",
      { attrs: { type: "button" }, style: { display: "none" } },
      "Reject all"
    );
    const hiddenWrap = h("div", { style: { visibility: "hidden" } }, hidden);
    const visible = h("button", { attrs: { type: "button" } }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      hiddenWrap,
      visible,
      accept
    );
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (visible.clickCount !== 1 || hidden.clickCount !== 0) {
      failures.push(
        `strict hidden first: visible=${visible.clickCount} hidden=${hidden.clickCount}`
      );
    }
  }

  // HIDE container with "Cookie consent".
  {
    const button = h("button", { attrs: { type: "button" } }, "Necessary only");
    const container = h(
      "div",
      { className: "cmplz-cookiebanner" },
      h("p", {}, "Cookie consent"),
      button
    );
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (button.clickCount !== 1) failures.push("hide container cookie consent");
  }

  // Ordinary input[type=button] with its value as the label.
  {
    const button = h("input", { attrs: { type: "button", value: "Reject all" } });
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      button,
      accept
    );
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (button.clickCount !== 1 || accept.clickCount !== 0) {
      failures.push("input type button strict positive");
    }
  }

  assert.deepEqual(failures, []);
});

test("strict path must not click meeting Decline, Do Not Sell, normal cookie dialog or outside-banner negatives", () => {
  const failures = [];
  function checkZero(name, build) {
    const doc = build();
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(`${name}: clicks=${totalClicks(doc)}`);
    }
  }

  // Meeting invitation with Decline.
  checkZero("meeting Decline", () => {
    const decline = h("button", { attrs: { type: "button" } }, "Decline");
    const accept = h("button", { attrs: { type: "button" } }, "Accept");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "Meeting invitation"),
      decline,
      accept
    );
    return makeDocument({ bodyChildren: [panel] });
  });

  // Do Not Sell My Personal Information.
  checkZero("Do Not Sell", () => {
    const button = h("button", { attrs: { type: "button" } }, "Do Not Sell My Personal Information");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      button,
      accept
    );
    return makeDocument({ bodyChildren: [panel] });
  });

  // Normal dialog that merely mentions cookies (no matching phrase, no accept choice).
  checkZero("normal dialog mentions cookies", () => {
    const decline = h("button", { attrs: { type: "button" } }, "Reject all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "This page mentions cookies and consent."),
      decline
    );
    return makeDocument({ bodyChildren: [panel] });
  });

  // Ordinary old #1 negatives outside any banner.
  checkZero("Accept all with OneTrust reject id", () => {
    const button = h("button", { id: "onetrust-reject-all-handler" }, "Accept all");
    return makeDocument({ bodyChildren: [button] });
  });
  checkZero("Accept all with #declineButton", () => {
    const button = h("button", { id: "declineButton" }, "Accept all");
    return makeDocument({ bodyChildren: [button] });
  });
  checkZero("Decline offer outside banner", () => {
    const button = h("button", { attrs: { type: "button" } }, "Decline offer");
    return makeDocument({ bodyChildren: [button] });
  });
  checkZero("ordinary Decline outside banner", () => {
    const button = h("button", { attrs: { type: "button" } }, "Decline");
    return makeDocument({ bodyChildren: [button] });
  });
  checkZero("strict link outside banner", () => {
    const button = h("a", { attrs: { href: "#" } }, "Reject all");
    return makeDocument({ bodyChildren: [button] });
  });
  checkZero("strict submit outside banner", () => {
    const button = h("input", { attrs: { type: "submit", value: "Reject all" } });
    return makeDocument({ bodyChildren: [button] });
  });
  checkZero("role-only button outside banner", () => {
    const button = h("div", { attrs: { role: "button" } }, "Reject all");
    return makeDocument({ bodyChildren: [button] });
  });

  // Parent-only iframe evidence: child frame has a panel and button but no own copy.
  checkZero("parent-only iframe evidence", () => {
    const parent = makeDocument({
      bodyChildren: [
        h(
          "div",
          { attrs: { role: "dialog" } },
          h("p", {}, "We use cookies"),
          h("button", { attrs: { type: "button" } }, "Reject all"),
          h("button", { attrs: { type: "button" } }, "Accept all")
        ),
      ],
    });
    void parent;
    const childReject = h("button", { attrs: { type: "button" } }, "Reject all");
    const childAccept = h("button", { attrs: { type: "button" } }, "Accept all");
    const childPanel = h(
      "div",
      { attrs: { role: "dialog" } },
      childReject,
      childAccept
    );
    const childDoc = makeDocument({ bodyChildren: [childPanel] });
    runContentScript(childDoc); // child frame script runs in its own document
    // Parent evidence must not be used by the child; check the child result.
    return childDoc;
  });

  assert.deepEqual(failures, []);
});

test("strict path rejects label conflicts, unsafe controls, hidden/offscreen and two choices", () => {
  const failures = [];
  function checkZero(name, build) {
    const doc = build();
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(`${name}: clicks=${totalClicks(doc)}`);
    }
  }
  function panelWith(button, opts = {}) {
    return h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, opts.copy ?? "We use cookies"),
      button,
      opts.noAccept ? null : h("button", { attrs: { type: "button" } }, "Accept all")
    );
  }

  // Acceptance labels on strict path.
  for (const label of [
    "Accept all",
    "Accept",
    "Agree",
    "Allow",
    "Got it",
    "OK",
    "Aceitar",
    "Aceito",
    "Permitir",
    "Concordo",
    "Aceptar",
    "Accepter",
    "Autoriser",
    "Akzeptieren",
    "Zustimmen",
    "Accetta",
    "I agree",
    "Yes, accept all",
    "Alles akzeptieren",
    "Tout accepter",
    "Aceitar tudo",
    "Aceptar todo",
    "Accetta tutto",
    "允许所有",
    "すべて同意",
    "Could not consent",
  ]) {
    checkZero(`strict accept "${label}"`, () =>
      makeDocument({
        bodyChildren: [
          panelWith(h("button", { attrs: { type: "button" } }, label)),
        ],
      })
    );
  }

  // Mixed actions, Do not sell, blank labels.
  for (const label of [
    "Reject all / Accept all",
    "Reject all Accept all",
    "Do not sell",
    "Do not sell my personal information",
    "",
    "Reject\u200Ball",
  ]) {
    checkZero(`strict label "${label}"`, () =>
      makeDocument({
        bodyChildren: [
          panelWith(h("button", { attrs: { type: "button" } }, label)),
        ],
      })
    );
  }

  // Conflicting title or ARIA and unresolved references.
  checkZero("title conflict", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            { attrs: { type: "button", title: "Accept all" } },
            "Reject all"
          )
        ),
      ],
    })
  );
  checkZero("aria-label conflict", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            { attrs: { type: "button", "aria-label": "Accept all" } },
            "Reject all"
          )
        ),
      ],
    })
  );
  checkZero("aria-labelledby conflict", () => {
    const ref = h("span", { id: "label-ref" }, "Accept all");
    const button = h(
      "button",
      { attrs: { type: "button", "aria-labelledby": "label-ref" } },
      "Reject all"
    );
    return makeDocument({
      bodyChildren: [h("div", { attrs: { role: "dialog" } }, ref, h("p", {}, "We use cookies"), button, h("button", { attrs: { type: "button" } }, "Accept all"))],
    });
  });
  checkZero("aria-labelledby unresolved", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            { attrs: { type: "button", "aria-labelledby": "missing-id" } },
            "Reject all"
          )
        ),
      ],
    })
  );

  // Unsafe controls: disabled, inert, hidden ancestor, transparent, offscreen, zero rect.
  checkZero("disabled button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(h("button", { attrs: { type: "button", disabled: "" } }, "Reject all")),
      ],
    })
  );
  checkZero("inert button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(h("button", { attrs: { type: "button", inert: "" } }, "Reject all")),
      ],
    })
  );
  checkZero("hidden ancestor", () => {
    const button = h("button", { attrs: { type: "button" } }, "Reject all");
    const hiddenAncestor = h("div", { style: { display: "none" } }, button);
    return makeDocument({
      bodyChildren: [
        h(
          "div",
          { attrs: { role: "dialog" } },
          h("p", {}, "We use cookies"),
          hiddenAncestor,
          h("button", { attrs: { type: "button" } }, "Accept all")
        ),
      ],
    });
  });
  checkZero("transparent button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            { attrs: { type: "button" }, style: { opacity: "0" } },
            "Reject all"
          )
        ),
      ],
    })
  );
  checkZero("offscreen button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            {
              attrs: { type: "button" },
              rect: { width: 100, height: 30, top: -100, left: 10, right: 110, bottom: -70 },
            },
            "Reject all"
          )
        ),
      ],
    })
  );
  checkZero("zero-sized button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            {
              attrs: { type: "button" },
              rect: { width: 0, height: 0, top: 10, left: 10, right: 10, bottom: 10 },
            },
            "Reject all"
          )
        ),
      ],
    })
  );

  // Forms, submit/reset, links, nested interactive, role-only.
  checkZero("button inside form", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "form",
            {},
            h("button", { attrs: { type: "button" } }, "Reject all")
          )
        ),
      ],
    })
  );
  checkZero("button with form owner attribute", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h(
            "button",
            { attrs: { type: "button", form: "some-form" } },
            "Reject all"
          )
        ),
      ],
    })
  );
  checkZero("submit button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h("button", { attrs: { type: "submit" } }, "Reject all")
        ),
      ],
    })
  );
  checkZero("reset button", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h("button", { attrs: { type: "reset" } }, "Reject all")
        ),
      ],
    })
  );
  checkZero("input submit", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h("input", { attrs: { type: "submit", value: "Reject all" } })
        ),
      ],
    })
  );
  checkZero("input reset", () =>
    makeDocument({
      bodyChildren: [
        panelWith(
          h("input", { attrs: { type: "reset", value: "Reject all" } })
        ),
      ],
    })
  );
  checkZero("link descendant", () => {
    const button = h("button", { attrs: { type: "button" } }, "Reject all");
    const anchor = h("a", { attrs: { href: "#" } }, button);
    return makeDocument({ bodyChildren: [panelWith(anchor)] });
  });
  checkZero("anchor control", () =>
    makeDocument({
      bodyChildren: [
        panelWith(h("a", { attrs: { href: "#" } }, "Reject all")),
      ],
    })
  );
  checkZero("role-only div", () =>
    makeDocument({
      bodyChildren: [
        panelWith(h("div", { attrs: { role: "button" } }, "Reject all")),
      ],
    })
  );
  checkZero("nested interactive", () => {
    const inner = h("button", { attrs: { type: "button" } }, "Reject all");
    const outer = h("button", { attrs: { type: "button" } }, inner);
    return makeDocument({ bodyChildren: [panelWith(outer)] });
  });

  // Two viable choices.
  checkZero("two viable strict choices", () => {
    const a = h("button", { attrs: { type: "button" } }, "Reject all");
    const b = h("button", { attrs: { type: "button" } }, "Reject all");
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      a,
      b,
      accept
    );
    return makeDocument({ bodyChildren: [panel] });
  });

  assert.deepEqual(failures, []);
});

test("strict path skips style checks for plain links", () => {
  const links = [];
  for (let i = 0; i < 150; i++) {
    links.push(h("a", { attrs: { href: `/page-${i}` } }, `Page ${i}`));
  }
  const doc = makeDocument({
    bodyChildren: [h("nav", {}, ...links)],
  });
  const styleCalls = [];
  runContentScript(doc, { styleTracker: styleCalls });
  assert.equal(
    styleCalls.length,
    0,
    `unexpected getComputedStyle calls: ${styleCalls.length}`
  );
});

test("review round 1 rule 1: vendor button with unlisted label is not clicked", () => {
  const failures = [];
  for (const label of ["Reject and subscribe", "Manage options"]) {
    const button = h(
      "button",
      { id: "onetrust-reject-all-handler" },
      label
    );
    const container = h(
      "div",
      { id: "onetrust-consent-sdk" },
      h("p", {}, "We use cookies"),
      button
    );
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(`"${label}": clicks=${totalClicks(doc)}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("review round 1 rule 2: strict path rejects vendor-only labels", () => {
  const failures = [];
  for (const label of ["Reject", "Deny", "Rejeitar tudo"]) {
    const { doc, reject, accept } = strictPanel(label);
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(
        `"${label}": reject=${reject.clickCount} accept=${accept.clickCount}`
      );
    }
  }
  assert.deepEqual(failures, []);
});

test("review round 1 rule 3: curated container without cookie phrase is not clicked", () => {
  const button = h("button", { attrs: { type: "button" } }, "Reject all");
  const container = h(
    "div",
    { className: "coi-banner__wrapper" },
    h("p", {}, "Manage your settings"),
    button
  );
  const doc = makeDocument({ bodyChildren: [container] });
  runContentScript(doc);
  assert.equal(totalClicks(doc), 0);
});

test("review round 1 rule 4: aria-disabled button is not clicked", () => {
  const button = h(
    "button",
    { attrs: { type: "button", "aria-disabled": "true" } },
    "Reject all"
  );
  const accept = h("button", { attrs: { type: "button" } }, "Accept all");
  const panel = h(
    "div",
    { attrs: { role: "dialog" } },
    h("p", {}, "We use cookies"),
    button,
    accept
  );
  const doc = makeDocument({ bodyChildren: [panel] });
  runContentScript(doc);
  assert.equal(totalClicks(doc), 0);
});

test("review round 1 rule 5: aria-hidden ancestor button is not clicked", () => {
  const button = h("button", { attrs: { type: "button" } }, "Reject all");
  const wrapped = h("div", { attrs: { "aria-hidden": "true" } }, button);
  const accept = h("button", { attrs: { type: "button" } }, "Accept all");
  const panel = h(
    "div",
    { attrs: { role: "dialog" } },
    h("p", {}, "We use cookies"),
    wrapped,
    accept
  );
  const doc = makeDocument({ bodyChildren: [panel] });
  runContentScript(doc);
  assert.equal(totalClicks(doc), 0);
});

test("review round 1 rule 6: button inside disabled fieldset is not clicked", () => {
  const button = h("button", { attrs: { type: "button" } }, "Reject all");
  const fieldset = h("fieldset", { attrs: { disabled: "" } }, button);
  const accept = h("button", { attrs: { type: "button" } }, "Accept all");
  const panel = h(
    "div",
    { attrs: { role: "dialog" } },
    h("p", {}, "We use cookies"),
    fieldset,
    accept
  );
  const doc = makeDocument({ bodyChildren: [panel] });
  runContentScript(doc);
  assert.equal(totalClicks(doc), 0);
});

test("review round 1 rule 7: button below or right of the viewport is not clicked", () => {
  const failures = [];
  const cases = [
    [
      "below",
      { width: 100, height: 30, top: 900, left: 10, right: 110, bottom: 930 },
    ],
    [
      "right",
      { width: 100, height: 30, top: 10, left: 1100, right: 1200, bottom: 40 },
    ],
  ];
  for (const [name, rect] of cases) {
    const button = h(
      "button",
      { attrs: { type: "button" }, rect },
      "Reject all"
    );
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      button,
      accept
    );
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    if (totalClicks(doc) !== 0) {
      failures.push(`${name}: clicks=${totalClicks(doc)}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("review round 1 rule 8: We use cookies only in a nested panel is not clicked", () => {
  const reject = h("button", { attrs: { type: "button" } }, "Reject all");
  const accept = h("button", { attrs: { type: "button" } }, "Accept all");
  const nested = h(
    "div",
    { attrs: { role: "dialog" } },
    h("p", {}, "We use cookies")
  );
  const outer = h(
    "div",
    { attrs: { role: "dialog" } },
    nested,
    reject,
    accept
  );
  const doc = makeDocument({ bodyChildren: [outer] });
  runContentScript(doc);
  assert.equal(totalClicks(doc), 0);
});

test("review round 1 rule 9: Accept all only in a nested panel is not clicked", () => {
  const reject = h("button", { attrs: { type: "button" } }, "Reject all");
  const nestedAccept = h(
    "button",
    { attrs: { type: "button" } },
    "Accept all"
  );
  const nested = h(
    "div",
    { attrs: { role: "dialog" } },
    nestedAccept
  );
  const outer = h(
    "div",
    { attrs: { role: "dialog" } },
    h("p", {}, "We use cookies"),
    nested,
    reject
  );
  const doc = makeDocument({ bodyChildren: [outer] });
  runContentScript(doc);
  assert.equal(totalClicks(doc), 0);
});

test("strict path requires the right banner evidence and boundary", () => {
  const failures = [];
  function check(name, build, expectClick) {
    const { doc, target } = build();
    runContentScript(doc);
    const clicked = target ? target.clickCount : totalClicks(doc);
    if ((clicked === 1) !== expectClick || totalClicks(doc) > (expectClick ? 1 : 0)) {
      failures.push(`${name}: clicks=${clicked}/${totalClicks(doc)}`);
    }
  }

  // Generic dialog needs "we use cookies", not just "cookie preferences".
  check(
    "generic dialog cookie preferences only",
    () => strictPanel("Reject all", { copy: "Cookie preferences" }),
    false
  );
  // Generic dialog needs a visible Accept all/Accept all cookies choice.
  check(
    "generic dialog no accept sibling",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const panel = h(
        "div",
        { attrs: { role: "dialog" } },
        h("p", {}, "We use cookies"),
        reject
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: reject };
    },
    false
  );
  check(
    "generic dialog hidden accept sibling",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h(
        "button",
        { attrs: { type: "button" }, style: { display: "none" } },
        "Accept all"
      );
      const panel = h(
        "div",
        { attrs: { role: "dialog" } },
        h("p", {}, "We use cookies"),
        reject,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: reject };
    },
    false
  );
  check(
    "fixed panel needs we use cookies and accept",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h("button", { attrs: { type: "button" } }, "Accept all cookies");
      const panel = h(
        "div",
        { style: { position: "fixed" } },
        h("p", {}, "We use cookies"),
        reject,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: reject };
    },
    true
  );
  check(
    "fixed panel cookie consent lacks we use cookies",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const panel = h(
        "div",
        { style: { position: "fixed" } },
        h("p", {}, "Cookie consent"),
        reject,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: reject };
    },
    false
  );
  check(
    "hide container cookie consent",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const container = h(
        "div",
        { className: "cmplz-cookiebanner" },
        h("p", {}, "Cookie consent"),
        reject
      );
      const doc = makeDocument({ bodyChildren: [container] });
      return { doc, target: reject };
    },
    true
  );
  check(
    "no panel with page evidence",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const doc = makeDocument({
        bodyChildren: [h("p", {}, "We use cookies"), reject, accept],
      });
      return { doc, target: reject };
    },
    false
  );
  check(
    "nested panel does not lend evidence",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const inner = h("div", { attrs: { role: "dialog" } }, reject, accept);
      const outer = h(
        "div",
        { attrs: { role: "dialog" } },
        h("p", {}, "We use cookies"),
        inner
      );
      const doc = makeDocument({ bodyChildren: [outer] });
      return { doc, target: reject };
    },
    false
  );
  check(
    "hidden evidence text does not count",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const panel = h(
        "div",
        { attrs: { role: "dialog" } },
        h("p", { style: { display: "none" } }, "We use cookies"),
        reject,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: reject };
    },
    false
  );
  check(
    "control label is not evidence",
    () => {
      const reject = h("button", { attrs: { type: "button" } }, "Reject all");
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const copyControl = h("button", { attrs: { type: "button" } }, "We use cookies");
      const panel = h(
        "div",
        { attrs: { role: "dialog" } },
        copyControl,
        reject,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: reject };
    },
    false
  );

  // Quantcast secondary style alone does not prove rejection.
  check(
    "Quantcast secondary without reject label",
    () => {
      const button = h(
        "button",
        { attrs: { mode: "secondary", type: "button" } },
        "Learn more"
      );
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const panel = h(
        "div",
        { className: "qc-cmp2-container" },
        h("p", {}, "We use cookies"),
        button,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: button };
    },
    false
  );
  check(
    "Quantcast secondary with reject label and panel",
    () => {
      const button = h(
        "button",
        { attrs: { mode: "secondary", type: "button" } },
        "Reject all"
      );
      const accept = h("button", { attrs: { type: "button" } }, "Accept all");
      const panel = h(
        "div",
        { className: "qc-cmp2-container" },
        h("p", {}, "We use cookies"),
        button,
        accept
      );
      const doc = makeDocument({ bodyChildren: [panel] });
      return { doc, target: button };
    },
    true
  );

  assert.deepEqual(failures, []);
});

// ── Step 2b: delayed actions ─────────────────────────────────────────────────
const NOTICE_SELECTORS = [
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

function isDisplayNone(el) {
  return el.setProperties.some(
    (entry) => entry.prop === "display" && entry.value === "none"
  );
}

function elementForSelector(selector, extraClass = "") {
  if (selector.startsWith("#")) {
    return h("div", {
      id: selector.slice(1),
      className: extraClass,
    });
  }
  if (selector.startsWith(".")) {
    const base = selector.slice(1);
    return h("div", {
      className: extraClass ? `${base} ${extraClass}` : base,
    });
  }
  throw new Error(`unsupported selector: ${selector}`);
}

function deferredStorage() {
  let resolveRead = null;
  let rejectRead = null;
  const pending = {
    then(onFulfilled, onRejected) {
      resolveRead = onFulfilled;
      rejectRead = onRejected;
    },
  };
  return {
    pending,
    resolve: (value) => resolveRead?.(value),
    reject: (error) => rejectRead?.(error),
  };
}

test("2b start and stop: off timing, read failure, missing value, cleanup", () => {
  // Off before start.
  {
    const { doc, reject } = strictPanel("Reject all");
    const ctrl = runContentScript(doc, { autoReject: false });
    ctrl.advance(10000);
    assert.equal(totalClicks(doc), 0);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
    assert.equal(reject.clickCount, 0);
  }

  // A change to off during the first read wins over the read.
  {
    const deferred = deferredStorage();
    const { doc, reject } = strictPanel("Reject all");
    const ctrl = runContentScript(doc, {
      storageGet: () => deferred.pending,
    });
    assert.equal(ctrl.storageListenerCount(), 1);
    assert.equal(totalClicks(doc), 0);
    ctrl.fireStorageChange({
      autoReject: { oldValue: true, newValue: false },
    });
    deferred.resolve({ autoReject: true });
    assert.equal(reject.clickCount, 0);
    assert.equal(totalClicks(doc), 0);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
  }

  // A failed read does nothing.
  {
    const { doc, reject } = strictPanel("Reject all");
    const ctrl = runContentScript(doc, {
      storageGet: () => rejectedThenable(new Error("read failed")),
    });
    ctrl.advance(10000);
    assert.equal(reject.clickCount, 0);
    assert.equal(totalClicks(doc), 0);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
  }

  // A missing value means on.
  {
    const { doc, reject } = strictPanel("Reject all");
    const ctrl = runContentScript(doc, {
      storageGet: () => storageThenable({}),
    });
    assert.equal(reject.clickCount, 1);
    assert.equal(totalClicks(doc), 1);
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
  }
});

test("2b off switch stops while polling and removes listeners/timers", () => {
  const accept = h("button", { attrs: { type: "button" } }, "Accept all");
  const panel = h(
    "div",
    { attrs: { role: "dialog" } },
    h("p", {}, "We use cookies"),
    accept
  );
  const banner = h(
    "div",
    { className: "cmplz-cookiebanner" },
    h("p", {}, "Usamos cookies")
  );
  const doc = makeDocument({ bodyChildren: [panel, banner] });
  const ctrl = runContentScript(doc);
  ctrl.advance(1000);
  assert.equal(ctrl.observerCount(), 1);
  assert.ok(ctrl.activeTimers().total > 0);
  ctrl.fireStorageChange({
    autoReject: { oldValue: true, newValue: false },
  });
  assert.equal(ctrl.observerCount(), 0);
  assert.deepEqual(ctrl.activeTimers(), {
    timeouts: 0,
    intervals: 0,
    total: 0,
  });
  assert.equal(ctrl.storageListenerCount(), 0);
  assert.equal(ctrl.visibilityListenerCount(), 0);
  const reject = h(
    "button",
    { attrs: { type: "button" } },
    "Reject all"
  );
  panel.appendChild(reject);
  ctrl.fireMutation();
  ctrl.advance(10000);
  assert.equal(reject.clickCount, 0);
  assert.equal(totalClicks(doc), 0);
  assert.equal(isDisplayNone(banner), false);
  assert.equal(isDisplayNone(panel), false);
});

test("2b visible time only: hidden start, long hidden, 7 s hidden, switches", () => {
  // Starts hidden and does nothing; clicks when shown.
  {
    const { doc, reject, accept } = strictPanel("Reject all");
    doc.visibilityState = "hidden";
    const ctrl = runContentScript(doc);
    assert.equal(totalClicks(doc), 0);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    doc.setVisibility("visible");
    assert.equal(reject.clickCount, 1);
    assert.equal(accept.clickCount, 0);
    assert.equal(totalClicks(doc), 1);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
  }

  // Hidden for a long time does not use up the 8 s.
  {
    const banner = h(
      "div",
      { className: "cmplz-cookiebanner", style: { position: "fixed" } },
      h("p", {}, "Usamos cookies")
    );
    const doc = makeDocument({
      bodyChildren: [banner],
      visibilityState: "hidden",
    });
    const ctrl = runContentScript(doc);
    ctrl.advance(20000);
    assert.equal(isDisplayNone(banner), false);
    doc.setVisibility("visible");
    ctrl.advance(7999);
    assert.equal(isDisplayNone(banner), false);
    ctrl.advance(1);
    assert.equal(isDisplayNone(banner), true);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
  }

  // Hidden at 7 s then shown leaves about 1 s.
  {
    const banner = h(
      "div",
      { className: "cmplz-cookiebanner", style: { position: "fixed" } },
      h("p", {}, "Usamos cookies")
    );
    const doc = makeDocument({ bodyChildren: [banner] });
    const ctrl = runContentScript(doc);
    ctrl.advance(7000);
    assert.equal(isDisplayNone(banner), false);
    doc.setVisibility("hidden");
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    ctrl.advance(5000);
    assert.equal(isDisplayNone(banner), false);
    doc.setVisibility("visible");
    ctrl.advance(999);
    assert.equal(isDisplayNone(banner), false);
    ctrl.advance(1);
    assert.equal(isDisplayNone(banner), true);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
  }

  // Several visibility switches do not add extra timers.
  {
    const banner = h(
      "div",
      { className: "cmplz-cookiebanner", style: { position: "fixed" } },
      h("p", {}, "Usamos cookies")
    );
    const doc = makeDocument({ bodyChildren: [banner] });
    const ctrl = runContentScript(doc);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 1,
      intervals: 1,
      total: 2,
    });
    assert.equal(ctrl.observerCount(), 1);
    doc.setVisibility("hidden");
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.observerCount(), 0);
    doc.setVisibility("visible");
    doc.setVisibility("visible");
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 1,
      intervals: 1,
      total: 2,
    });
    assert.equal(ctrl.observerCount(), 1);
    doc.setVisibility("hidden");
    doc.setVisibility("visible");
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 1,
      intervals: 1,
      total: 2,
    });
    assert.equal(ctrl.observerCount(), 1);
  }
});

test("2b clicking: one click only, just before 8 s, role button vendor id", () => {
  // Many page changes give one click.
  {
    const { doc, reject, accept, panel } = strictPanel("Reject all");
    const ctrl = runContentScript(doc);
    assert.equal(reject.clickCount, 1);
    for (let i = 0; i < 20; i++) {
      panel.appendChild(h("p", {}, `change ${i}`));
      ctrl.fireMutation();
      ctrl.advance(400);
      assert.equal(reject.clickCount, 1);
    }
    assert.equal(totalClicks(doc), 1);
    assert.equal(accept.clickCount, 0);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
    assert.equal(isDisplayNone(panel), false);
  }

  // A banner that appears just before 8 s is clicked once and not hidden.
  {
    const accept = h("button", { attrs: { type: "button" } }, "Accept all");
    const panel = h(
      "div",
      { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"),
      accept
    );
    const doc = makeDocument({ bodyChildren: [panel] });
    const ctrl = runContentScript(doc);
    ctrl.advance(7900);
    const reject = h(
      "button",
      { attrs: { type: "button" } },
      "Reject all"
    );
    panel.appendChild(reject);
    ctrl.advance(100);
    assert.equal(reject.clickCount, 1);
    assert.equal(totalClicks(doc), 1);
    assert.equal(isDisplayNone(panel), false);
    assert.equal(isDisplayNone(accept), false);
    assert.equal(ctrl.observerCount(), 0);
    assert.deepEqual(ctrl.activeTimers(), {
      timeouts: 0,
      intervals: 0,
      total: 0,
    });
    assert.equal(ctrl.storageListenerCount(), 0);
    assert.equal(ctrl.visibilityListenerCount(), 0);
  }

  // A div role=button with a vendor id is not clicked.
  {
    const fakeButton = h(
      "div",
      { attrs: { role: "button", id: "onetrust-reject-all-handler" } },
      "Reject all"
    );
    const container = h(
      "div",
      { id: "onetrust-consent-sdk" },
      h("p", {}, "We use cookies"),
      fakeButton
    );
    const doc = makeDocument({ bodyChildren: [container] });
    runContentScript(doc);
    assert.equal(fakeButton.clickCount, 0);
    assert.equal(totalClicks(doc), 0);
  }
});

test("2b hiding: EasyList banner hidden and text-only stays visible", () => {
  const banner = h(
    "div",
    { className: "banner-pt" },
    h("p", {}, "Usamos cookies"),
    h("button", {}, "OK")
  );
  const textOnly = h(
    "div",
    { className: "plain-notice" },
    h("p", {}, "Reject all")
  );
  const doc = makeDocument({ bodyChildren: [banner, textOnly] });
  const ctrl = runContentScript(doc, {
    easylistHide: [".banner-pt"],
  });
  ctrl.advance(8000);
  assert.equal(isDisplayNone(banner), true);
  assert.equal(isDisplayNone(textOnly), false);
  assert.equal(totalClicks(doc), 0);
  assert.equal(ctrl.observerCount(), 0);
  assert.deepEqual(ctrl.activeTimers(), {
    timeouts: 0,
    intervals: 0,
    total: 0,
  });
  assert.equal(ctrl.storageListenerCount(), 0);
  assert.equal(ctrl.visibilityListenerCount(), 0);
});

test("2b protected privacy notices stay visible", () => {
  const bodyChildren = [];
  const protectedEls = [];
  for (const selector of NOTICE_SELECTORS) {
    const wrapper = h("div", { className: "cmplz-cookiebanner" });
    const notice = elementForSelector(selector, "cmplz-cookiebanner");
    const inner = h("div", { className: "cmplz-cookiebanner" });
    notice.appendChild(inner);
    wrapper.appendChild(notice);
    bodyChildren.push(wrapper);
    protectedEls.push(wrapper, notice, inner);
  }

  const host = h("div", { id: "shadow-notice-host" });
  const root = host.attachShadow();
  const shadowWrapper = h("div", { className: "cmplz-cookiebanner" });
  const shadowNotice = elementForSelector(
    "#privacy-policy-updated",
    "cmplz-cookiebanner"
  );
  shadowWrapper.appendChild(shadowNotice);
  root.appendChild(shadowWrapper);
  protectedEls.push(shadowWrapper, shadowNotice);
  bodyChildren.push(host);

  const doc = makeDocument({ bodyChildren });
  const ctrl = runContentScript(doc);
  ctrl.advance(8000);
  const hidden = protectedEls.filter(isDisplayNone);
  assert.equal(hidden.length, 0);
});

test("2b wrappers around main content stay visible", () => {
  const wrappers = [
    h("div", { className: "cmplz-cookiebanner" }, h("main", {})),
    h("div", { className: "cmplz-cookiebanner" }, h("article", {})),
    h(
      "div",
      { className: "cmplz-cookiebanner" },
      h("div", { attrs: { role: "main" } })
    ),
  ];
  const direct = [
    h("main", { className: "cmplz-cookiebanner" }),
    h("article", { className: "cmplz-cookiebanner" }),
    h("div", {
      className: "cmplz-cookiebanner",
      attrs: { role: "main" },
    }),
  ];

  const host = h("div", { id: "shadow-main-host" });
  const root = host.attachShadow();
  const shadowWrapper = h("div", { className: "cmplz-cookiebanner" });
  const shadowMain = h("main", {});
  shadowWrapper.appendChild(shadowMain);
  root.appendChild(shadowWrapper);

  const doc = makeDocument({
    bodyChildren: [...wrappers, ...direct, host],
  });
  const ctrl = runContentScript(doc);
  ctrl.advance(8000);
  const hidden = [...wrappers, ...direct, shadowWrapper, shadowMain].filter(
    isDisplayNone
  );
  assert.equal(hidden.length, 0);
});

test("2b hiding leaves overflow unchanged", () => {
  const banner = h(
    "div",
    { className: "cmplz-cookiebanner", style: { position: "fixed" } },
    h("p", {}, "Usamos cookies")
  );
  const doc = makeDocument({ bodyChildren: [banner] });
  const ctrl = runContentScript(doc);
  ctrl.advance(8000);
  assert.equal(isDisplayNone(banner), true);
  assert.deepEqual(doc.documentElement.removedProperties, []);
  assert.deepEqual(doc.body.removedProperties, []);
});

// ── Step 4b2: page elements without HTML methods ────────────────────────────
// Real SVG elements have no click(), innerText, form, hidden, inert or value.
function svgLink(options, label) {
  const el = h("a", options, label);
  for (const name of ["click", "innerText", "form", "hidden", "inert", "value", "disabled"]) {
    Object.defineProperty(el, name, { value: undefined, configurable: true });
  }
  return el;
}

test("step 4b2 an SVG reject link never throws and its banner is hidden", () => {
  const link = svgLink({ id: "onetrust-reject-all-handler" }, "Reject all");
  const banner = h("div", { id: "onetrust-consent-sdk", style: { position: "fixed" } }, h("p", {}, "We use cookies"), link);
  const doc = makeDocument({ bodyChildren: [banner] });
  const ctrl = runContentScript(doc);
  ctrl.advance(4000);
  assert.equal(isDisplayNone(banner), false);
  ctrl.advance(4000);
  assert.equal(totalClicks(doc), 0);
  assert.equal(isDisplayNone(banner), true);
  assert.deepEqual(ctrl.activeTimers(), { timeouts: 0, intervals: 0, total: 0 });
});

test("step 4b2 a real button that replaces the SVG link is still clicked", () => {
  const link = svgLink({ id: "onetrust-reject-all-handler" }, "Reject all");
  const banner = h("div", { id: "onetrust-consent-sdk" }, h("p", {}, "We use cookies"), link);
  const doc = makeDocument({ bodyChildren: [banner] });
  const ctrl = runContentScript(doc);
  ctrl.advance(1200);
  link.setAttribute("id", "gone");
  const button = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
  banner.appendChild(button);
  ctrl.advance(800);
  assert.equal(button.clickCount, 1);
  assert.equal(totalClicks(doc), 1);
});

test("step 4b2 a known banner without a style object does not stop the others", () => {
  const plain = h("div", { className: "banner-pt" }, h("p", {}, "Usamos cookies"));
  plain.style = undefined;
  const banner = h("div", { className: "banner-pt" }, h("p", {}, "Usamos cookies"), h("button", {}, "OK"));
  const doc = makeDocument({ bodyChildren: [plain, banner] });
  const ctrl = runContentScript(doc, { easylistHide: [".banner-pt"] });
  ctrl.advance(8000);
  assert.equal(isDisplayNone(banner), true);
});

test("step 5b a change to on during the first read wins over a stored off", () => {
  const deferred = deferredStorage();
  const { doc, reject } = strictPanel("Reject all");
  const ctrl = runContentScript(doc, { storageGet: () => deferred.pending });
  ctrl.fireStorageChange({ autoReject: { oldValue: false, newValue: true } });
  assert.equal(reject.clickCount, 0);
  deferred.resolve({ autoReject: false });
  assert.equal(reject.clickCount, 1);
});

test("step 5b a change in another storage area is ignored", () => {
  for (const area of ["sync", "session", "managed"]) {
    const deferred = deferredStorage();
    const { doc, reject } = strictPanel("Reject all");
    const ctrl = runContentScript(doc, { storageGet: () => deferred.pending });
    ctrl.fireStorageChange({ autoReject: { oldValue: true, newValue: false } }, area);
    deferred.resolve({ autoReject: true });
    assert.equal(reject.clickCount, 1, area);
  }
});

test("step 5b a removed setting means on", () => {
  const deferred = deferredStorage();
  const { doc, reject } = strictPanel("Reject all");
  const ctrl = runContentScript(doc, { storageGet: () => deferred.pending });
  ctrl.fireStorageChange({ autoReject: { oldValue: false } });
  deferred.resolve({ autoReject: false });
  assert.equal(reject.clickCount, 1);
});

test("step 5b a wrapper outside a shadow root stays visible when the notice is inside it", () => {
  for (const make of [
    () => elementForSelector("#privacy-policy-updated"),
    () => h("main", {}),
  ]) {
    const host = h("div", {});
    host.attachShadow().appendChild(make());
    const wrapper = h("div", { className: "cmplz-cookiebanner" }, host);
    const plain = h("div", { className: "cmplz-cookiebanner", style: { position: "fixed" } }, h("p", {}, "Usamos cookies"));
    const ctrl = runContentScript(makeDocument({ bodyChildren: [wrapper, plain] }));
    ctrl.advance(8000);
    assert.equal(isDisplayNone(wrapper), false);
    assert.equal(isDisplayNone(plain), true);
  }
});

test("step 5b a click that is not a function never throws and the banner is hidden", () => {
  for (const click of [{}, "text", null]) {
    const button = h("button", { id: "onetrust-reject-all-handler" }, "Reject all");
    Object.defineProperty(button, "click", { value: click, configurable: true });
    const banner = h("div", { id: "onetrust-consent-sdk" }, h("p", {}, "We use cookies"), button);
    const ctrl = runContentScript(makeDocument({ bodyChildren: [banner] }));
    ctrl.advance(8000);
    assert.equal(isDisplayNone(banner), true);
  }
});

test("step 5b a button that stops being eligible before the last check is not clicked", () => {
  const { doc, reject } = strictPanel("Reject all");
  const other = h("button", { attrs: { type: "button" } }, "Reject all");
  let looks = 0;
  Object.defineProperty(other, "disabled", {
    configurable: true,
    get() {
      looks++;
      reject.disabled = true;
      return true;
    },
  });
  reject.parentNode.appendChild(other);
  const ctrl = runContentScript(doc);
  ctrl.advance(8000);
  assert.ok(looks > 0, "the second button was checked");
  assert.equal(totalClicks(doc), 0);
});

test("step 5b five faults hidden reject text and conflicting image labels do not click", () => {
  // The second picture has no label, so only the empty visible text can stop the click.
  for (const [container, picture] of [
    [null, { alt: "Accept all" }],
    ["#onetrust-consent-sdk", { alt: "Accept all" }],
    [null, {}],
    ["#onetrust-consent-sdk", {}],
  ]) {
    const hidden = h("span", { hidden: true }, "Reject all");
    const image = h("img", { attrs: picture });
    const reject = h("button", container ? { id: "onetrust-reject-all-handler" } : {}, hidden, image);
    const accept = h("button", {}, "Accept all");
    const panel = h("div", container ? { id: "onetrust-consent-sdk" } : { attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"), reject, accept);
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc);
    assert.equal(reject.clickCount, 0, container || "strict");
  }

  for (const image of [
    () => h("img", { attrs: { alt: "Accept all" } }),
    () => h("svg", {}, h("title", {}, "Accept all")),
    () => h("span", { attrs: { role: "img", "aria-label": "Accept all" } }),
  ]) {
    const { doc, reject } = strictPanel("Reject all", {
      beforePanel: h("div", {}, image()),
    });
    reject.appendChild(image());
    runContentScript(doc);
    assert.equal(reject.clickCount, 0);
  }
  // A picture without a name can still show "Accept all". A plain drawing is an icon.
  for (const [image, clicks] of [
    [() => h("img", { attrs: { alt: "" } }), 0],
    [() => h("canvas", {}), 0],
    [() => h("svg", {}, h("title", {}, "")), 1],
  ]) {
    const { doc, reject } = strictPanel("Reject all");
    reject.appendChild(image());
    runContentScript(doc);
    assert.equal(reject.clickCount, clicks);
  }
});

test("step 5b five faults non-cookie dialog boilerplate is not enough evidence", () => {
  const note = (tag, attrs = {}) => h(tag, { attrs }, "We use cookies to keep you signed in.");
  // Each case has one reason only, so that each rule is tested by itself.
  const cases = {
    footer: [note("footer")],
    aside: [note("aside")],
    contentinfo: [note("div", { role: "contentinfo" })],
    complementary: [note("div", { role: "complementary" })],
    "heading before": [h("h2", {}, "Invitations"), note("p")],
    "heading after": [note("p"), h("h2", {}, "Invitations")],
    "heading role after": [note("p"), h("div", { attrs: { role: "heading" } }, "Invitations")],
    "plain text before": [h("div", {}, "Pending team invitations"), note("p")],
    "aria-label": [note("p")],
  };
  for (const [label, copy] of Object.entries(cases)) {
    const reject = h("button", {}, "Reject all");
    const attrs = { role: "dialog" };
    if (label === "aria-label") attrs["aria-label"] = "Team invitations";
    const panel = h("div", { attrs }, ...copy, h("button", {}, "Accept all"), reject);
    runContentScript(makeDocument({ bodyChildren: [panel] }));
    assert.equal(reject.clickCount, 0, label);
  }
});

test("step 5b five faults real cookie evidence still permits one strict click", () => {
  const cases = [
    ["copy", h("div", {}, h("p", {}, "We value your privacy"), h("p", {}, "We use cookies to improve this site."))],
    ["heading", h("div", {}, h("h2", {}, "Cookies on this site"), h("p", {}, h("strong", {}, "We use cookies")))],
    ["fixed footer", h("footer", { style: { position: "fixed" }, attrs: { role: "dialog" } },
      h("p", {}, "We use cookies"))],
  ];
  for (const [label, copy] of cases) {
    const reject = h("button", {}, "Reject all");
    const accept = h("button", {}, "Accept all");
    const panel = copy.tagName.toLowerCase() === "footer"
      ? copy
      : h("div", { attrs: { role: "dialog" } }, copy, reject, accept);
    if (copy.tagName.toLowerCase() === "footer") {
      panel.appendChild(reject);
      panel.appendChild(accept);
    }
    runContentScript(makeDocument({ bodyChildren: [panel] }));
    assert.equal(reject.clickCount, 1, label);
  }

  const { doc, reject } = strictPanel("Reject all", {
    panelOptions: {
      attrs: { role: "dialog", "aria-label": "Cookie banner" },
    },
  });
  runContentScript(doc);
  assert.equal(reject.clickCount, 1);
});

test("step 5b five faults ambiguous long-list matches stay visible", () => {
  const cases = [
    "Our privacy policy has changed. Read the new data sharing terms.",
    "We have updated our privacy policy and how we use cookies.",
    "Atualizámos a nossa política de privacidade e cookies.",
    "We value your privacy. Ask us anything.",
    "cookies " + "x".repeat(2001),
  ];
  for (const text of cases) {
    const match = elementForSelector(".privacy-banner");
    match.appendChild(h("p", {}, text));
    match.appendChild(h("button", {}, "OK"));
    const ctrl = runContentScript(
      makeDocument({ bodyChildren: [match] }),
      { easylistHide: [".privacy-banner"] }
    );
    ctrl.advance(8000);
    assert.equal(isDisplayNone(match), false, text.slice(0, 80));
  }

  for (const tag of ["main", "article", "div"]) {
    const match = elementForSelector(".privacy-banner");
    const parent = h(tag, tag === "div" ? { attrs: { role: "main" } } : {}, match);
    const ctrl = runContentScript(
      makeDocument({ bodyChildren: [parent] }),
      { easylistHide: [".privacy-banner"] }
    );
    ctrl.advance(8000);
    assert.equal(isDisplayNone(match), false, tag);
  }
  const host = h("div", {});
  const main = h("main", {});
  const shadowMatch = elementForSelector(".privacy-banner");
  host.attachShadow().appendChild(shadowMatch);
  main.appendChild(host);
  const ctrl = runContentScript(
    makeDocument({ bodyChildren: [main] }),
    { easylistHide: [".privacy-banner"] }
  );
  ctrl.advance(8000);
  assert.equal(isDisplayNone(shadowMatch), false);
});

test("step 5b five faults clear cookie banners still hide", () => {
  const cases = [
    ["You can change your privacy settings at any time. We use cookies.", ".privacy-banner"],
    ["Wir verwenden Cookies.", ".privacy-banner"],
    ["", ".cookie-banner"],
  ];
  for (const [text, selector] of cases) {
    const match = elementForSelector(selector);
    if (text) match.appendChild(h("p", {}, text));
    if (text) match.appendChild(h("button", {}, "OK"));
    const ctrl = runContentScript(
      makeDocument({ bodyChildren: [match] }),
      { easylistHide: [selector] }
    );
    ctrl.advance(8000);
    assert.equal(isDisplayNone(match), true, text || "empty");
  }

  const fixed = elementForSelector(".privacy-banner");
  fixed.computedStyle.position = "fixed";
  fixed.appendChild(h("p", {}, "Usamos cookies."));
  const main = h("main", {}, fixed);
  const floating = runContentScript(
    makeDocument({ bodyChildren: [main] }),
    { easylistHide: [".privacy-banner"] }
  );
  floating.advance(8000);
  assert.equal(isDisplayNone(fixed), true, "floating cookie notice hides in main");

  const inner = elementForSelector(".privacy-banner");
  inner.appendChild(h("p", {}, "Usamos cookies."));
  const layer = h("div", { attrs: { role: "dialog" } }, inner);
  const layered = runContentScript(
    makeDocument({ bodyChildren: [h("main", {}, layer)] }),
    { easylistHide: [".privacy-banner"] }
  );
  layered.advance(8000);
  assert.equal(isDisplayNone(inner), true, "notice in a floating layer hides in main");

  const curated = h("div", { className: "cmplz-cookiebanner", style: { position: "fixed" } }, h("p", {}, "x".repeat(2001)));
  const curatedRun = runContentScript(makeDocument({ bodyChildren: [curated] }));
  curatedRun.advance(8000);
  assert.equal(isDisplayNone(curated), true);
});

test("conflicting icon titles on otherwise unambiguous Reject buttons",()=>{
  for(const image of [h("svg",{},h("title",{},"Accept all")),h("img",{attrs:{title:"Accept all"}}),h("picture",{attrs:{"aria-label":"Accept all"}})]){
    const {doc,reject}=strictPanel("Reject all");
    reject.appendChild(image);
    Object.defineProperty(reject,"innerText",{get:()=>"Reject all"});
    runContentScript(doc);
    assert.equal(reject.clickCount,0,image.localName);
  }
  const b=h("button",{id:"onetrust-reject-all-handler"},"Reject all",h("img",{attrs:{alt:"Accept all"}}));
  b.id=b.getAttribute("id");
  runContentScript(makeDocument({bodyChildren:[h("div",{id:"onetrust-consent-sdk"},b)]}));
  assert.equal(b.clickCount,0,"paired vendor");
});
test("policy change in curated banner, exact length cutoff and name alone",()=>{
  const changes=h("div",{className:"cmplz-cookiebanner"},"Our privacy policy has changed.");
  const named=h("div",{className:"HU-cookie-policy"},"Preferências",h("button",{},"OK"));
  const long=h("div",{className:"privacy-banner"},"Cookies "+"x".repeat(1993-3),h("button",{},"OK"));
  const short=h("div",{className:"privacy-banner"},"Cookies "+"x".repeat(1992-3),h("button",{},"OK"));
  const ctrl=runContentScript(makeDocument({bodyChildren:[changes,named,long,short]}),{easylistHide:[".privacy-banner",".HU-cookie-policy"]});
  ctrl.advance(8000);
  assert.deepEqual([changes,named,long,short].map(x=>isDisplayNone(x)),[false,false,false,true]);
});

test("step 5b round 2 an uncertain picture label inside Reject does not click", () => {
  const cases = {
    "picture named elsewhere": () => h("img", { attrs: { "aria-labelledby": "accept" } }),
    "icon named elsewhere": () => h("span", { attrs: { role: "img", "aria-labelledby": "accept" } }),
    "picture in a shadow root": () => {
      const icon = h("span", {});
      icon.attachShadow().appendChild(h("img", { attrs: { alt: "Accept all" } }));
      return icon;
    },
  };
  for (const [label, icon] of Object.entries(cases)) {
    const { doc, reject } = strictPanel("Reject all");
    reject.appendChild(icon());
    runContentScript(doc);
    assert.equal(reject.clickCount, 0, label);
  }
});

function slotWith(...nodes) {
  const slot = h("slot", {});
  slot.assignedNodes = () => nodes;
  for (const node of nodes) node.assignedSlot = slot;
  return slot;
}

test("step 5b round 2 a dialog about something else is not rejected", () => {
  const use = "We use cookies to keep you signed in.";
  const slotted = h("h1", {}, "Pending invitations");
  const cases = {
    "same paragraph": { copy: [h("p", {}, "Pending invitations. Reject all team invites or accept them. " + use)] },
    "same block after a line break": { copy: [h("strong", {}, "Pending invitations"), h("br", {}), use] },
    "named by another element": { copy: [h("p", {}, use)], attrs: { "aria-labelledby": "ttl" }, title: "Pending invitations" },
    "name is missing": { copy: [h("p", {}, use)], attrs: { "aria-labelledby": "nowhere" } },
    "slotted heading": { copy: [slotWith(slotted), h("p", {}, use)] },
  };
  for (const [label, { copy, attrs = {}, title }] of Object.entries(cases)) {
    const reject = h("button", {}, "Reject all");
    const panel = h("div", { attrs: { role: "dialog", ...attrs } }, ...copy, h("button", {}, "Accept all"), reject);
    const outside = title ? [h("h2", { id: "ttl" }, title)] : [];
    runContentScript(makeDocument({ bodyChildren: [...outside, panel] }));
    assert.equal(reject.clickCount, 0, label);
  }
});

test("step 5b round 2 cookie dialogs are still rejected once", () => {
  const cases = {
    "two cookie sentences": { copy: [h("p", {}, "We value your\n   privacy. We use cookies.")] },
    "words before the phrase": { copy: [h("p", {}, "To improve this site, we use cookies.")] },
    "line break": { copy: [h("strong", {}, "Your privacy"), h("br", {}), "We use cookies."] },
    "named by its title": { copy: [h("h2", { id: "ttl" }, "Cookie settings"), h("p", {}, "We use cookies.")], attrs: { "aria-labelledby": "ttl" } },
    "slotted text": { copy: [slotWith(h("p", {}, "We use cookies."))] },
  };
  for (const [label, { copy, attrs = {} }] of Object.entries(cases)) {
    const reject = h("button", {}, "Reject all");
    const panel = h("div", { attrs: { role: "dialog", ...attrs } }, ...copy, h("button", {}, "Accept all"), reject);
    runContentScript(makeDocument({ bodyChildren: [panel] }));
    assert.equal(reject.clickCount, 1, label);
  }
});

function hiddenAfterWait(bodyChildren, match) {
  const ctrl = runContentScript(makeDocument({ bodyChildren }), { easylistHide: [".privacy-banner"] });
  ctrl.advance(8000);
  return isDisplayNone(match);
}

test("step 5b round 2 policy news and policy text stay visible", () => {
  const ok = () => h("button", {}, "OK");
  const news = [
    "Privacy policy update: we now share cookie data with partners.",
    "Our privacy policy will change on Monday. We use cookies for advertising.",
    "Privacy policy changes. We use cookies.",
  ];
  for (const text of news) {
    for (const className of ["privacy-banner", "cmplz-cookiebanner"]) {
      const match = h("div", { className }, h("p", {}, text), ok());
      assert.equal(hiddenAfterWait([match], match), false, className + ": " + text);
    }
  }
  // Nothing to press and not floating: this is text of the page.
  const policy = h("div", { className: "privacy-banner" }, h("h1", {}, "Cookie Policy"), h("p", {}, "How we store cookies."), h("a", {}, "Read more"));
  assert.equal(hiddenAfterWait([policy], policy), false, "standalone policy");

  const inMain = h("div", { className: "privacy-banner" }, h("p", {}, "Cookies"), ok());
  const host = h("div", {}, inMain);
  host.attachShadow().appendChild(h("main", {}, slotWith(inMain)));
  assert.equal(hiddenAfterWait([host], inMain), false, "slotted into main");

  const lightNews = h("p", {}, "Our privacy policy has changed. See how we use cookies.");
  const lightMain = h("main", {}, "Cookies");
  for (const [label, light] of [["slotted news", lightNews], ["slotted main", lightMain]]) {
    const outer = h("div", {}, light);
    const match = h("div", { className: "privacy-banner" }, slotWith(light), ok());
    outer.attachShadow().appendChild(match);
    assert.equal(hiddenAfterWait([outer], match), false, label);
  }
});

test("step 5b round 2 banners that float or can be pressed still hide", () => {
  const banner = (options, ...children) => h("div", { className: "privacy-banner", ...options }, h("p", {}, "Usamos cookies."), ...children);
  const cases = {
    button: banner({}, h("button", {}, "OK")),
    "role button": banner({}, h("div", { attrs: { role: "button" } }, "OK")),
    "input button": banner({}, h("input", { attrs: { type: "button", value: "OK" } })),
    fixed: banner({ style: { position: "fixed" } }),
    sticky: banner({ style: { position: "sticky" } }),
    "fixed part": h("div", { className: "privacy-banner" }, h("div", { style: { position: "fixed" } }, "Usamos cookies.")),
  };
  for (const [label, match] of Object.entries(cases)) {
    assert.equal(hiddenAfterWait([match], match), true, label);
  }
  const inner = banner({});
  assert.equal(hiddenAfterWait([h("div", { style: { position: "fixed" } }, inner)], inner), true, "inside a fixed layer");
});

test("step 8a review a Reject button with an unclear label is not clicked", () => {
  const cases = {
    "words from the style sheet": (reject) => { reject.parts = { "::before": { content: '"Accept all"' } }; },
    "transparent label": (reject, span) => { span.computedStyle.opacity = "0"; },
    "label without colour": (reject, span) => { span.computedStyle.color = "rgba(0, 0, 0, 0)"; },
    "label without size": (reject, span) => { span.computedStyle.fontSize = "0px"; },
    "other name inside": (reject, span) => span.setAttribute("aria-label", "Accept all"),
    "slot inside": (reject) => reject.appendChild(h("slot", {})),
    "label cut away": (reject, span) => { span.computedStyle.clipPath = "inset(50%)"; },
    "label cut away the old way": (reject, span) => { span.computedStyle.clip = "rect(0px, 0px, 0px, 0px)"; },
    "label outside the button": (reject, span) => { span.rect = { width: 90, height: 20, top: 10, left: -9999, right: -9909, bottom: 30 }; },
    "background picture": (reject) => { reject.computedStyle.backgroundImage = 'url("data:image/png;base64,AA")'; },
    "background picture inside": (reject, span) => { span.computedStyle.backgroundImage = 'url("a.png")'; },
    "label of one pixel": (reject, span) => { span.rect = { width: 1, height: 1, top: 0, left: 0, right: 1, bottom: 1 }; },
    "label scaled to nothing": (reject, span) => { span.rect = { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }; },
  };
  const build = (change) => {
    const span = h("span", {}, "Reject all");
    const reject = h("button", {}, span);
    change(reject, span);
    const panel = h("div", { attrs: { role: "dialog" } }, h("p", {}, "We use cookies"), h("button", {}, "Accept all"), reject);
    runContentScript(makeDocument({ bodyChildren: [panel] }));
    return reject.clickCount;
  };
  for (const [label, change] of Object.entries(cases)) assert.equal(build(change), 0, label);
  const clear = (reject, span) => {
    reject.computedStyle.content = '"\uf00d"';
    span.computedStyle.color = "rgba(0, 0, 0, 0.8)";
    span.computedStyle.fontSize = "14px";
  };
  assert.equal(build(clear), 1, "an icon sign and a visible label");
});

test("step 8a review a dialog with another question or description is not rejected", () => {
  const use = "We use cookies to keep you signed in.";
  const run = (copy, attrs = {}, outside = []) => {
    const reject = h("button", {}, "Reject all");
    const panel = h("div", { attrs: { role: "dialog", ...attrs } }, ...copy, h("button", {}, "Accept all"), reject);
    runContentScript(makeDocument({ bodyChildren: [...outside, panel] }));
    return reject.clickCount;
  };
  assert.equal(run([h("p", {}, use), h("p", {}, "Three invitations. Accept or reject all invitations?")]), 0, "question after");
  assert.equal(run([h("p", {}, "Team invitations — we use cookies.")]), 0, "other topic before a dash");
  assert.equal(run([h("p", {}, use), h("p", {}, "Three pending invitations. Accept or reject all invitations.")]), 0, "instruction after");
  assert.equal(run([h("p", {}, use), h("p", {}, "Please approve or decline the new members.")]), 0, "other answer");
  assert.equal(run([h("h3", {}, "Cookies"), h("p", {}, use), h("h3", {}, "Pending invoices")]), 0, "second heading");
  assert.equal(run([h("h3", {}, "Cookies"), h("p", {}, use), h("h3", {}, "Cookie choices")]), 1, "two cookie headings");
  assert.equal(run([h("p", {}, "Improve your visit to our site."), h("p", {}, use)]), 0, "another subject first");
  for (const text of [
    "These are your pending friend requests. Accept or reject them all.", "Three pending invitations. Your answer applies to all invitations.",
    "Decide on all 3 bookings now.", "Three things are waiting.", "Your team sent new messages to this website.",
    "Should we send your data to this device?",
  ]) assert.equal(run([h("p", {}, use), h("p", {}, text)]), 0, text);
  for (const text of [
    "We and our partners store and access information on a device.", "You can change your choices at any time.", "Learn more in our policy.",
    "This helps us improve your experience and measure visits.", "Some are necessary for the site to function.",
  ]) assert.equal(run([h("p", {}, use), h("p", {}, text)]), 1, text);
  for (const name of ["Analytics", "Strictly necessary", "Marketing & advertising", "Statistics"]) {
    assert.equal(run([h("h3", {}, "Cookies"), h("p", {}, use), h("h3", {}, name)]), 1, name);
  }
  for (const name of ["Analytics team", "Required payments", "Marketing invitations"]) {
    assert.equal(run([h("h3", {}, "Cookies"), h("p", {}, use), h("h3", {}, name)]), 0, name);
  }
  assert.equal(run([h("p", {}, use + " You can accept all, reject all or manage your choices.")]), 1, "cookie instruction");
  assert.equal(run([h("p", {}, use + " Select which cookies you allow. Accept or reject non-essential cookies.")]), 1, "cookie kinds");
  for (const text of [
    "By clicking accept you agree to our use of cookies.", "Select individual preferences.", "You can reject unnecessary cookies.",
    "Please allow us to use these technologies.", "Accept the use of cookies or reject them.", "Choose your settings below.", "Allow personalised ads and analytical cookies.",
  ]) assert.equal(run([h("p", {}, use), h("p", {}, text)]), 1, text);
  for (const text of ["Accept or decline this meeting request.", "Approve 3 new payments or reject the transfer.", "Reject friend requests."]) {
    assert.equal(run([h("p", {}, use), h("p", {}, text)]), 0, text);
  }
  const about = (text) => h("p", { id: "about" }, text);
  assert.equal(run([h("p", {}, use)], { "aria-describedby": "about" }, [about("Reject all team invitations?")]), 0, "description");
  assert.equal(run([h("p", {}, use)], { "aria-describedby": "about" }, [about("Cookie choices")]), 1, "cookie description");
  assert.equal(run([h("p", {}, use + " You can change this later. Do you allow these cookies?")]), 1, "cookie question");
});

test("step 8a review policy text with a button stays, a banner with an answer hides", () => {
  const policy = (...children) => h("div", { className: "privacy-banner" }, ...children);
  const stay = {
    "policy with a print button": policy(h("h1", {}, "Cookie Policy"), h("p", {}, "Your cookie records."), h("button", {}, "Print this policy")),
    "policy with a settings button": policy(h("h2", {}, "Privacy notice"), h("p", {}, "We keep cookies."), h("button", {}, "Cookie settings")),
    "text with a download button": policy(h("p", {}, "We keep cookies for 30 days."), h("button", {}, "Download PDF")),
    "text with a hidden button": policy(h("p", {}, "We keep cookies for 30 days."), h("button", { hidden: true }, "OK")),
    "floating policy without an answer": h("div", { className: "privacy-banner", style: { position: "fixed" } }, h("h2", {}, "Cookie policy"), "We use cookies."),
    "policy with a close account button": policy(h("h2", {}, "Privacy policy"), h("p", {}, "We keep cookies."), h("button", {}, "Close account")),
    "policy with a manage account button": policy(h("h2", {}, "Privacy policy"), h("p", {}, "We keep cookies."), h("button", {}, "Manage account")),
    "takes effect": h("div", { className: "privacy-banner", style: { position: "sticky" } }, "Our privacy policy takes effect tomorrow. Cookies are shared."),
  };
  for (const [label, match] of Object.entries(stay)) assert.equal(hiddenAfterWait([match], match), false, label);
  const curated = h("div", { className: "cmplz-cookiebanner" }, "We are updating our privacy policy tomorrow.");
  const named = h("div", { className: "cmplz-cookiebanner" }, h("h2", {}, "Privacy policy"), h("p", {}, "From Monday we will share purchase histories with advertisers."));
  assert.equal(hiddenAfterWait([named], named), false, "policy text in a curated container");
  const part = (heading, button, more = {}) =>
    h("div", { className: "cmplz-cookiebanner", ...more }, h("h2", {}, heading), h("p", {}, "We keep cookie and payment records for seven years."), ...(button ? [h("button", {}, button)] : []));
  for (const match of [
    part("Privacy policy", "Continue"), part("How long we keep your data"), part("How long we keep cookies", "Settings"), part("Your rights", "Manage cookies"),
    part("How long we keep your data", "", { style: { position: "fixed" } }), part("Cookies"),
  ]) assert.equal(hiddenAfterWait([match], match), false, match.textContent);
  for (const match of [part("Cookies", "Accept all"), part("Cookies", "OK"), part("Cookies", "", { style: { position: "fixed" } })]) {
    assert.equal(hiddenAfterWait([match], match), true, match.textContent);
  }
  assert.equal(hiddenAfterWait([curated], curated), false, "update in a curated container");
  const hide = {
    close: policy(h("p", {}, "Usamos cookies."), h("button", { attrs: { "aria-label": "Close" } })),
    accept: policy(h("p", {}, "Usamos cookies."), h("button", {}, "Aceitar")),
    "floating policy title": h("div", { className: "privacy-banner", style: { position: "fixed" } }, h("h2", {}, "Cookie policy"), "We use cookies.", h("button", {}, "OK")),
  };
  for (const [label, match] of Object.entries(hide)) assert.equal(hiddenAfterWait([match], match), true, label);
});

test("step 8d review a label that is cut, tiny, colourless or covered by a picture is not clicked", () => {
  const clicksOf = (change, label = "Reject all") => {
    const button = h("button", {}, label);
    change(button);
    const panel = h("section", { attrs: { role: "dialog" } }, h("p", {}, "We use cookies for analytics."), h("button", {}, "Accept all"), button);
    const doc = makeDocument({ bodyChildren: [panel] });
    runContentScript(doc).advance(1000);
    return totalClicks(doc);
  };
  const styled = (style) => (button) => Object.assign(button.computedStyle, style);
  assert.equal(clicksOf(() => {}), 1, "plain");
  assert.equal(clicksOf(styled({ textIndent: "0px", fontSize: "13px", webkitTextFillColor: "rgb(0, 0, 0)" })), 1, "plain style");
  const unclear = {
    "moved out with text-indent": styled({ textIndent: "-9999px" }),
    "no fill": styled({ webkitTextFillColor: "rgba(0, 0, 0, 0)" }),
    "tiny letters": styled({ fontSize: "1px" }),
    "almost clear": styled({ opacity: "0.05" }),
    "picture after it": (button) => { button.parts = { "::after": { content: '""', backgroundImage: 'url("data:,x")' } }; },
    "picture before it": (button) => { button.parts = { "::before": { content: 'url("data:,x")' } }; },
    "text right of the button": (button) => { button.textRect = { left: 70, right: 170 }; },
    "text below the button": (button) => { button.textRect = { top: 50, bottom: 70 }; },
  };
  for (const [label, change] of Object.entries(unclear)) assert.equal(clicksOf(change), 0, label);
  const inside = (style) => h("span", { style, rect: { right: 14, width: 4 } }, "Reject all");
  for (const [overflow, clicks] of [["hidden", 0], ["clip", 0], ["visible", 1]]) {
    const span = inside({ overflow });
    span.textRect = { left: 10, right: 90 };
    assert.equal(clicksOf(() => {}, span), clicks, overflow);
  }
});

test("step 8d review a dialog about friends, devices or edits is not rejected", () => {
  const clicksOf = (attrs, ...inside) => {
    const doc = makeDocument({ bodyChildren: [h("section", { attrs: { role: "dialog", ...attrs } }, ...inside, h("button", {}, "Accept all"), h("button", { id: attrs.button }, "Reject all"))] });
    runContentScript(doc).advance(1000);
    return totalClicks(doc);
  };
  const say = (...texts) => clicksOf({}, ...texts.map((text) => h("p", {}, text)));
  for (const texts of [
    ["We use cookies to show your pending friend requests.", "Accept or reject them all on this site."],
    ["We use cookies.", "Three new devices want access to your data."],
    ["We use cookies.", "Review the proposed edits to your website content."],
    ["We use cookies.", "Choose a new password."],
    ["We use cookies to show your pending friend requests."],
  ]) assert.equal(say(...texts), 0, texts.join(" "));
  for (const texts of [
    ["We use cookies to deliver our services and to keep your account safe."],
    ["We use cookies.", "Our partners use them to measure visits to this site.", "You can change your choices at any time."],
  ]) assert.equal(say(...texts), 1, texts.join(" "));
  const vendor = (heading, attrs = {}) => {
    const box = h("div", { id: "onetrust-consent-sdk", attrs: { role: "dialog", ...attrs } }, h("h2", {}, heading), h("button", { id: "onetrust-reject-all-handler" }, "Reject all"));
    const doc = makeDocument({ bodyChildren: [box] });
    runContentScript(doc).advance(1000);
    return totalClicks(doc);
  };
  assert.equal(vendor("Friend requests"), 0);
  assert.equal(vendor("Hello", { "aria-label": "Team invitations" }), 0);
  for (const heading of ["Your cookie choice", "Ihre Privatsphäre", "We value your privacy"]) assert.equal(vendor(heading), 1, heading);
});

test("step 8d review a policy or an article in a banner's container stays", () => {
  const box = (options, ...inside) => h("div", { className: "cmplz-cookiebanner", ...options }, ...inside);
  const fixed = { style: { position: "fixed" } };
  const stay = [
    box({}, h("h2", {}, "Privacy policy"), h("p", {}, "We sell your purchase history to advertisers."), h("button", {}, "Close")),
    box({}, h("h2", {}, "Privacy notice"), h("p", {}, "We store records for seven years."), h("button", {}, "OK")),
    box({}, h("h2", {}, "Cookie policy"), h("p", {}, "Details of retention."), h("button", {}, "View accepted terms")),
    box({}, h("h2", {}, "Our interview"), h("p", {}, "Read the full text."), h("button", { style: { position: "sticky" } }, "Share")),
    box({}, h("p", {}, "The full text."), h("button", {}, "View accepted terms")),
  ];
  for (const match of stay) assert.equal(hiddenAfterWait([match], match), false, match.textContent);
  const hide = [
    box({}, "We use cookies.", h("button", {}, "Accept all")),
    box(fixed, h("h2", {}, "Cookie policy"), "We use cookies.", h("button", {}, "OK")),
    box({}, h("div", fixed, h("p", {}, "We use cookies."))),
    box({}, h("div", fixed, h("h2", {}, "Cookie policy"), h("button", {}, "OK"))),
  ];
  for (const match of hide) assert.equal(hiddenAfterWait([match], match), true, match.textContent);
});

// ── Review of step 9a ───────────────────────────────────────────────────────
const askedClicks = (copy, { attrs = {}, button = {}, change = () => {}, around = {} } = {}) => {
  const reject = h("button", button, "Reject all");
  const panel = h("section", { attrs: { role: "dialog", ...attrs }, ...around }, ...copy, h("button", {}, "Accept all"), reject);
  change(reject, panel);
  const doc = makeDocument({ bodyChildren: [panel] });
  runContentScript(doc).advance(1000);
  return totalClicks(doc);
};
const sentences = (...texts) => askedClicks(texts.map((text) => h("p", {}, text)));

test("step 9a review every word after we use cookies must be a word of cookie banners", () => {
  for (const text of [
    "Choose which invitees to admit.", "Choose your invitees.", "These invitees want access to your personal data.",
    "Three new devices want access to your personal data.", "Share your personal data with Anna.", "Choose which vendor to hire.",
    "Our partners store your parcels on this device.", "Share your files with these users.",
  ]) assert.equal(sentences("We use cookies.", text), 0, text);
  assert.equal(sentences("We use cookies and these people want access to your data."), 0, "also in the first sentence");
  for (const text of [
    "We store data on your device.", "We and our 842 partners store and/or access information on a device.",
    "You can change your choices at any time in our privacy policy.", "With your agreement, we improve your experience.",
    "Some are essential, others help us to measure visits and personalise ads.", "If you don’t agree, only the necessary ones are used for this site’s functions.",
  ]) assert.equal(sentences("We use cookies.", text), 1, text);
});

test("step 9a review a vendor's container about something else is not rejected", () => {
  const clicksOf = (attrs, ...inside) => {
    const box = h("div", { id: "onetrust-consent-sdk", attrs: { role: "dialog", ...attrs } }, ...inside, h("button", { id: "onetrust-reject-all-handler" }, "Reject all"));
    const doc = makeDocument({ bodyChildren: [box] });
    runContentScript(doc).advance(1000);
    return totalClicks(doc);
  };
  assert.equal(clicksOf({}, h("p", {}, "Friend requests")), 0, "paragraph");
  assert.equal(clicksOf({}, h("h2", {}, "Payment approvals")), 0, "heading");
  assert.equal(clicksOf({}, h("p", {}, "Payments"), h("a", {}, "Privacy")), 0, "a link is no topic");
  assert.equal(clicksOf({ "aria-labelledby": "what" }, h("span", { id: "what" }, "Friend requests"), h("p", {}, "We use cookies.")), 0, "name");
  assert.equal(clicksOf({ "aria-labelledby": "gone" }, h("p", {}, "We use cookies.")), 0, "missing name");
  for (const text of ["We use cookies.", "Nous utilisons des cookies.", "Wir schätzen Ihre Privatsphäre", "クッキーを使用します", "Valoramos su privacidad"]) {
    assert.equal(clicksOf({}, h("p", {}, text)), 1, text);
  }
  assert.equal(clicksOf({}), 1, "no words yet");
});

test("step 9a review a faded, shrunk or same-coloured Reject is not clicked", () => {
  const copy = () => [h("p", {}, "We use cookies for analytics.")];
  const styled = (style) => askedClicks(copy(), { change: (reject) => Object.assign(reject.computedStyle, style) });
  for (const style of [
    { filter: "opacity(0)" }, { color: "color(srgb 0 0 0 / 0)" }, { color: "rgba(0, 0, 0, 0.1)" }, { color: "transparent" },
    { color: "rgb(255, 255, 255)", backgroundColor: "rgb(255, 255, 255)" }, { color: "rgb(250, 250, 250)" },
    { color: "rgb(0, 0, 0)", webkitTextFillColor: "rgb(20, 20, 20)", backgroundColor: "rgb(10, 10, 10)" },
  ]) assert.equal(styled(style), 0, JSON.stringify(style));
  for (const style of [
    { filter: "none", color: "rgb(0, 0, 0)" }, { color: "rgb(255, 255, 255)", backgroundColor: "rgb(0, 100, 0)" },
    { color: "rgb(255, 255, 255)", backgroundImage: "linear-gradient(red, blue)" }, { color: "rgb(255, 255, 255)", colorScheme: "dark" },
    { color: "rgb(255, 255, 255)", backgroundColor: "rgba(0, 0, 0, 0.5)" }, { color: "oklch(0.5 0.1 200)" },
  ]) assert.equal(styled(style), 1, JSON.stringify(style));
  assert.equal(askedClicks(copy(), { change: (reject) => { reject.textRect = { top: 20, bottom: 22 }; } }), 0, "shrunk letters");
  assert.equal(askedClicks(copy(), { change: (reject) => { reject.textRect = { left: 0, right: 90 }; } }), 0, "cut on the left");
  assert.equal(askedClicks(copy(), { around: { style: { opacity: "0.1" } } }), 0, "faded banner");
  assert.equal(askedClicks(copy(), { around: { style: { filter: "opacity(0)" } } }), 0, "filtered banner");
  const described = (attrs) => askedClicks([h("p", { id: "why" }, "We use cookies for analytics."), h("p", { id: "odd" }, "We use cookies if you accept them.")], { button: { attrs } });
  assert.equal(described({ "aria-description": "Accept all cookies" }), 0);
  assert.equal(described({ "aria-describedby": "odd" }), 0);
  assert.equal(described({ "aria-describedby": "gone" }), 0);
  assert.equal(described({ "aria-description": "Only necessary cookies stay", "aria-describedby": "why" }), 1);
});

test("step 9a review page text in a reused banner class stays", () => {
  const box = (...inside) => h("div", { className: "cmplz-cookiebanner" }, ...inside);
  const button = (text) => h("button", {}, text);
  for (const match of [
    box(h("strong", {}, "Privacy policy"), h("p", {}, "We sell your purchase history to advertisers."), button("Close")),
    box(h("h2", {}, "Our interview"), h("p", {}, "Read the full text of the interview."), button("Download accepted manuscript")),
    box(h("p", {}, "The cookie recipe of our readers."), button("Download accepted manuscript")),
    box(h("strong", {}, "Cookie policy"), h("p", {}, "We keep cookies for seven years. ".repeat(20)), button("Close")),
  ]) assert.equal(hiddenAfterWait([match], match), false, match.textContent.slice(0, 60));
  for (const match of [
    box(h("p", {}, "This site uses cookies."), button("Close")),
    box(h("p", {}, "We use cookies for many things. ".repeat(20)), button("Accept all")),
  ]) assert.equal(hiddenAfterWait([match], match), true, match.textContent.slice(0, 60));
});

// ── Step 9c: buttons of real sites ──────────────────────────────────────────
const clicksIn = (attrs, ...inside) => {
  const doc = makeDocument({ bodyChildren: [h("div", attrs, ...inside)] });
  runContentScript(doc).advance(1000);
  return totalClicks(doc);
};
const FIXED = { style: { position: "fixed" } };
const button = (text, options = {}) => h("button", options, text);

test("step 9c a button that refuses cookies by name is clicked, whatever the banner says", () => {
  for (const label of [
    "Reject optional cookies", "Reject all cookies", "Decline cookies", "Refuse non-essential cookies", "ESSENTIAL COOKIES ONLY",
    "Use only strictly necessary cookies", "Rejeitar todos os cookies", "Recusar cookies opcionais", "Apenas cookies necessários",
    "Rechazar todas las cookies", "Solo cookies necesarias", "Refuser les cookies", "Refuser tous les cookies", "Alle Cookies ablehnen",
    "Nur notwendige Cookies", "Rifiuta tutti i cookie", "Solo cookie necessari",
  ]) {
    assert.equal(clicksIn(FIXED, h("h2", {}, "Your privacy, your choice"), h("p", {}, "Some third parties are outside of Europe, with varying standards."), button("Accept"), button(label)), 1, label);
  }
});

test("step 9c a label with other words is not such a button", () => {
  for (const label of [
    "Reject all cookies and subscribe", "Reject all and subscribe", "Accept only essential cookies", "Essential cookies", "Reject cookie recipe",
    "Do not reject cookies", "Reject all cookies?", "Cookies", "Reject cookies and close account", "Manage optional cookies",
  ]) assert.equal(clicksIn(FIXED, h("p", {}, "We use cookies."), button("Accept all"), button(label)), 0, label);
});

test("step 9c a button that refuses cookies stays when refusing costs money", () => {
  for (const text of ["Or subscribe to read without ads.", "Read without ads for €5.", "$3 each week", "Abonnez-vous pour refuser.", "Ad-Lite costs 5 EUR per month.", "Assinar sem anúncios", "Pay to reject"]) {
    assert.equal(clicksIn(FIXED, h("p", {}, "We use cookies."), h("p", {}, text), button("Reject all cookies")), 0, text);
    assert.equal(clicksIn({ id: "onetrust-consent-sdk" }, h("p", {}, "We use cookies."), h("p", {}, text), button("Reject all", { id: "onetrust-reject-all-handler" })), 0, "vendor: " + text);
  }
  assert.equal(clicksIn(FIXED, h("p", {}, "We use cookies."), button("Subscribe instead"), button("Reject all cookies")), 0, "a button names it");
});

test("step 9c a price in words, in six languages, stops every click", () => {
  const texts = [
    "Read without ads for 5 euros.", "Ad-free at a small price.", "Only 3 dollars.", "Go premium to refuse.", "Billed monthly.",
    "Sem anúncios por apenas 5 reais.", "Navegue sem publicidade.", "Suscríbete para leer más.", "Abónate ahora.", "Un precio pequeño.",
    "Naviguez sans publicité.", "Un petit prix.", "Für nur 5 Euro im Monat.", "Jetzt werbefrei lesen.", "Monatlich kündbar.",
    "Solo 5 euro al mese.", "Leggi senza pubblicità.",
    "Assine já para ler sem limites.", "Só para assinantes.", "Acesso completo por 5 dólares.", "Jetzt Abo sichern.", "Weiter mit Pur-Abo.", "Lisez sans pub.",
    "Everything for 15 a year.", "Free trial, then 9.99 each month.", "Annual access: 40.", "Only 1.50 weekly.", "Read it for 50p.", "Just 5 bucks.",
    "Leia tudo por 5 ao mês.", "Planos mensais a partir de 5.", "Cuesta solo 5.", "Plan anual: 30.", "Lisez tout pour 5 par mois.", "Formule annuelle à 30.",
    "Alles lesen für 5 im Monat.", "Kostet nur 5.", "Schnupperabo für 5.", "Costa solo 5.", "Leggi tutto per 5 ogni mese.", "Solo 1,50 a settimana.",
  ];
  for (const text of texts) {
    const copy = [h("p", {}, "We use cookies."), h("p", {}, text), button("Accept all")];
    assert.equal(clicksIn(FIXED, ...copy, button("Reject all cookies")), 0, "cookie label: " + text);
    assert.equal(clicksIn({ id: "onetrust-consent-sdk" }, ...copy, button("Reject all", { id: "onetrust-reject-all-handler" })), 0, "vendor: " + text);
  }
  assert.equal(clicksIn({ className: "cky-consent-container" }, h("p", {}, "We use cookies. Read without ads for 5 euros."), button("Accept all"), button("Reject all")), 0, "ordinary label");
  assert.equal(clicksIn({ className: "cky-consent-container" }, h("p", {}, "We use cookies."), button("Accept all"), button("Reject all")), 1, "ordinary label, no price");
  for (const text of ["We use cookies to measure European traffic.", "We use cookies to show ads and to keep our services free.", "We use cookies. Pode assinalar as opções ou levar a escolha a cabo.",
    "We use cookies. We and our 842 partners keep your choice for 12 months.", "We use cookies. We ask you again after a year.", "We use cookies. Nuestros 120 socios guardan datos 13 meses.",
    "We use cookies. Our site works 24 hours a day.", "We use cookies. Read our annual report 2025.", "We use cookies. We update this 3 times weekly.",
    "We use cookies. Publicamos 5 noticias al día.", "We use cookies. Nous publions 5 articles par jour.", "We use cookies. Visit Costa Rica 5 times."]) {
    assert.equal(clicksIn(FIXED, h("p", {}, text), button("Accept all"), button("Reject all cookies")), 1, text);
  }
});

test("step 9c a price in a window around the banner stops the click", () => {
  const offer = h("p", {}, "Read without ads for 5 euros.");
  const plain = h("p", {}, "Welcome back.");
  const own = () => h("div", FIXED, h("p", {}, "We use cookies."), button("Accept all"), button("Reject all cookies"));
  const vendor = () => h("div", { id: "onetrust-consent-sdk" }, h("p", {}, "We use cookies."), button("Reject all", { id: "onetrust-reject-all-handler" }));
  for (const [name, banner] of [["own", own], ["vendor", vendor]]) {
    assert.equal(clicksIn({ attrs: { role: "dialog" } }, offer, banner()), 0, name);
    assert.equal(clicksIn(FIXED, offer, banner()), 0, name);
    assert.equal(clicksIn({}, offer, banner()), 1, name + ": a price in the page itself");
  }
  assert.equal(clicksIn(FIXED, plain, own()), 1, "no price");
  for (const banner of [own, vendor]) {
    const doc = makeDocument({ bodyChildren: [h("p", {}, "TV for 5 euros a month"), banner()] });
    doc.body.computedStyle = { ...doc.body.computedStyle, position: "fixed" };
    runContentScript(doc).advance(1000);
    assert.equal(totalClicks(doc), 1, "the whole page is fixed");
  }
});

test("step 9c a button that refuses cookies must be in a banner, seen and no link", () => {
  const copy = h("p", {}, "We use cookies.");
  assert.equal(clicksIn({}, copy, button("Reject all cookies")), 0, "in the page");
  assert.equal(clicksIn(FIXED, copy, h("a", { attrs: { href: "#" } }, "Reject all cookies")), 0, "link");
  assert.equal(clicksIn(FIXED, copy, button("Reject all cookies", { attrs: { "aria-label": "Accept all cookies" } })), 0, "other label");
  assert.equal(clicksIn(FIXED, copy, button("Reject all cookies", { style: { opacity: "0.1" } })), 0, "faded");
  assert.equal(clicksIn(FIXED, copy, button("Reject all cookies"), button("Reject optional cookies")), 0, "two choices");
});

test("step 9c the banner of a Sourcepoint frame is rejected", () => {
  const frame = (label, type, text = "We and our 62 partners use cookies and similar technologies.") =>
    clicksIn({ className: "message-container" }, h("div", { id: "notice" }, h("p", {}, text), button("I agree", { className: "sp_choice_type_11" }), button(label, { className: type, attrs: { title: label, "aria-label": label } })));
  assert.equal(frame("I do not agree", "sp_choice_type_13"), 1);
  assert.equal(frame("Reject all", "sp_choice_type_REJECT_ALL"), 1);
  assert.equal(frame("Essential cookies only", "sp_choice_type_SE"), 1);
  assert.equal(frame("Reject all and subscribe", "sp_choice_type_13"), 0);
  assert.equal(frame("More options", "sp_choice_type_12"), 0);
  assert.equal(frame("Save and exit", "sp_choice_type_SE"), 0);
  assert.equal(frame("I do not agree", "sp_choice_type_13", "Do you agree to meet Anna?"), 0, "no cookies");
  assert.equal(frame("I do not agree", "sp_choice_type_13", "We use cookies. Read without ads for 5 euros."), 0, "a price");
  assert.equal(clicksIn(FIXED, h("p", {}, "We use cookies."), button("Accept all"), button("I do not agree")), 0, "no Sourcepoint");
});

test("step 9c this website uses cookies counts like we use cookies", () => {
  const ask = (text) => clicksIn(FIXED, h("h3", {}, "We care about your privacy"), h("p", {}, text), button("Accept all"), button("Reject all"));
  for (const text of ["This website uses cookies that are needed for the site to work properly.", "Our site uses cookies."]) assert.equal(ask(text), 1, text);
  for (const text of ["Anna uses cookies.", "This website needs your answer.", "This website uses cookies. Do you want to cancel the order?"]) assert.equal(ask(text), 0, text);
});

test("step 11a the banners of DW and Ryanair are rejected, and nothing like them", () => {
  const ask = (container, text, reject, heading = "Your privacy") =>
    clicksIn(container, h("h2", {}, heading), h("p", {}, text), button("Accept all"), reject);
  const dw = { id: "cmpbox" };
  const ryanair = { id: "cookie-popup-with-overlay" };
  const no = (label) => button(label, { className: "cmpboxbtnno" });
  const thanks = (label) => button(label, { attrs: { "data-ref": "cookie.no-thanks" } });
  const text = "We and our partners use cookies.";
  assert.equal(ask(dw, text, no("Reject all")), 1);
  assert.equal(ask(ryanair, text, thanks("No, thanks")), 1);
  assert.equal(ask(dw, text, no("No, thanks")), 0, "words of another vendor");
  assert.equal(ask(dw, text, no("Settings")), 0, "settings");
  assert.equal(ask(dw, text, no("Accept")), 0, "accept");
  assert.equal(ask(dw, `${text} Read without ads for 5 euros a month.`, no("Reject all")), 0, "a price");
  assert.equal(ask(ryanair, "Add a bag to your trip?", thanks("No, thanks"), "Your trip"), 0, "an offer");
  assert.equal(ask(ryanair, text, button("No, thanks")), 0, "another button");
  assert.equal(ask(FIXED, text, thanks("No, thanks")), 0, "outside the banner");
});

test("step 11c the page reports only the banner outcome in memory", () => {
  {
    const { doc, reject } = strictPanel("Reject all");
    const ctrl = runContentScript(doc);
    assert.equal(reject.clickCount, 1);
    const asked = ctrl.askBannerResult();
    assert.equal(asked.reply().banner, "rejected");
    assert.deepEqual(Object.keys(asked.reply()), ["banner"]);
    assert.equal(asked.keptOpen(), false);
  }
  {
    const banner = h(
      "div",
      { id: "onetrust-consent-sdk", style: { position: "fixed" } },
      h("p", {}, "We use cookies."),
      button("Accept all")
    );
    const ctrl = runContentScript(makeDocument({ bodyChildren: [banner] }));
    ctrl.advance(8000);
    assert.equal(isDisplayNone(banner), true);
    const asked = ctrl.askBannerResult();
    assert.equal(asked.keptOpen(), true);
    assert.equal(asked.reply(), undefined);
    ctrl.advance(149);
    assert.equal(asked.reply(), undefined);
    ctrl.advance(1);
    assert.equal(asked.reply().banner, "hidden");
  }
  for (const options of [{ autoReject: false }, {}]) {
    const ctrl = runContentScript(makeDocument(), options);
    if (options.autoReject === undefined) ctrl.advance(8000);
    const asked = ctrl.askBannerResult();
    assert.equal(asked.reply(), undefined);
    assert.equal(asked.keptOpen(), false);
  }
  const { doc } = strictPanel("Reject all");
  const wrong = [
    [{ id: "other", url: "chrome-extension://the-platter-test/src/popup.html" }],
    [{ id: "the-platter-test", url: "https://example.com/popup.html" }],
  ];
  for (const [sender] of wrong) {
    const asked = runContentScript(doc).askBannerResult(undefined, sender);
    assert.equal(asked.reply(), undefined, JSON.stringify(sender));
  }
  const other = runContentScript(strictPanel("Reject all").doc).askBannerResult({ type: "unblock" });
  assert.equal(other.reply(), undefined);
  const privatePage = runContentScript(strictPanel("Reject all").doc, { incognito: true });
  assert.equal(privatePage.askBannerResult().reply(), undefined);
});

test("step 12a a label under something else is not clicked until it can be seen", () => {
  const { doc, reject } = strictPanel("Reject all");
  doc.cover = h("div", {}, "Something else");
  const run = runContentScript(doc);
  run.advance(3_000);
  assert.equal(totalClicks(doc), 0);
  doc.cover = null;
  run.advance(500);
  assert.equal(reject.clickCount, 1);
  const never = strictPanel("Reject all").doc;
  never.cover = h("div", {}, "Something else");
  runContentScript(never).advance(20_000);
  assert.equal(totalClicks(never), 0);
});

test("step 12a in a frame the browser must say that the button is on screen", () => {
  const { doc, reject } = strictPanel("Reject all");
  const run = runContentScript(doc, { inFrame: true });
  run.advance(1_000);
  run.showInFrame(0.5);
  run.advance(1_000);
  assert.equal(totalClicks(doc), 0);
  run.showInFrame(1);
  assert.equal(reject.clickCount, 1);
  assert.equal(run.watcherCount(), 0);
  const never = strictPanel("Reject all").doc;
  const late = runContentScript(never, { inFrame: true });
  late.advance(20_000);
  assert.equal(totalClicks(never), 0);
  assert.equal(late.watcherCount(), 0);
});
