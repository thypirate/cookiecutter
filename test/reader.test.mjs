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
      clipPath: "none",
      clip: "auto",
      color: "rgb(0, 0, 0)",
      fontSize: "16px",
      webkitTextFillColor: "rgb(0, 0, 0)",
      overflowX: "visible",
      overflowY: "visible",
      ...style,
    },
    before: {},
    after: {},
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    querySelectorAll(names) {
      const inside = this.childNodes.filter((child) => child.nodeType === 1);
      return inside.flatMap((child) => [...(names.split(", ").includes(child.localName) ? [child] : []), ...child.querySelectorAll(names)]);
    },
    seen: true,
    checkVisibility() {
      return this.seen && this.computed.display !== "none" && this.computed.visibility === "visible" && parseFloat(this.computed.opacity) > 0;
    },
    rect: tag === "img" || tag === "svg" ? { width: 16, height: 16 } : { width: 80, height: 20 },
    getBoundingClientRect() {
      const { left = 0, top = 0, width, height } = this.rect;
      return { left, top, width, height, right: left + width, bottom: top + height };
    },
    assignedNodes: () => [],
    contains(other) {
      return other === this || this.childNodes.some((child) => child.nodeType === 1 && child.contains(other));
    },
    get textContent() {
      return this.childNodes.map((child) => child.textContent).join("");
    },
  };
  if (tag === "a") {
    // As in a browser: the full address, or the raw text when it is no address.
    const url = "href" in attrs ? URL.parse(attrs.href, URL_) : null;
    const { href = attrs.href ?? "", protocol = ":", username = "", password = "" } = url ?? {};
    Object.assign(el, { href, protocol, username, password });
  }
  for (const child of children) {
    const node = typeof child === "string" ? { nodeType: 3, textContent: child } : child;
    node.parentElement = el;
    el.childNodes.push(node);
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
    createRange() {
      let node;
      return {
        selectNodeContents: (next) => { node = next; },
        getClientRects: () => [{ left: 5, right: 60, top: 2, bottom: 18, ...node.parentElement.textRect }],
      };
    },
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
  context.scrollX = 0;
  context.scrollY = 0;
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
      { kind: "cell", text: "Name", row: 1, first: true },
      { kind: "cell", text: "_ga", row: 1 },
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
  const two = h("svg", {}, h("text", {}, "1"), h("text", {}, "do not"));
  assert.deepEqual(read(two), ["We […] sell data", true], "the second text of a drawing");
  for (const [tag, options] of [
    ["span", { role: "navigation" }], ["span", { role: "menu" }], ["span", { "aria-modal": "true" }], ["span", { style: { position: "fixed" } }], ["iframe", {}], ["canvas", {}],
  ]) {
    assert.deepEqual(read(h(tag, options, "do not")), ["We […] sell data", true], tag + JSON.stringify(options));
  }
  assert.deepEqual(read(h("span", { role: "menu", style: { display: "none" } }, "do not"))[1], false, "a hidden menu");
  for (const tag of ["script", "style", "template", "noscript"]) {
    assert.deepEqual(read(h(tag, {}, "do not")), ["We sell data", false], tag);
  }
  const beside = load(h("body", {}, h("nav", {}, "Menu"), h("p", {}, FILL), h("nav", {}, "Menu")))();
  assert.deepEqual([beside.blocks.length, beside.gaps], [1, false], "a menu between paragraphs is no gap");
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

// ── Step 8c: find the privacy pages ──────────────────────────────
const A = (label, href = "/p", options = {}) => h("a", { href, ...options }, label);
const find = (body, options) => {
  const ask = load(body, options);
  return ask({ type: "find-privacy-pages", url: options?.url ?? URL_ });
};
const change = (el, edit) => { edit(el); return el; };
const links = (...children) => find(h("body", {}, ...children)).links;

test("step 8c the visible name of a link decides", () => {
  const yes = [
    "Privacy", "Cookies", "PRIVACY POLICY", "Privacy Policy ›", "Our privacy policy", "Cookie settings", "Privacy & Cookies", "Privacy and cookie policy",
    "Data protection", "Your Privacy Choices", "Do Not Sell or Share My Personal Information", "Do not sell my info", "Privacy Center", "Privacy Centre",
    "Privacy & Terms", "Terms and Privacy", "Acme Shop Privacy Policy", "How Acme uses cookies", "How we use cookies", "Read our privacy notice.", "Cookies Policy",
  ];
  const no = [
    "Chocolate cookies", "Legal thrillers", "Terms", "Contact", "Privacy fences for your garden", "Ten cookie recipes", "How to write a good privacy policy",
    "Why privacy matters", "Not a privacy policy", "No privacy policy", "Cookie tins", "Sell your car", "We do not sell your data", "", "Datenschutz", "x".repeat(70) + " privacy policy",
  ];
  for (const label of yes) assert.deepEqual(links(A(label)), [{ label, address: "https://www.example.com/p" }], label);
  for (const label of no) assert.deepEqual(links(A(label, "/privacy-policy")), [], label);
});

test("step 8c links are found in menus, banners and shadow roots, but hidden ones are not", () => {
  const host = h("div");
  host.shadowRoot = { childNodes: [A("Cookie policy", "/c")] };
  const found = links(
    h("nav", {}, A("Privacy", "/a")),
    h("div", { role: "dialog", style: { position: "fixed" } }, A("Privacy policy", "/b")),
    host,
    A(h("span", {}, "Privacy ", h("b", {}, "notice")), "/d"),
    A(h("svg", {}, h("text", {}, "Look")), "/e"),
    A("Privacy center", "/fixed", { style: { position: "fixed" } }),
    A(h("span", {}, h("img", { alt: "Delete account" }), "Privacy"), "/k"),
    change(A("Privacy", "/l"), (link) => { link.before = { content: '"Delete account "' }; }),
    change(A("Privacy", "/m"), (link) => { link.seen = false; }),
    change(A("Privacy", "/n"), (link) => { link.rect = { width: 1, height: 1 }; }),
    A("Privacy", "/o", { style: { clipPath: "inset(100%)" } }),
    A("Privacy", "/q", { style: { clip: "rect(0px, 0px, 0px, 0px)" } }),
    A("Privacy", "/r", { style: { color: "rgba(0, 0, 0, 0)" } }),
    A("Privacy", "/s", { style: { fontSize: "0px" } }),
    h("div", { style: { display: "none" } }, A("Privacy", "/f")),
    h("div", { style: { opacity: "0" } }, A("Privacy", "/g")),
    h("div", { style: { contentVisibility: "hidden" } }, A("Privacy", "/h")),
    A("Privacy", "/i", { style: { visibility: "hidden" } }),
    A(h("span", { style: { display: "none" } }, "Privacy"), "/j")
  );
  assert.deepEqual(found.map(({ label, address }) => [label, new URL(address).pathname]), [
    ["Privacy", "/a"], ["Privacy policy", "/b"], ["Cookie policy", "/c"], ["Privacy notice", "/d"], ["Privacy center", "/fixed"],
  ]);
});

test("step 8c only normal addresses of another page are returned, each once", () => {
  for (const href of [
    "javascript:alert(1)", "data:text/html,hi", "mailto:a@b.example", "file:///etc/hosts", "blob:https://a.example/1", "https://me:pw@a.example/", "https://me@a.example/", "https://:pw@a.example/",
    "http://", "#privacy", "", URL_ + "#top", "/" + "x".repeat(2000),
  ]) {
    assert.deepEqual(links(A("Privacy", href)), [], href.slice(0, 40));
  }
  assert.deepEqual(links(h("a", {}, "Privacy")), [], "no address");
  const drawn = A("Privacy");
  drawn.href = { baseVal: "/p" };
  assert.deepEqual(links(drawn), [], "a link inside a drawing");
  assert.deepEqual(
    links(A("Privacy", "/a?x=1#part"), A("Privacy policy", "/a?x=1#part"), A("Cookies", "http://other.example/c")),
    [{ label: "Privacy", address: "https://www.example.com/a?x=1#part" }, { label: "Cookies", address: "http://other.example/c" }]
  );
});

test("step 8c at most ten links, and more is said", () => {
  const many = (count) => find(h("body", {}, ...Array.from({ length: count }, (_, index) => A("Privacy", "/" + index))));
  assert.deepEqual([many(10).links.length, many(10).more], [10, false]);
  assert.deepEqual([many(11).links.length, many(11).more], [10, true]);
  const again = find(h("body", {}, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((index) => A("Privacy", "/" + index))));
  assert.deepEqual([again.links.length, again.more], [10, false], "a repeat is not one more");
  let deep = A("Privacy", "/deep");
  for (let i = 0; i < 500; i++) deep = h("div", {}, deep);
  const result = find(h("body", {}, A("Privacy", "/first"), deep));
  assert.deepEqual([result.links.length, result.more], [1, true]);
  assert.deepEqual(find(null), { url: URL_, links: [], more: false });
});

test("step 8c only our popup gets the links, for this page, in the top frame", () => {
  const body = h("body", {}, A("Privacy"));
  const message = { type: "find-privacy-pages", url: URL_ };
  assert.equal(load(body)(message).links.length, 1);
  assert.equal(load(body)({ ...message, url: URL_ + "2" }), undefined);
  assert.equal(load(body)(message, { id: "abc", url: "chrome-extension://abc/other.html" }), undefined);
  assert.equal(load(body)(message, { id: "other", url: POPUP }), undefined);
  assert.equal(load(body, { top: false })(message), undefined);
  assert.equal(load(body, { incognito: true })(message), undefined);
});

test("step 8d the texts of a table row have the same number", () => {
  const cell = (...children) => h("td", {}, ...children);
  const rows = (...children) => texts(...children).map(({ text, row }) => [text, row]);
  assert.deepEqual(
    rows(
      h("table", {}, h("tr", {}, cell("A"), cell(h("p", {}, "B"), h("ul", {}, h("li", {}, "C")))), h("tr", {}, cell("D"))),
      h("p", {}, "Between"),
      h("table", {}, h("tr", {}, cell("E")))
    ),
    [["A", 1], ["B", 1], ["C", 1], ["D", 2], ["Between", undefined], ["E", 3]]
  );
  const inner = h("table", {}, h("tr", {}, cell("Inner")));
  assert.deepEqual(rows(h("table", {}, h("tr", {}, cell("A"), cell(inner), cell("B")))), [["A", 1], ["Inner", 2], ["B", 1]]);
});

test("step 8d review only the whole text of a row's first cell is marked", () => {
  const td = (options, ...children) => h("td", options, ...children);
  const firsts = (...rows) => texts(h("table", {}, ...rows.map((cells) => h("tr", {}, ...cells)))).filter((block) => block.first).map(({ text }) => text);
  assert.deepEqual(firsts([td({}, "a"), td({}, "b")], [h("th", {}, h("h3", {}, "c")), td({}, "d")]), ["a", "c"]);
  assert.deepEqual(firsts([td({}), td({}, "session")]), [], "an empty first cell");
  assert.deepEqual(firsts([td({ style: { display: "none" } }, "x"), td({}, "session")]), [], "a hidden first cell");
  assert.deepEqual(firsts([td({}, h("ul", {}, h("li", {}, "theme"), h("li", {}, "settings")))]), [], "a list");
  assert.deepEqual(firsts([td({}, h("input"), "login")]), [], "a field beside it");
  assert.deepEqual(firsts([td({ colspan: "3" }, "Session")]), [], "a title over the table");
  assert.deepEqual(firsts([td({}, "a")], [td({ rowspan: "2" }, "b"), td({}, "x")], [td({}, "login")], [td({}, "c")]), ["a"], "a cell that reaches down");
  const inner = h("table", {}, h("tr", {}, td({}, "in")));
  assert.deepEqual(firsts([td({}, "_alpha"), td({}, inner, "cart"), td({}, "x")], [td({}, "z")]), ["_alpha", "in", "z"]);
  assert.deepEqual(firsts([td({}, "a"), td({}, h("table"), "x"), td({}, "cart")]), ["a"], "an empty table in a cell");
});

test("step 8d review a wide picture in a sentence leaves a gap, an icon does not", () => {
  const read = (tag, rect) => {
    const picture = h(tag, { alt: "" });
    if (rect) picture.rect = rect;
    return texts(h("p", {}, "We ", picture, " sell your data."))[0].text;
  };
  for (const tag of ["img", "svg"]) {
    assert.equal(read(tag), "We sell your data.");
    assert.equal(read(tag, { width: 70, height: 22 }), "We […] sell your data.");
    assert.equal(read(tag, { width: 40, height: 20 }), "We […] sell your data.");
  }
});

test("step 8d review a link is listed only when its whole name can be read", () => {
  const listed = (link, wrap = (one) => one) => load(h("body", {}, wrap(link)))({ type: "find-privacy-pages", url: URL_ }).links.length;
  const link = (...children) => h("a", { href: "/p" }, ...(children.length ? children : ["Privacy"]));
  const added = h("span", { style: { display: "block" } });
  added.before = { content: '"Delete account "' };
  assert.equal(listed(link()), 1);
  assert.equal(listed(link(added, "Privacy")), 0, "words of the style sheet in their own block");
  assert.equal(listed(link(h("p", {}, h("img", { alt: "Delete account" })), "Privacy")), 0, "a picture in its own block");
  assert.equal(listed(link(h("span", { style: { color: "rgba(0, 0, 0, 0)" } }, "Privacy"))), 0, "a clear part");
  assert.equal(listed(link(h("span", { style: { webkitTextFillColor: "transparent" } }, "Privacy"))), 0, "no fill");
  assert.equal(listed(link(h("span", { style: { fontSize: "2px" } }, "Privacy"))), 0, "tiny letters");
  const at = (rect, link_ = link()) => Object.assign(link_, { textRect: rect });
  assert.equal(listed(at({ left: -5000, right: -4900 })), 0, "left of the page");
  const box = (style, rect) => (one) => Object.assign(h("div", { style }, one), { rect });
  const wide = { width: 500, height: 100 };
  const cuts = { overflowX: "hidden", overflowY: "hidden" };
  assert.equal(listed(link(), box({ clipPath: "inset(100%)" }, wide)), 0, "a cut shape around it");
  assert.equal(listed(link(), box(cuts, wide)), 1);
  assert.equal(listed(link(), box(cuts, { width: 4, height: 20 })), 0, "a narrow box");
  assert.equal(listed(link(), box(cuts, { width: 500, height: 0 })), 0, "a closed menu");
  const scrolls = box({ overflowX: "hidden", overflowY: "auto" }, wide);
  assert.equal(listed(at({ top: 900, bottom: 920 }), scrolls), 1, "further down in a part that scrolls");
  assert.equal(listed(at({ top: 900, bottom: 920 }), (one) => box(cuts, wide)(scrolls(one))), 1, "a page inside a fixed frame");
});
