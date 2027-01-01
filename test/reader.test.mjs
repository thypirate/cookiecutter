// The page reader: what it reads, what it leaves out, and who may ask.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SRC = readFileSync(new URL("../dist/src/reader.js", import.meta.url), "utf8");
const URL_ = "https://www.example.com/privacy";
const POPUP = "chrome-extension://abc/src/popup.html";
const INLINE = new Set(["a", "b", "strong", "em", "span", "br", "button", "slot"]);
const FILL = "This sentence is long enough to count as the text of a page. ".repeat(20);

// h("p", { style, hidden attributes… }, ...children)
function h(tag, options = {}, ...children) {
  const { style = {}, ...attrs } = options;
  const el = {
    nodeType: 1,
    localName: tag,
    childNodes: [],
    shadowRoot: null,
    computed: {
      display: INLINE.has(tag) ? "inline" : "block",
      visibility: "visible",
      opacity: "1",
      position: "static",
      ...style,
    },
    before: {},
    after: {},
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    querySelector(name) {
      for (const child of this.childNodes) {
        if (child.nodeType !== 1) continue;
        const found = child.localName === name ? child : child.querySelector(name);
        if (found) return found;
      }
      return null;
    },
    assignedNodes: () => [],
    contains(other) {
      return other === this || this.childNodes.some((child) => child.nodeType === 1 && child.contains(other));
    },
    get textContent() {
      return this.childNodes.map((child) => child.textContent).join("");
    },
  };
  for (const child of children) {
    el.childNodes.push(typeof child === "string" ? { nodeType: 3, textContent: child } : child);
  }
  return el;
}

function load(body, { url = URL_, incognito = false, top = true, title = " Privacy ", lang = "en" } = {}) {
  let listener;
  const document = {
    body,
    title,
    URL: url,
    documentElement: { lang },
  };
  const context = {
    document,
    getComputedStyle: (el, part) => (part ? { content: "none", display: "inline", ...el[part.slice(2)] } : el.computed),
    chrome: {
      runtime: {
        id: "abc",
        getURL: (path) => "chrome-extension://abc/" + path,
        onMessage: { addListener: (fn) => { listener = fn; } },
      },
      extension: { inIncognitoContext: incognito },
    },
  };
  context.window = context;
  context.top = top ? context : {};
  vm.createContext(context);
  vm.runInContext(SRC, context);
  return (message = { type: "read-page", url }, sender = { id: "abc", url: POPUP }) => {
    let reply;
    const kept = listener(message, sender, (value) => { reply = value; });
    assert.equal(kept, undefined, "answers at once");
    return reply === undefined ? undefined : JSON.parse(JSON.stringify(reply));
  };
}
const texts = (...children) => load(h("body", {}, ...children, h("p", {}, FILL)))().blocks.slice(0, -1);

test("step 8a blocks keep their kind and order, and no text appears twice", () => {
  assert.deepEqual(
    texts(
      h("h1", {}, "Privacy"),
      h("div", {}, "Loose text ", h("b", {}, "in bold"), h("p", {}, "A paragraph,\n   one line."), "after it"),
      h("ul", {}, h("li", {}, "First ", h("a", {}, "link"), h("ul", {}, h("li", {}, "Nested"))), h("li", {}, h("p", {}, "Second"))),
      h("table", {}, h("tr", {}, h("th", {}, "Name"), h("td", {}, "_ga"))),
      h("div", { role: "heading" }, "Contact"),
      h("p", {}, "One", h("br"), "two")
    ),
    [
      { kind: "heading", text: "Privacy" },
      { kind: "paragraph", text: "Loose text in bold" },
      { kind: "paragraph", text: "A paragraph, one line." },
      { kind: "paragraph", text: "after it" },
      { kind: "item", text: "First link" },
      { kind: "item", text: "Nested", level: 2 },
      { kind: "item", text: "Second" },
      { kind: "cell", text: "Name" },
      { kind: "cell", text: "_ga" },
      { kind: "heading", text: "Contact" },
      { kind: "paragraph", text: "One two" },
    ]
  );
});

test("step 8a scripts, frames, menus, dialogs and hidden text are left out", () => {
  const bait = (tag, options) => h(tag, options, "BAIT");
  const out = [
    ...["script", "style", "noscript", "template", "nav", "iframe", "dialog"].map((tag) => bait(tag)),
    ...["navigation", "search", "dialog", "alertdialog", "menu"].map((role) => bait("div", { role })),
    bait("div", { "aria-modal": "true" }),
    bait("div", { style: { position: "fixed" } }),
    bait("div", { style: { display: "none" } }),
    bait("div", { style: { visibility: "hidden" } }),
    bait("div", { style: { opacity: "0" } }),
    bait("div", { style: { contentVisibility: "hidden" } }),
  ];
  for (const el of out) assert.deepEqual(texts(el), [], el.localName + " " + el.getAttribute("role"));
});

test("step 8b words in a picture or from the style sheet leave a visible gap", () => {
  const styled = (part, more) => {
    const el = h("b", {}, "x");
    el[part] = { content: '"do not"', ...more };
    return el;
  };
  const read = (...inside) => {
    const { blocks, gaps } = load(h("body", {}, h("p", {}, "We ", ...inside, " sell data"), h("p", {}, FILL)))();
    return [blocks[0].text, gaps];
  };
  assert.deepEqual(read(styled("before")), ["We […] x sell data", true]);
  assert.deepEqual(read(styled("after")), ["We x […] sell data", true]);
  assert.deepEqual(read(h("svg", {}, h("g", {}, h("text", {}, "do not")))), ["We […] sell data", true]);
  assert.deepEqual(read(h("img", { alt: "do not" })), ["We […] sell data", true]);
  const plain = ["We sell data", false];
  assert.deepEqual(read(h("svg", {}, h("title", {}, "Logo"))), plain, "a drawing without words");
  assert.deepEqual(read(h("img", { alt: "" })), plain, "a picture without words");
  assert.deepEqual(read(h("img", { alt: "do not", style: { display: "none" } })), plain, "a hidden picture");
  assert.deepEqual(read(styled("before", { content: '"• "' })), ["We x sell data", false], "only a sign");
  assert.deepEqual(read(styled("before", { display: "none" })), ["We x sell data", false], "words not shown");
  const list = (...children) => h("ul", {}, ...children);
  const item = (...children) => h("li", {}, ...children);
  assert.deepEqual(
    texts(list(item("One", list(item("Two", h("ol", {}, item("Three"))), item("Two again"))), item("One again"))).map(({ text, level }) => [text, level]),
    [["One", undefined], ["Two", 2], ["Three", 3], ["Two again", 2], ["One again", undefined]]
  );
});

test("step 8a a field inside a sentence leaves a visible gap", () => {
  const fields = [
    ...["input", "select", "textarea"].map((tag) => h(tag, {}, "do not")),
    ...["switch", "checkbox", "combobox", "textbox"].map((role) => h("span", { role }, "do not")),
    h("span", { contenteditable: "" }, "do not"),
  ];
  for (const field of fields) {
    const reading = load(h("body", {}, h("p", {}, "We ", field, " sell data"), h("p", {}, FILL)))();
    assert.equal(reading.blocks[0].text, "We […] sell data");
    assert.equal(reading.gaps, true);
  }
  const hidden = h("input", { style: { display: "none" } });
  const reading = load(h("body", {}, h("p", {}, "We ", hidden, "sell data"), h("p", {}, FILL)))();
  assert.deepEqual([reading.blocks[0].text, reading.gaps], ["We sell data", false]);
  assert.deepEqual(texts(h("div", {}, h("input"))), [], "a field alone is no text");
});

test("step 8a text that looks left out but belongs to the page is read", () => {
  const one = (el, kind, text) => assert.deepEqual(texts(el), [{ kind, text }]);
  one(h("h2", {}, h("button", {}, "What we collect")), "heading", "What we collect");
  one(h("p", {}, "We ", h("button", {}, "do not"), " sell data"), "paragraph", "We do not sell data");
  one(h("h2", {}, "We ", h("div", {}, "do not"), " sell data"), "heading", "We do not sell data");
  one(h("div", { "aria-hidden": "true" }, "Behind a banner"), "paragraph", "Behind a banner");
  one(h("div", { contenteditable: "false" }, "Fixed text"), "paragraph", "Fixed text");
  one(h("div", { style: { visibility: "hidden" } }, "no", h("p", {}, "yes")), "paragraph", "yes");
  for (const tag of ["header", "footer", "aside"]) one(h(tag, {}, "How to opt out"), "paragraph", "How to opt out");
});

test("step 8a text beside a long main part is read too", () => {
  for (const tag of ["main", "article"]) {
    assert.deepEqual(
      texts(h("h1", {}, "Title"), h(tag, {}, h("p", {}, FILL)), h("p", {}, "How to opt out")).map((block) => block.text.slice(0, 14)),
      ["Title", "This sentence ", "How to opt out"]
    );
  }
});

test("step 8a open shadow roots and slots are read where they are shown", () => {
  const light = h("p", {}, "Slotted");
  const slot = h("slot");
  slot.assignedNodes = () => [light];
  const host = h("div", {}, light, h("p", {}, "Not shown"));
  host.shadowRoot = { childNodes: [h("p", {}, "Before"), slot, h("p", {}, "After")] };
  assert.deepEqual(texts(host).map((block) => block.text), ["Before", "Slotted", "After"]);
});

test("step 8a empty, hidden and too long pages are named, never cut", () => {
  const long = "x".repeat(600);
  assert.deepEqual(load(null)(), { ok: false, reason: "empty" });
  assert.deepEqual(load(h("body", {}, "Short"))(), { ok: false, reason: "empty" });
  assert.deepEqual(load(h("body", {}, h("p", { style: { display: "none" } }, long)))(), { ok: false, reason: "hidden" });
  assert.deepEqual(load(h("body", {}, h("p", {}, "x".repeat(500_001))))(), { ok: false, reason: "too-long" });
  assert.equal(load(h("body", {}, h("p", {}, "x".repeat(500_000))))().ok, true);
  let deep = h("p", {}, FILL);
  for (let i = 0; i < 500; i++) deep = h("div", {}, deep);
  assert.deepEqual(load(h("body", {}, deep))(), { ok: false, reason: "too-long" });
  const partly = load(h("body", {}, h("p", {}, FILL), h("p", { style: { display: "none" } }, long)))();
  assert.equal(partly.hiddenText, true);
  const withScript = load(h("body", {}, h("p", {}, FILL), h("div", { style: { display: "none" } }, h("script", {}, long))))();
  assert.equal(withScript.hiddenText, false, "a script is not hidden text");
  const host = h("div", { style: { display: "none" } });
  host.shadowRoot = { childNodes: [h("p", {}, long)] };
  assert.equal(load(h("body", {}, h("p", {}, FILL), host))().hiddenText, true, "hidden shadow text counts");
  const { blocks, ...rest } = load(h("body", {}, h("p", {}, FILL)))();
  assert.deepEqual(rest, { ok: true, url: URL_, title: "Privacy", lang: "en", hiddenText: false, gaps: false });
  assert.equal(load(h("body", {}, h("p", {}, FILL)), { title: "A".repeat(300) + " NOT" })().title, "A".repeat(300) + "…");
});

test("step 8a only our popup gets an answer, for this page, in the top frame", () => {
  const body = () => h("body", {}, h("p", {}, FILL));
  const ask = load(body());
  assert.equal(ask().ok, true);
  assert.equal(ask(undefined, { id: "abc", url: POPUP + "?x#y" }).ok, true);
  for (const sender of [{}, { id: "other", url: POPUP }, { id: "abc" }, { id: "abc", url: "https://www.example.com/" }, { id: "abc", url: POPUP + "x" }]) {
    assert.equal(ask(undefined, sender), undefined, JSON.stringify(sender));
  }
  for (const message of [null, "read-page", {}, { type: "read-page" }, { type: "other", url: URL_ }, { type: "read-page", url: URL_ + "2" }]) {
    assert.equal(ask(message), undefined, JSON.stringify(message));
  }
  assert.equal(load(body(), { top: false })(), undefined, "frame");
  assert.equal(load(body(), { incognito: true })(), undefined, "private window");
  assert.equal(load(body(), { incognito: null })(), undefined, "unknown window");
  assert.equal(load(body(), { url: "file:///tmp/a.html" })(), undefined, "local file");
});
