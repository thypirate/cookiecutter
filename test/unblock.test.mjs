// "Unblock this page": what it hides, what it leaves alone, and who may ask.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SRC = readFileSync(new URL("../dist/src/unblock.js", import.meta.url), "utf8");
const URL_ = "https://www.example.com/news";
const POPUP = "chrome-extension://abc/src/popup.html";
const ARTICLE = "This sentence is the text of the page behind the popup. ".repeat(30);
const FULL = [0, 0, 1000, 800];
const BOX = [300, 200, 700, 600];
const TALL = [0, 0, 1000, 4000];

class El {}
class DialogEl extends El {}

// h("div", { box: [left, top, right, bottom], style, role, modal }, ...children)
function h(tag, { box = [0, 0, 0, 0], style = {}, role = null, modal = false, shadow = null, closed = false, height } = {}, ...children) {
  const el = Object.assign(new (tag === "dialog" ? DialogEl : El)(), {
    localName: tag,
    computed: { position: "static", zIndex: "auto", overflowY: "visible", display: "block", ...style },
    box,
    modal,
    clicks: 0,
    closes: 0,
    parentElement: null,
    assignedSlot: null,
    scrollHeight: height ?? box[3] - box[1],
    texts: children.filter((child) => typeof child === "string"),
    children: children.filter((child) => typeof child !== "string"),
    shadowRoot: null,
    hiddenRoot: null,
    getAttribute: (name) => (name === "role" ? role : null),
    matches: (selector) => selector === ":modal" && el.modal,
    getBoundingClientRect: () => ({ left: box[0], top: box[1], right: box[2], bottom: box[3], width: box[2] - box[0], height: box[3] - box[1] }),
    getRootNode: () => (el.root ? el.root : el.parentElement ? el.parentElement.getRootNode() : {}),
    click: () => el.clicks++,
    close: () => { el.closes++; el.modal = false; },
  });
  Object.defineProperty(el, "innerText", {
    get: () => (el.computed.display === "none" ? "" : el.texts.join("") + el.children.map((child) => child.innerText).join("")),
  });
  el.style = { setProperty: (name, value, priority) => {
    assert.equal(priority, "important");
    assert.ok(["display", "overflow-y", "position"].includes(name), name);
    el.computed[name === "overflow-y" ? "overflowY" : name] = value;
  } };
  for (const child of el.children) child.parentElement = el;
  if (shadow) {
    const root = { host: el, children: shadow, elementFromPoint: (x, y) => topmost(shadow, x, y, true) };
    for (const child of shadow) child.root = root;
    if (closed) el.hiddenRoot = root;
    else el.shadowRoot = root;
  }
  return el;
}

// The last element that holds the point is on top. A shadow root answers as its host.
function topmost(list, x, y) {
  for (const el of [...list].reverse()) {
    if (el.computed.display === "none") continue;
    const root = el.shadowRoot ?? el.hiddenRoot;
    if (root && topmost(root.children, x, y)) return el;
    const inner = topmost(el.children, x, y);
    if (inner) return inner;
    const [left, top, right, bottom] = el.box;
    if (x >= left && x <= right && y >= top && y <= bottom && right > left) return el;
  }
  return null;
}

const every = (el) => [el, ...el.children.flatMap(every), ...((el.shadowRoot ?? el.hiddenRoot)?.children ?? []).flatMap(every)];

function load(children, { bodyStyle = {}, htmlStyle = {}, url = URL_, top = true, incognito = false, height = 4000 } = {}) {
  let listener;
  const body = h("body", { box: [0, 0, 1000, height], style: bodyStyle }, ...children);
  const html = h("html", { box: [0, 0, 1000, height], style: htmlStyle }, body);
  const window = {};
  window.top = top ? window : {};
  const document = { URL: url, body, documentElement: html, elementFromPoint: (x, y) => topmost([html], x, y) };
  vm.runInNewContext(SRC, {
    window,
    document,
    innerWidth: 1000,
    innerHeight: 800,
    HTMLElement: El,
    HTMLDialogElement: DialogEl,
    getComputedStyle: (el) => el.computed,
    chrome: {
      runtime: {
        id: "abc",
        getURL: (path) => `chrome-extension://abc/${path}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
      },
      extension: { inIncognitoContext: incognito },
    },
  });
  const ask = (message = { type: "unblock", url }, sender = { id: "abc", url: POPUP }) => {
    let reply;
    const kept = listener(message, sender, (value) => { reply = value; });
    assert.equal(kept, undefined, "answers at once");
    assert.equal(every(html).reduce((sum, el) => sum + el.clicks, 0), 0, "never clicks");
    return reply && { ...reply };
  };
  return { ask, body, html };
}

const main = (tag = "main") => h(tag, { box: TALL }, ARTICLE);
const fixed = (box = FULL, options = {}, ...children) => h("div", { box, style: { position: "fixed" }, ...options }, ...children);
const shown = (el) => el.computed.display !== "none";

test("step 6c a popup that covers the page is hidden, the page stays", () => {
  const cases = {
    "backdrop and box": () => [[fixed(), fixed(BOX, {}, "Accept our cookies")], 2],
    "a box in a backdrop": () => [[fixed(FULL, {}, fixed(BOX, {}, "Accept our cookies"))], 1],
    "a frame": () => [[h("iframe", { box: FULL, style: { position: "fixed" } })], 1],
    "a sheet at the bottom": () => [[fixed([0, 480, 1000, 800], {}, "Sign up")], 1],
    "a high absolute layer": () => [[h("div", { box: TALL, style: { position: "absolute", zIndex: "50" } }, "Sign up")], 1],
    "an open shadow root": () => [[h("div", { shadow: [fixed(FULL, {}, "Sign up")] })], 1],
    "a closed shadow root": () => [[h("div", { shadow: [fixed(FULL)], closed: true })], 1],
    "a custom element": () => [[h("consent-box", { box: [0, 3900, 1000, 4000], shadow: [fixed(FULL)], closed: true })], 1],
  };
  for (const [name, make] of Object.entries(cases)) {
    for (const tag of ["main", "div"]) {
      const page = main(tag);
      const [layers, count] = make();
      const { ask } = load([page, ...layers]);
      assert.deepEqual(ask(), { url: URL_, hidden: count, scroll: false }, `${name}, ${tag}`);
      assert.ok(shown(page), name);
      for (const layer of layers) assert.ok(every(layer).some((el) => !shown(el)), name);
    }
  }
});

test("step 6c an open modal dialog is closed too, also inside a layer", () => {
  for (const wrap of [(dialog) => dialog, (dialog) => fixed(FULL, {}, dialog), (dialog) => fixed(FULL, { shadow: [dialog] })]) {
    const dialog = h("dialog", { box: BOX, modal: true }, "Accept our cookies");
    const { ask } = load([main(), wrap(dialog)]);
    assert.equal(ask().hidden, 1);
    assert.equal(dialog.closes, 1);
  }
});

test("step 6c parts of the page are never hidden", () => {
  const cases = {
    "header": [main(), fixed([0, 0, 1000, 80], {}, "Menu")],
    "chat button": [main(), fixed([920, 720, 980, 780])],
    "app page with main": [fixed(FULL, {}, main())],
    "app page without main": [fixed(FULL, {}, main("div"))],
    "app page with role main": [fixed(FULL, {}, h("div", { box: FULL, role: " Main " }, "Short")), h("div", {}, ARTICLE)],
    "main inside an open shadow root": [fixed(FULL, { shadow: [main()] }), h("div", {}, ARTICLE)],
    "video player": [fixed(FULL, {}, h("video", { box: FULL }))],
    "layer that holds an article": [main(), fixed(FULL, {}, h("article", { box: BOX }, "Accept our cookies"))],
    "layer around a small article": [main("div"), fixed(FULL, {}, h("article", { box: [400, 350, 600, 450] }, "Accept our cookies"))],
    "longer text in the layer": [h("div", { box: TALL }, ARTICLE), fixed(FULL, {}, ARTICLE + ARTICLE)],
    "slideshow": [h("div", { box: TALL }, ARTICLE), h("div", { box: BOX, style: { position: "absolute", zIndex: "49" } }, "Slide 1")],
    "popup over an almost empty page": [fixed(), fixed([300, 300, 700, 500], {}, ARTICLE)],
    "clean page": [main()],
  };
  for (const [name, children] of Object.entries(cases)) {
    const { ask, html } = load(children);
    assert.deepEqual(ask(), { url: URL_, hidden: 0, scroll: false }, name);
    assert.ok(every(html).every(shown), name);
  }
});

test("step 6c 200 letters of text must be left outside the layer", () => {
  for (const [length, hidden] of [[199, 0], [200, 1]]) {
    const { ask } = load([h("div", { box: TALL }, "a".repeat(length)), fixed(FULL, {}, "Accept")]);
    assert.equal(ask().hidden, hidden, String(length));
  }
});

test("step 6c it stops after eight layers", () => {
  const { ask } = load([main(), ...Array.from({ length: 10 }, () => fixed())]);
  assert.equal(ask().hidden, 8);
});

test("step 6c the page can scroll again", () => {
  for (const [name, options] of Object.entries({
    "body hidden": { bodyStyle: { overflowY: "hidden" } },
    "html clip": { htmlStyle: { overflowY: "clip" } },
    "both": { bodyStyle: { overflowY: "hidden" }, htmlStyle: { overflowY: "hidden" } },
    "body fixed": { bodyStyle: { position: "fixed" } },
  })) {
    const { ask, body, html } = load([main()], options);
    assert.deepEqual(ask(), { url: URL_, hidden: 0, scroll: true }, name);
    for (const root of [body, html]) {
      assert.match(root.computed.overflowY, /visible|auto/, name);
      assert.equal(root.computed.position, "static", name);
    }
    assert.equal(ask().scroll, false, "nothing left to do");
  }
});

test("step 6c a dialog that is not modal is hidden with its layer, not closed", () => {
  const dialog = h("dialog", { box: BOX }, "Sign up");
  const layer = fixed(FULL, {}, dialog);
  assert.equal(load([main(), layer]).ask().hidden, 1);
  assert.equal(dialog.closes, 0);
  assert.ok(!shown(layer));
});

test("step 6c a popup in a slot: the layer around the slot is hidden", () => {
  const box = h("div", { box: BOX }, "Sign up");
  const host = h("div", {}, box);
  const layer = fixed([0, 0, 0, 0]);
  box.assignedSlot = layer;
  // A browser does not draw slotted content of a hidden layer.
  Object.defineProperty(box.computed, "display", { get: () => layer.computed.display });
  assert.equal(load([main(), host, layer]).ask().hidden, 1);
  assert.ok(!shown(layer));
});

test("step 6c a page that fits in the window stays as it is", () => {
  const { ask, body } = load([h("main", { box: FULL }, ARTICLE)], { height: 800, bodyStyle: { overflowY: "hidden" } });
  assert.deepEqual(ask(), { url: URL_, hidden: 0, scroll: false });
  assert.equal(body.computed.overflowY, "hidden");
});

test("step 6c only our popup may ask, for this page, in the top frame", () => {
  const layer = fixed(FULL, {}, "Accept");
  const { ask } = load([main(), layer], { bodyStyle: { overflowY: "hidden" } });
  for (const sender of [{}, { id: "other", url: POPUP }, { id: "abc" }, { id: "abc", url: URL_ }, { id: "abc", url: POPUP + "x" }]) {
    assert.equal(ask(undefined, sender), undefined, JSON.stringify(sender));
  }
  for (const message of [null, "unblock", {}, { type: "unblock" }, { type: "unblock", url: URL_ + "#a" }, { type: "read-page", url: URL_ }]) {
    assert.equal(ask(message), undefined, JSON.stringify(message));
  }
  assert.ok(shown(layer));
  for (const options of [{ top: false }, { incognito: true }, { incognito: null }, { url: "file:///a.html" }]) {
    const other = fixed(FULL, {}, "Accept");

    assert.equal(load([main(), other], options).ask(), undefined, JSON.stringify(options));
    assert.ok(shown(other));
  }
  assert.equal(ask(undefined, { id: "abc", url: POPUP + "?a#b" }).hidden, 1);
});
