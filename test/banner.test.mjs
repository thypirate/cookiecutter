// Runs the REAL src/content.js (a plain IIFE, not a module) inside a tiny DOM
// shim to prove the auto-reject behaviour:
//   • it clicks a known CMP "Reject all" button, and
//   • when falling back to text, it clicks "Reject all" but NEVER "Accept all".
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const SRC = readFileSync(
  fileURLToPath(new URL("../src/content.js", import.meta.url)),
  "utf8"
);

// A fake clickable element.
function el(text, { id = "", disabled = false, visible = true } = {}) {
  return {
    id,
    disabled,
    innerText: text,
    textContent: text,
    value: "",
    clicked: false,
    _visible: visible,
    getClientRects: () => (visible ? [{ width: 10, height: 10 }] : []),
    click() {
      this.clicked = true;
    },
    style: { setProperty() {}, removeProperty() {} },
    shadowRoot: null,
  };
}

// Build a document whose querySelector resolves the given id→element map, and
// whose querySelectorAll returns the button list for the content script's
// button selector (and [] for the shadow-DOM "*" walk).
function makeDocument({ byId = {}, buttons = [] }) {
  const doc = {
    documentElement: { style: { removeProperty() {} } },
    body: { style: { removeProperty() {} } },
    querySelector(sel) {
      if (sel.startsWith("#")) return byId[sel.slice(1)] ?? null;
      return null; // no class/attr CMP button present in these fixtures
    },
    querySelectorAll(sel) {
      if (sel === "*") return []; // no shadow hosts
      if (sel.includes("button")) return buttons;
      return [];
    },
  };
  return doc;
}

// Execute content.js against a fixture; returns when its synchronous initial
// attempt() has run.
function runContentScript(doc) {
  const context = {
    document: doc,
    getComputedStyle: () => ({ visibility: "visible", display: "block" }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    chrome: {
      storage: {
        local: { get: (_k, cb) => cb({ autoReject: true }) },
      },
    },
  };
  context.globalThis = context;
  context.__CG_EASYLIST_HIDE = [];
  vm.createContext(context);
  vm.runInContext(SRC, context);
}

test("clicks a known CMP 'Reject all' button (OneTrust)", () => {
  const reject = el("Reject All", { id: "onetrust-reject-all-handler" });
  const accept = el("Accept All", { id: "onetrust-accept-btn-handler" });
  const doc = makeDocument({
    byId: {
      "onetrust-reject-all-handler": reject,
      "onetrust-accept-btn-handler": accept,
    },
    buttons: [accept, reject],
  });

  runContentScript(doc);

  assert.equal(reject.clicked, true, "reject button was clicked");
  assert.equal(accept.clicked, false, "accept button was NOT clicked");
});

test("text fallback clicks 'Reject all' and never 'Accept all'", () => {
  const accept = el("Accept all"); // no known id/class
  const reject = el("Reject all");
  const doc = makeDocument({ byId: {}, buttons: [accept, reject] });

  runContentScript(doc);

  assert.equal(reject.clicked, true, "rejected via text heuristic");
  assert.equal(accept.clicked, false, "never clicks accept");
});

test("text fallback also honours 'Only necessary' style buttons", () => {
  const accept = el("Accept all cookies");
  const necessaryOnly = el("Only necessary");
  const doc = makeDocument({ byId: {}, buttons: [accept, necessaryOnly] });

  runContentScript(doc);

  assert.equal(necessaryOnly.clicked, true, "chose necessary-only");
  assert.equal(accept.clicked, false);
});

test("does not click an 'Accept all' when no reject option exists", () => {
  const accept = el("Accept all");
  const doc = makeDocument({ byId: {}, buttons: [accept] });

  runContentScript(doc);

  assert.equal(accept.clicked, false, "never auto-accepts");
});
