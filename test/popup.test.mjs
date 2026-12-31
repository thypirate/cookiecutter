// Popup behaviour tests for the decisions that guard cookie deletion.
// Uses a small DOM double and the real popup.js against test/helpers.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mock,
  reset,
  cookie as baseCookie,
  sendMessage as sendToWorker,
} from "./helpers.mjs";

const storage = await import("../dist/src/storage.js");
await import("../dist/src/background.js");
const POPUP_URL = new URL("../dist/src/popup.js", import.meta.url).href;

let loadCount = 0;
let htmlAssignments = [];

function makeNode(tagName) {
  const node = {
    tagName: String(tagName).toUpperCase(),
    className: "",
    textContent: "",
    children: [],
    parentNode: null,
    attributes: new Map(),
    listeners: {},
    _innerHTML: "",
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(value) {
      this._innerHTML = String(value);
      htmlAssignments.push(this._innerHTML);
      this.children = [];
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const index = ref ? this.children.indexOf(ref) : -1;
      if (index === -1) this.children.push(child);
      else this.children.splice(index, 0, child);
      return child;
    },
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    },
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    },
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    remove() {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      if (index !== -1) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const out = [];
      const matches = (el) => {
        if (selector.startsWith(".")) {
          return el.className.split(/\s+/).includes(selector.slice(1));
        }
        return el.tagName.toLowerCase() === selector.toLowerCase();
      };
      const visit = (el) => {
        for (const child of el.children) {
          if (matches(child)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    },
  };
  return node;
}

function walk(root) {
  const out = [];
  const visit = (node) => {
    for (const child of node.children) {
      out.push(child);
      visit(child);
    }
  };
  visit(root);
  return out;
}

function byClass(root, className) {
  return walk(root).filter((node) =>
    node.className.split(/\s+/).includes(className)
  );
}

function byTag(root, tagName) {
  return walk(root).filter(
    (node) => node.tagName === tagName.toUpperCase()
  );
}

function sectionFor(elements, label) {
  return byClass(elements.content, "category").find(
    (section) =>
      byClass(section, "category-title")[0]?.textContent === label
  );
}

function buttonIn(root, text) {
  return byTag(root, "button").find((node) => node.textContent === text);
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

async function click(node) {
  assert.ok(node, "button exists");
  const listener = node.listeners.click;
  assert.equal(typeof listener, "function", `has click listener: ${node.textContent}`);
  const result = listener({ preventDefault() {}, stopPropagation() {} });
  await Promise.resolve(result);
  await settle();
}

async function loadPopup({
  cookies = [],
  tab = "https://www.example.com/page",
  setup,
  incognito = false,
  omitIncognito = false,
  stores,
  tabId = 1,
} = {}) {
  reset();
  htmlAssignments = [];
  mock.cookies = cookies;
  const active = { id: tabId, url: tab };
  if (!omitIncognito) active.incognito = incognito;
  mock.tabsQuery = async () => [active];
  mock.tabsGet = (id) =>
    id === tabId ? { ...active, active: true } : undefined;
  if (stores !== undefined) {
    mock.getAllCookieStoresImpl = async () => stores;
  }
  mock.sendMessageImpl = (msg) => {
    if (msg.type === "choose") return sendToWorker(msg);
    return { removed: 0, kept: 0, failed: 0 };
  };
  if (setup) await setup();
  const header = makeNode("header");
  const siteLabel = makeNode("p");
  header.appendChild(siteLabel);
  const elements = {
    header,
    content: makeNode("main"),
    "site-label": siteLabel,
    status: makeNode("span"),
    "auto-reject": Object.assign(makeNode("input"), {
      checked: false,
      disabled: true,
    }),
  };
  globalThis.document = {
    getElementById: (id) => elements[id] ?? null,
    createElement: (tag) => makeNode(tag),
  };
  await import(`${POPUP_URL}?case=${++loadCount}`);
  await settle();
  return elements;
}

function routeMessages(sweepReply) {
  mock.sendMessageImpl = (msg) => {
    if (msg.type === "choose") return sendToWorker(msg);
    return sweepReply(msg);
  };
}

function siteChoiceStore(host, value, storeId = "0") {
  const perKey = {};
  for (const key of storage.siteKeys(host)) perKey[key] = value;
  return { [storeId]: perKey };
}

function countedCookie(name, domain, counter) {
  const value = baseCookie(name, domain);
  Object.defineProperty(value, "value", {
    enumerable: true,
    get() {
      counter.reads++;
      return "invented-value";
    },
  });
  return value;
}

test("Refuse without an acknowledgement shows the right warning and writes and sends nothing", async () => {
  for (const [cookieName, sectionLabel, warning] of [
    [
      "madeUpName",
      "Unidentified",
      "We don’t know what these cookies do. Deleting them could log you out of this site.",
    ],
    [
      "guest_id",
      "Social",
      "Some of these are only a guess from the cookie’s name. Deleting a wrong guess could break part of this site.",
    ],
  ]) {
    const elements = await loadPopup({
      cookies: [baseCookie(cookieName, ".example.com")],
    });
    const section = sectionFor(elements, sectionLabel);
    assert.ok(section, sectionLabel);
    const beforeSets = mock.setCalls.length;

    await click(buttonIn(section, "Refuse"));

    const warningEl = section.querySelector(".warning");
    assert.ok(warningEl, `${sectionLabel}: warning shown`);
    assert.equal(
      byClass(warningEl, "warning-text")[0].textContent,
      warning,
      sectionLabel
    );
    assert.equal(mock.setCalls.length, beforeSets, `${sectionLabel}: no write`);
    assert.equal(mock.sentMessages.length, 1, `${sectionLabel}: one choose sent`);
    assert.equal(mock.sentMessages[0].type, "choose", `${sectionLabel}: choose`);
    assert.equal(
      mock.sentMessages.filter((m) => m.type === "sweep").length,
      0,
      `${sectionLabel}: no sweep`
    );
    assert.deepEqual(mock.store, {}, `${sectionLabel}: storage untouched`);
    assert.equal(mock.cookies.length, 1, `${sectionLabel}: cookie untouched`);
  }
});

test("Cancel writes and sends nothing", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  const beforeSets = mock.setCalls.length;
  const beforeSent = mock.sentMessages.length;

  await click(buttonIn(warningEl, "Cancel"));

  assert.equal(section.querySelector(".warning"), null);
  assert.equal(mock.setCalls.length, beforeSets);
  assert.equal(mock.sentMessages.length, beforeSent);
  assert.deepEqual(mock.store, {});
  assert.equal(mock.cookies.length, 1);
});

test("Refuse anyway saves with the acknowledgement and sweeps only that category", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("madeUpName", ".example.com"),
      baseCookie("_ga", ".example.com"),
    ],
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);

  await click(buttonIn(warningEl, "Refuse anyway"));

  assert.equal(mock.store.siteChoices["0"][".example.com"].unknown, "refuse");
  assert.equal(mock.store.siteChoiceAcks["0"][".example.com"].unknown, true);
  const lastSet = mock.setCalls[mock.setCalls.length - 1];
  assert.deepEqual(Object.keys(lastSet).sort(), ["siteChoiceAcks", "siteChoices"]);
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
      decision: "refuse",
      acknowledge: false,
    },
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
      decision: "refuse",
      acknowledge: true,
    },
    {
      type: "sweep",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
    },
  ]);
  assert.equal(elements.status.textContent, "Nothing to remove now.");
});

test("Allow sends no sweep", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  const section = sectionFor(elements, "Analytics");
  await click(buttonIn(section, "Allow"));

  assert.equal(mock.store.siteChoices["0"][".example.com"].analytics, "allow");
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "allow",
      acknowledge: false,
    },
  ]);
  assert.equal(elements.status.textContent, "Allowed.");
});

test("Necessary has no buttons and says Always kept", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("sessionid", ".example.com")],
  });
  const section = sectionFor(elements, "Necessary");
  assert.ok(section);
  assert.equal(byTag(section, "button").length, 0);
  assert.equal(
    byClass(section, "always-kept")[0].textContent,
    "Always kept"
  );
});

test("a cookie name with markup stays text and no value is read", async () => {
  const counter = { reads: 0 };
  const markupName = "<img src=x onerror=alert(1)>";
  const elements = await loadPopup({
    cookies: [
      countedCookie(markupName, ".example.com", counter),
      countedCookie("_ga", ".example.com", counter),
    ],
  });

  const names = byClass(elements.content, "name");
  assert.deepEqual(
    names.map((node) => node.textContent).sort(),
    [markupName, "_ga"].sort()
  );
  for (const node of names) {
    assert.equal(node.children.length, 0);
  }
  assert.ok(
    htmlAssignments.every(
      (value) => !value.includes("<img") && !value.includes(markupName)
    )
  );
  assert.equal(counter.reads, 0);

  const analytics = sectionFor(elements, "Analytics");
  await click(buttonIn(analytics, "Allow"));
  assert.equal(counter.reads, 0);
});

test("kept notes appear for refused categories that keep cookies", async () => {
  let elements = await loadPopup({
    cookies: [baseCookie("segment_probe", ".example.com")],
    setup: () => {
      mock.store.siteChoices = siteChoiceStore("www.example.com", { analytics: "refuse" });
    },
  });
  let section = sectionFor(elements, "Analytics");
  assert.equal(
    byClass(section, "kept-note")[0].textContent,
    "1 stays: we are only guessing from the cookie’s name."
  );

  elements = await loadPopup({
    cookies: [baseCookie("fr", ".facebook.com")],
    tab: "https://www.facebook.com/page",
  });
  section = sectionFor(elements, "Advertising");
  assert.equal(
    byClass(section, "kept-note")[0].textContent,
    "1 stays: we only guessed from the company’s domain."
  );

  elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      mock.store.siteChoices = siteChoiceStore("www.example.com", { unknown: "refuse" });
    },
  });
  section = sectionFor(elements, "Unidentified");
  assert.equal(
    byClass(section, "kept-note")[0].textContent,
    "1 stays: we are not sure what it is."
  );
});

test("each point 4 error text appears and save failures send no sweep", async () => {
  const sweepWith = async (sent) => {
    const elements = await loadPopup({
      cookies: [baseCookie("madeUpName", ".example.com")],
      setup: () => {
        routeMessages(sent);
      },
    });
    const section = sectionFor(elements, "Unidentified");
    await click(buttonIn(section, "Refuse"));
    const warningEl = section.querySelector(".warning");
    assert.ok(warningEl);
    await click(buttonIn(warningEl, "Refuse anyway"));
    return elements;
  };

  let elements = await sweepWith(() => ({
    removed: 0,
    kept: 0,
    failed: 0,
    error: true,
  }));
  assert.equal(elements.status.textContent, "Could not check the cookies. Try again.");

  elements = await sweepWith(() => {
    throw new Error("no reply");
  });
  assert.equal(elements.status.textContent, "Could not check the cookies. Try again.");

  elements = await sweepWith(() => ({
    removed: 2,
    kept: 0,
    failed: 0,
    error: true,
  }));
  assert.equal(
    elements.status.textContent,
    "Removed 2 cookie(s). Could not check the rest."
  );

  elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      mock.setImpl = () => {
        throw new Error("write failed");
      };
    },
  });
  let section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Allow"));
  assert.equal(
    elements.status.textContent,
    "Could not save your choice. Try again."
  );
  assert.equal(
    mock.sentMessages.filter((m) => m.type === "sweep").length,
    0
  );

  elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  mock.setImpl = () => {
    throw new Error("write failed");
  };
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.equal(
    elements.status.textContent,
    "Could not save your choice. Try again."
  );
  assert.equal(
    mock.sentMessages.filter((m) => m.type === "sweep").length,
    0
  );
});

test("rejected tab query at start shows a content hint, not the normal-page hint", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      mock.tabsQuery = async () => {
        throw new Error("tab denied");
      };
    },
  });
  assert.match(
    elements.content.innerHTML,
    /Could not check the cookies\. Try again\./
  );
  assert.doesNotMatch(elements.content.innerHTML, /Open a normal web page/);
  assert.equal(elements.status.textContent, "");
});

test("rejected tab query after Allow keeps the status and shows the error hint", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  const section = sectionFor(elements, "Analytics");
  mock.tabsQuery = async () => {
    throw new Error("tab denied");
  };
  await click(buttonIn(section, "Allow"));
  assert.equal(elements.status.textContent, "Allowed.");
  assert.match(
    elements.content.innerHTML,
    /Could not check the cookies\. Try again\./
  );
});

test("rejected tab query after a sweep keeps the sweep status", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      routeMessages(() => ({ removed: 2, kept: 0, failed: 0 }));
    },
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  mock.tabsQuery = async () => {
    throw new Error("tab denied");
  };
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.equal(elements.status.textContent, "Removed 2 cookie(s).");
  assert.match(
    elements.content.innerHTML,
    /Could not check the cookies\. Try again\./
  );
});

test("a partial sweep followed by a failed read keeps the count", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      routeMessages(() => ({
        removed: 2,
        kept: 0,
        failed: 0,
        error: true,
      }));
    },
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  mock.getAllImpl = () => Promise.reject(new Error("cookies failed"));
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.equal(
    elements.status.textContent,
    "Removed 2 cookie(s). Could not check the rest."
  );
  assert.match(
    elements.content.innerHTML,
    /Could not check the cookies\. Try again\./
  );
});

test("no reply and a rejected message show the check error", async () => {
  for (const sent of [
    () => undefined,
    () => Promise.reject(new Error("rejected")),
  ]) {
    const elements = await loadPopup({
      cookies: [baseCookie("madeUpName", ".example.com")],
      setup: () => {
        routeMessages(sent);
      },
    });
    const section = sectionFor(elements, "Unidentified");
    await click(buttonIn(section, "Refuse"));
    const warningEl = section.querySelector(".warning");
    assert.ok(warningEl);
    await click(buttonIn(warningEl, "Refuse anyway"));
    assert.equal(
      elements.status.textContent,
      "Could not check the cookies. Try again."
    );
  }
});

test("a failed auto-reject save restores the box for on and for off", async () => {
  for (const [saved, attempted] of [
    [true, false],
    [false, true],
  ]) {
    const elements = await loadPopup({
      setup: () => {
        mock.store.autoReject = saved;
      },
    });
    const box = elements["auto-reject"];
    assert.equal(box.checked, saved);
    assert.equal(box.disabled, false);
    mock.setImpl = () => {
      throw new Error("write failed");
    };
    box.checked = attempted;
    await box.listeners.change();
    await settle();
    assert.equal(box.checked, saved, `${saved} -> ${attempted}`);
    assert.equal(
      elements.status.textContent,
      "Could not save your choice. Try again."
    );
  }
});

// ── Step 4a1: per-key display, Mixed, stores and private windows ─────────────
test("step 4a1 Refuse on www and Allow on shop shows Mixed for one cookie of each", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("_ga", "www.example.com", { hostOnly: true }),
      baseCookie("_ga", ".example.com", { hostOnly: false }),
    ],
    setup: async () => {
      await storage.setSitePolicy(
        { storeId: "0", host: "www.example.com" },
        "analytics",
        "refuse",
        { acknowledge: true }
      );
      await storage.setSitePolicy(
        { storeId: "0", host: "shop.example.com" },
        "analytics",
        "allow"
      );
    },
  });
  assert.equal(elements["site-label"].textContent, "www.example.com");
  const section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "name").length, 2);
  assert.equal(byClass(section, "mixed")[0]?.textContent, "Mixed");
  assert.equal(buttonIn(section, "Allow").className.includes("on"), false);
  assert.equal(buttonIn(section, "Refuse").className.includes("on"), false);
});

test("step 4a1 private tabs and missing incognito show the private message and read nothing", async () => {
  for (const options of [
    { incognito: true },
    { omitIncognito: true },
  ]) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      ...options,
    });
    assert.equal(
      elements["site-label"].textContent,
      "—",
      JSON.stringify(options)
    );
    assert.match(
      elements.content.innerHTML,
      /cookiecutter does not work in private windows yet\./
    );
    assert.equal(mock.cookies.length, 1);
    assert.equal(mock.setCalls.length, 0);
    assert.equal(elements["auto-reject"].disabled, true);
    assert.equal(mock.tabsQueryCalls.length, 1);
  }
});

test("step 4a1 no store or two stores show the check error", async () => {
  for (const stores of [
    [],
    [
      { id: "0", tabIds: [1] },
      { id: "1", tabIds: [1] },
    ],
  ]) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      stores,
    });
    assert.match(
      elements.content.innerHTML,
      /Could not check the cookies\. Try again\./
    );
    assert.equal(elements["auto-reject"].disabled, true);
    assert.equal(mock.setCalls.length, 0);
  }
});

test("step 4a1 the site label shows the full host and the shared-cookie note appears once", async () => {
  let elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  assert.equal(elements["site-label"].textContent, "www.example.com");
  const notes = byClass(elements.header, "site-note");
  assert.equal(notes.length, 1);
  assert.equal(
    notes[0].textContent,
    "Your choice also covers cookies this site shares with related addresses. The last choice wins."
  );

  elements = await loadPopup({
    cookies: [],
    tab: "http://localhost/page",
  });
  assert.equal(elements["site-label"].textContent, "localhost");
  assert.equal(byClass(elements.header, "site-note").length, 0);
});

test("step 4a1 the popup lists only cookies in the tab's store covered by the host", async () => {
  const elements = await loadPopup({
    setup: () => {
      mock.getAllImpl = () => mock.cookies.slice();
    },
    cookies: [
      baseCookie("_ga", ".www.example.com", { storeId: "0" }),
      baseCookie("_other", ".www.example.com", { storeId: "1" }),
      baseCookie("_ga", ".notexample.com", { storeId: "0" }),
      baseCookie("_shop", "shop.example.com", {
        storeId: "0",
        hostOnly: true,
      }),
    ],
  });
  assert.equal(elements["site-label"].textContent, "www.example.com");
  assert.deepEqual(
    byClass(elements.content, "name")
      .map((node) => node.textContent)
      .sort(),
    ["_ga"]
  );
});

test("step 4a1 round 1 group A popup on a final-dot host lists a shared final-dot cookie", async () => {
  const elements = await loadPopup({
    tab: "https://www.example.com./page",
    setup: () => {
      mock.getAllImpl = () => mock.cookies.slice();
    },
    cookies: [
      baseCookie("_clsk", ".example.com.", {
        hostOnly: false,
        storeId: "0",
      }),
      baseCookie("_ga", ".example.com", {
        hostOnly: false,
        storeId: "0",
      }),
    ],
  });
  assert.equal(elements["site-label"].textContent, "www.example.com.");
  const names = byClass(elements.content, "name").map((n) => n.textContent);
  assert.deepEqual(names, ["_clsk"]);
  const section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "name").length, 1);
});

// ── Step 4a1 · Fix round 1: groups I to K ───────────────────────────────────
test("step 4a1 round 1 group I popup stops before any read for bad tabs and stores", async () => {
  const privateHtml =
    '<p class="hint">cookiecutter does not work in private windows yet.</p>';
  const errorHtml =
    '<p class="hint">Could not check the cookies. Try again.</p>';
  const cases = [
    {
      label: "incognito true",
      options: { incognito: true },
      html: privateHtml,
      storeCalls: 0,
    },
    {
      label: "missing incognito",
      options: { omitIncognito: true },
      html: privateHtml,
      storeCalls: 0,
    },
    {
      label: "incognito null",
      options: { incognito: null },
      html: privateHtml,
      storeCalls: 0,
    },
    {
      label: "incognito 0",
      options: { incognito: 0 },
      html: privateHtml,
      storeCalls: 0,
    },
    {
      label: "no tab",
      options: {
        setup: () => {
          mock.tabsQuery = async () => [];
        },
      },
      html: errorHtml,
      storeCalls: 0,
    },
    {
      label: "no store",
      options: { stores: [] },
      html: errorHtml,
      storeCalls: 1,
    },
    {
      label: "two stores",
      options: {
        stores: [
          { id: "0", tabIds: [1] },
          { id: "1", tabIds: [1] },
        ],
      },
      html: errorHtml,
      storeCalls: 1,
    },
    {
      label: "store without an id",
      options: { stores: [{ id: "", tabIds: [1] }] },
      html: errorHtml,
      storeCalls: 1,
    },
    {
      label: "store with a numeric id",
      options: { stores: [{ id: 8, tabIds: [1] }] },
      html: errorHtml,
      storeCalls: 1,
    },
    {
      label: "failed store lookup",
      options: {
        setup: () => {
          mock.getAllCookieStoresImpl = async () => {
            throw new Error("denied");
          };
        },
      },
      html: errorHtml,
      storeCalls: 1,
    },
  ];
  for (const { label, options, html, storeCalls } of cases) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      ...options,
    });
    assert.equal(elements.content.innerHTML, html, `${label}: exact hint`);
    assert.equal(elements["site-label"].textContent, "—", `${label}: label`);
    assert.equal(elements["auto-reject"].disabled, true, `${label}: box disabled`);
    assert.equal(elements["auto-reject"].checked, false, `${label}: box untouched`);
    assert.equal(mock.tabsQueryCalls.length, 1, `${label}: tab query count`);
    assert.equal(
      mock.getAllCookieStoresCalls.length,
      storeCalls,
      `${label}: store lookup count`
    );
    assert.equal(mock.storageGetCalls.length, 0, `${label}: no storage read`);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${label}: no cookie read`);
    assert.equal(mock.setCalls.length, 0, `${label}: no write`);
    assert.equal(mock.sentMessages.length, 0, `${label}: no message`);
    assert.equal(mock.removeAttempts.length, 0, `${label}: no removal`);
  }
});

test("step 4a1 round 1 group J popup uses the tab's store 8 for every action", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("_ga", ".example.com", { storeId: "8" }),
      baseCookie("_ga", ".example.com", { storeId: "0" }),
    ],
    stores: [
      { id: "0", tabIds: [2] },
      { id: "8", tabIds: [1] },
    ],
    setup: async () => {
      await storage.setSitePolicy(
        { storeId: "0", host: "www.example.com" },
        "analytics",
        "refuse",
        { acknowledge: true }
      );
      mock.setCalls.length = 0;
    },
  });
  const store0Choices = JSON.parse(JSON.stringify(mock.store.siteChoices["0"]));
  const store0Acks = JSON.parse(JSON.stringify(mock.store.siteChoiceAcks["0"]));
  assert.equal(elements["site-label"].textContent, "www.example.com");
  assert.deepEqual(mock.cookieGetAllCalls, [{ storeId: "8", partitionKey: {} }]);
  let section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "name").length, 1);

  await click(buttonIn(section, "Allow"));
  assert.equal(mock.setCalls.length, 1);
  assert.deepEqual(Object.keys(mock.setCalls[0].siteChoices), ["0", "8"]);
  assert.equal(mock.store.siteChoices["8"][".example.com"].analytics, "allow");
  assert.deepEqual(mock.store.siteChoices["0"], store0Choices);
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "allow",
      acknowledge: false,
    },
  ]);
  assert.equal(mock.cookieGetAllCalls.length, 2);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "8", partitionKey: {} },
    { storeId: "8", partitionKey: {} },
  ]);

  section = sectionFor(elements, "Analytics");
  assert.ok(section);
  const beforeSets = mock.setCalls.length;
  await click(buttonIn(section, "Refuse"));
  assert.equal(mock.setCalls.length, beforeSets, "Refuse warns without writing");
  assert.ok(section.querySelector(".warning"), "warning shown");
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "allow",
      acknowledge: false,
    },
    {
      type: "choose",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "refuse",
      acknowledge: false,
    },
  ]);
  assert.deepEqual(mock.store.siteChoices["0"], store0Choices);
  assert.deepEqual(mock.store.siteChoiceAcks["0"], store0Acks);
  const confirm = buttonIn(section, "Refuse anyway");
  assert.ok(confirm, "Refuse anyway exists");
  await click(confirm);
  assert.equal(mock.setCalls.length, beforeSets + 1);
  assert.deepEqual(Object.keys(mock.store.siteChoices), ["0", "8"]);
  assert.equal(mock.store.siteChoices["8"][".example.com"].analytics, "refuse");
  assert.equal(mock.store.siteChoiceAcks["8"][".example.com"].analytics, true);
  assert.deepEqual(mock.store.siteChoiceAcks["0"], store0Acks);
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "allow",
      acknowledge: false,
    },
    {
      type: "choose",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "refuse",
      acknowledge: false,
    },
    {
      type: "choose",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "refuse",
      acknowledge: true,
    },
    {
      type: "sweep",
      tabId: 1,
      storeId: "8",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
    },
  ]);
  assert.equal(mock.cookieGetAllCalls.length, 3);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "8", partitionKey: {} },
    { storeId: "8", partitionKey: {} },
    { storeId: "8", partitionKey: {} },
  ]);
});

test("step 4a1 round 1 group K shared note stays under the label after a click", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com", { storeId: "0" })],
  });
  const header = elements.header;
  const label = elements["site-label"];
  const notes = () => byClass(header, "site-note");
  assert.equal(notes().length, 1);
  assert.equal(header.children[0], label);
  assert.equal(header.children[1], notes()[0]);
  const section = sectionFor(elements, "Analytics");
  assert.ok(section);
  await click(buttonIn(section, "Allow"));
  assert.equal(notes().length, 1);
  assert.equal(header.children[0], label);
  assert.equal(header.children[1], notes()[0]);
});

test("step 4a1 round 1 group K kept note counts only the refused guess", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("madeUpName", "www.example.com", {
        hostOnly: true,
        storeId: "0",
      }),
      baseCookie("madeUpOther", ".example.com", {
        hostOnly: false,
        storeId: "0",
      }),
    ],
    setup: () => {
      mock.store.siteChoices = {
        "0": {
          "www.example.com": { unknown: "allow" },
          ".example.com": { unknown: "refuse" },
        },
      };
    },
  });
  const section = sectionFor(elements, "Unidentified");
  assert.ok(section);
  assert.equal(byClass(section, "name").length, 2);
  const kept = byClass(section, "kept-note");
  assert.equal(kept.length, 1);
  assert.equal(kept[0].textContent, "1 stays: we are not sure what it is.");
});

test("step 4a1 round 1 group K name-guess note counts only the refused shared guess", async () => {
  const cookies = [
    baseCookie("segmentOne", "www.example.com", {
      hostOnly: true,
      storeId: "0",
    }),
    baseCookie("heapOther", ".example.com", {
      hostOnly: false,
      storeId: "0",
    }),
  ];
  const choices = {
    "0": {
      "www.example.com": { analytics: "allow" },
      ".example.com": { analytics: "refuse" },
    },
  };
  let elements = await loadPopup({
    cookies,
    setup: () => {
      mock.store.siteChoices = JSON.parse(JSON.stringify(choices));
    },
  });
  let section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "name").length, 2);
  let kept = byClass(section, "kept-note");
  assert.equal(kept.length, 1);
  assert.equal(
    kept[0].textContent,
    "1 stays: we are only guessing from the cookie’s name."
  );

  elements = await loadPopup({
    cookies,
    setup: () => {
      mock.store.siteChoices = JSON.parse(JSON.stringify(choices));
      mock.store.siteChoiceAcks = {
        "0": { ".example.com": { analytics: true } },
      };
    },
  });
  section = sectionFor(elements, "Analytics");
  assert.ok(section);
  kept = byClass(section, "kept-note");
  assert.equal(kept.length, 0);
});

test("step 4a1 round 1 group K a default Allow next to a saved Allow is not Mixed", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("madeUpHost", "www.example.com", {
        hostOnly: true,
        storeId: "0",
      }),
      baseCookie("madeUpShared", ".example.com", {
        hostOnly: false,
        storeId: "0",
      }),
    ],
    setup: () => {
      mock.store.siteChoices = {
        "0": { "www.example.com": { unknown: "allow" } },
      };
    },
  });
  const section = sectionFor(elements, "Unidentified");
  assert.ok(section);
  assert.equal(byClass(section, "mixed").length, 0);
  assert.equal(buttonIn(section, "Allow").className.includes("on"), true);
  assert.equal(buttonIn(section, "Refuse").className.includes("on"), false);
});

// ── Step 4a2: worker saves, page check and new popup texts ──────────────────
test("step 4a2 popup sends exact choose and sweep messages", async () => {
  let elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  let section = sectionFor(elements, "Analytics");
  await click(buttonIn(section, "Allow"));
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "analytics",
      decision: "allow",
      acknowledge: false,
    },
  ]);
  assert.equal(elements.status.textContent, "Allowed.");

  elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
      decision: "refuse",
      acknowledge: false,
    },
  ]);
  assert.equal(mock.setCalls.length, 0);
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.deepEqual(mock.sentMessages, [
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
      decision: "refuse",
      acknowledge: false,
    },
    {
      type: "choose",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
      decision: "refuse",
      acknowledge: true,
    },
    {
      type: "sweep",
      tabId: 1,
      storeId: "0",
      scheme: "https",
      host: "www.example.com",
      category: "unknown",
    },
  ]);
});

test("step 4a2 page changed while the warning is open shows the page-changed hint", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  assert.equal(byClass(elements.header, "site-note").length, 1);
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  mock.tabsGet = () => ({
    id: 1,
    url: "https://other.example.com/page",
    incognito: false,
    active: true,
  });
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.equal(
    elements.content.innerHTML,
    '<p class="hint">The page changed. Open cookiecutter again.</p>'
  );
  assert.equal(elements["site-label"].textContent, "—");
  assert.equal(byClass(elements.header, "site-note").length, 0);
  assert.equal(mock.tabsQueryCalls.length, 1, "no refresh");
  assert.equal(
    mock.sentMessages.filter((m) => m.type === "sweep").length,
    0,
    "no sweep"
  );
  assert.equal(mock.setCalls.length, 0);
  assert.deepEqual(mock.store, {});
  assert.equal(mock.cookies.length, 1);
});

test("step 4a2 page changed between save and sweep shows the sweep page-changed hint", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: () => {
      mock.sendMessageImpl = async (msg) => {
        if (msg.type === "choose") {
          const res = await sendToWorker(msg);
          if (msg.acknowledge === true) {
            mock.tabsGet = () => ({
              id: 1,
              url: "https://other.example.com/page",
              incognito: false,
              active: true,
            });
          }
          return res;
        }
        return sendToWorker(msg);
      };
    },
  });
  const section = sectionFor(elements, "Analytics");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  const beforeCookieReads = mock.cookieGetAllCalls.length;
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.equal(
    elements.content.innerHTML,
    '<p class="hint">Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open cookiecutter again.</p>'
  );
  assert.equal(elements["site-label"].textContent, "—");
  assert.equal(byClass(elements.header, "site-note").length, 0);
  assert.equal(mock.tabsQueryCalls.length, 1, "no refresh");
  assert.equal(
    mock.store.siteChoices["0"][".example.com"].analytics,
    "refuse"
  );
  assert.equal(mock.store.siteChoiceAcks["0"][".example.com"].analytics, true);
  assert.equal(mock.cookies.length, 1);
  assert.deepEqual(mock.removeAttempts, []);
  assert.equal(
    mock.cookieGetAllCalls.length,
    beforeCookieReads,
    "sweep stopped before cookie read"
  );
});

test("step 4a2 no answer or unknown save answer shows the check-saved text", async () => {
  const replies = [
    ["undefined", () => undefined],
    ["rejected", () => Promise.reject(new Error("rejected"))],
    ["empty object", () => ({})],
    ["unknown fields", () => ({ removed: 1, kept: 0, failed: 0 })],
  ];
  for (const [label, sent] of replies) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      setup: () => {
        mock.sendMessageImpl = sent;
      },
    });
    const section = sectionFor(elements, "Analytics");
    await click(buttonIn(section, "Allow"));
    assert.equal(
      elements.status.textContent,
      "Could not check if your choice was saved. Open cookiecutter again.",
      label
    );
    assert.equal(mock.setCalls.length, 0, `${label}: no write`);
    assert.deepEqual(mock.store, {}, `${label}: storage untouched`);
    assert.equal(
      mock.sentMessages.filter((m) => m.type === "sweep").length,
      0,
      `${label}: no sweep`
    );
    assert.equal(mock.cookies.length, 1, `${label}: cookie untouched`);
  }

  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      mock.sendMessageImpl = (msg) =>
        msg.type === "choose" && msg.acknowledge !== true
          ? sendToWorker(msg)
          : undefined;
    },
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.equal(
    elements.status.textContent,
    "Could not check if your choice was saved. Open cookiecutter again."
  );
  assert.equal(mock.setCalls.length, 0);
  assert.deepEqual(mock.store, {});
  assert.equal(mock.cookies.length, 1);
  assert.equal(mock.sentMessages.filter((m) => m.type === "sweep").length, 0);
});

test("step 4a2 a worker that only says no writes nothing from the popup", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("_ga", ".example.com"),
      baseCookie("madeUpName", ".example.com"),
    ],
    setup: () => {
      mock.sendMessageImpl = () => ({ ok: false, error: "denied" });
    },
  });
  let section = sectionFor(elements, "Analytics");
  await click(buttonIn(section, "Allow"));
  assert.equal(
    elements.status.textContent,
    "Could not save your choice. Try again."
  );
  assert.equal(mock.setCalls.length, 0);
  assert.deepEqual(mock.store, {});
  section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  assert.equal(
    elements.status.textContent,
    "Could not save your choice. Try again."
  );
  assert.equal(section.querySelector(".warning"), null);
  assert.equal(mock.setCalls.length, 0);
  assert.equal(
    mock.sentMessages.filter((m) => m.type === "sweep").length,
    0
  );
});

test("step 4a2 round 1 group A popup rejects mixed or unclear save answers for every click", async () => {
  const checkText =
    "Could not check if your choice was saved. Open cookiecutter again.";
  const saveText = "Could not save your choice. Try again.";
  const pageChangedHtml =
    '<p class="hint">The page changed. Open cookiecutter again.</p>';
  const replies = [
    {
      label: "ok true with error",
      make: () => ({ ok: true, error: "error" }),
      text: checkText,
    },
    {
      label: "ok true with warning",
      make: () => ({ ok: true, needsWarning: true }),
      text: checkText,
    },
    { label: "numeric ok", make: () => ({ ok: 1 }), text: checkText },
    {
      label: "inherited ok",
      make: () => Object.create({ ok: true }),
      text: checkText,
    },
    { label: "empty object", make: () => ({}), text: checkText },
    { label: "no answer", make: () => undefined, text: checkText },
    {
      label: "clear no with error",
      make: () => ({ ok: false, error: "denied" }),
      text: saveText,
    },
    {
      label: "page changed with flags",
      make: () => ({ ok: true, needsWarning: true, error: "page-changed" }),
      pageChanged: true,
    },
  ];
  for (const action of ["Allow", "Refuse", "Refuse anyway"]) {
    for (const reply of replies) {
      const label = `${action}: ${reply.label}`;
      let chooseCalls = 0;
      const elements = await loadPopup({
        cookies: [
          baseCookie("_ga", ".example.com"),
          baseCookie("madeUpName", ".example.com"),
        ],
        setup: () => {
          mock.sendMessageImpl = (msg) => {
            if (msg.type === "choose") {
              chooseCalls++;
              if (action === "Refuse anyway" && chooseCalls === 1) {
                return { ok: false, needsWarning: true };
              }
              return reply.make();
            }
            return { removed: 0, kept: 0, failed: 0 };
          };
        },
      });
      const section = sectionFor(
        elements,
        action === "Allow" ? "Analytics" : "Unidentified"
      );
      assert.ok(section, label);
      await click(
        buttonIn(section, action === "Allow" ? "Allow" : "Refuse")
      );
      if (action === "Refuse anyway") {
        const warningEl = section.querySelector(".warning");
        assert.ok(warningEl, `${label}: warning first`);
        await click(buttonIn(warningEl, "Refuse anyway"));
      }
      if (reply.pageChanged) {
        assert.equal(
          elements.content.innerHTML,
          pageChangedHtml,
          `${label}: page changed hint`
        );
        assert.equal(elements["site-label"].textContent, "—", `${label}: label`);
        assert.equal(elements.status.textContent, "", `${label}: no status`);
      } else {
        assert.equal(
          elements.status.textContent,
          reply.text,
          `${label}: status`
        );
      }
      assert.equal(mock.setCalls.length, 0, `${label}: no write`);
      assert.deepEqual(mock.store, {}, `${label}: storage untouched`);
      assert.equal(mock.tabsQueryCalls.length, 1, `${label}: no refresh`);
      assert.equal(
        mock.sentMessages.filter((m) => m.type === "sweep").length,
        0,
        `${label}: no sweep`
      );
      assert.equal(mock.cookies.length, 2, `${label}: cookies untouched`);
    }
  }
});

function shopOptions(extra = {}) {
  return {
    tab: "http://shop.example.com/cart?x=1",
    tabId: 51,
    stores: [{ id: "9", tabIds: [51] }],
    cookies: [baseCookie("_gcl_aw", ".shop.example.com", { storeId: "9" })],
    ...extra,
  };
}

const shopChoose = (decision, acknowledge) => ({
  type: "choose",
  tabId: 51,
  storeId: "9",
  scheme: "http",
  host: "shop.example.com",
  category: "advertising",
  decision,
  acknowledge,
});

const shopSweep = () => ({
  type: "sweep",
  tabId: 51,
  storeId: "9",
  scheme: "http",
  host: "shop.example.com",
  category: "advertising",
});

test("step 4a2 round 1 group F http shop tab 51 store 9 sends exact messages", async () => {
  let elements = await loadPopup(shopOptions());
  assert.equal(elements["site-label"].textContent, "shop.example.com");
  let section = sectionFor(elements, "Advertising");
  assert.ok(section);
  await click(buttonIn(section, "Allow"));
  assert.deepEqual(mock.sentMessages, [shopChoose("allow", false)]);
  assert.equal(elements.status.textContent, "Allowed.");

  elements = await loadPopup(shopOptions());
  section = sectionFor(elements, "Advertising");
  assert.ok(section);
  await click(buttonIn(section, "Refuse"));
  assert.deepEqual(mock.sentMessages, [shopChoose("refuse", false)]);
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.deepEqual(mock.sentMessages, [
    shopChoose("refuse", false),
    shopChoose("refuse", true),
    shopSweep(),
  ]);
});

test("step 4a2 round 1 group F popup uses the shown page after the tab changes and reads no tab before refresh", async () => {
  const otherTab = {
    id: 51,
    url: "https://other.example.com/page",
    incognito: false,
    active: true,
  };
  for (const action of ["Allow", "Refuse", "Refuse anyway"]) {
    const elements = await loadPopup(shopOptions());
    const sentAt = [];
    let chooseCount = 0;
    mock.tabsQuery = async () => [otherTab];
    mock.tabsGet = (id) => (id === 51 ? otherTab : undefined);
    mock.sendMessageImpl = (msg) => {
      sentAt.push({
        msg: JSON.parse(JSON.stringify(msg)),
        tabsQuery: mock.tabsQueryCalls.length,
        tabsGet: mock.tabsGetCalls.length,
      });
      if (msg.type === "choose") {
        chooseCount++;
        if (action !== "Allow" && chooseCount === 1) {
          return { ok: false, needsWarning: true };
        }
        return { ok: true };
      }
      return { removed: 0, kept: 0, failed: 0 };
    };
    const section = sectionFor(elements, "Advertising");
    assert.ok(section, `${action}: section`);
    await click(buttonIn(section, action === "Allow" ? "Allow" : "Refuse"));
    if (action === "Refuse anyway") {
      const warningEl = section.querySelector(".warning");
      assert.ok(warningEl, `${action}: warning`);
      await click(buttonIn(warningEl, "Refuse anyway"));
    }
    const expected =
      action === "Allow"
        ? [shopChoose("allow", false)]
        : action === "Refuse"
          ? [shopChoose("refuse", false)]
          : [
              shopChoose("refuse", false),
              shopChoose("refuse", true),
              shopSweep(),
            ];
    assert.deepEqual(
      sentAt.map((entry) => entry.msg),
      expected,
      `${action}: message page`
    );
    for (const entry of sentAt) {
      assert.equal(entry.tabsQuery, 1, `${action}: no tab query before send`);
      assert.equal(entry.tabsGet, 0, `${action}: no tab read before send`);
    }
    assert.equal(
      mock.tabsQueryCalls.length,
      action === "Refuse" ? 1 : 2,
      `${action}: only refresh reads the tab`
    );
    assert.equal(mock.tabsGetCalls.length, 0, `${action}: popup does not call tabs.get`);
    if (action !== "Refuse") {
      assert.equal(
        elements["site-label"].textContent,
        "other.example.com",
        `${action}: refresh got the new page`
      );
    }
  }
});

test("step 4a2 round 1 group F page-changed on Allow and the first Refuse stops", async () => {
  for (const action of ["Allow", "Refuse"]) {
    const elements = await loadPopup(
      shopOptions({
        setup: () => {
          mock.sendMessageImpl = (msg) =>
            msg.type === "choose"
              ? { ok: false, error: "page-changed" }
              : { removed: 0, kept: 0, failed: 0 };
        },
      })
    );
    const section = sectionFor(elements, "Advertising");
    assert.ok(section, `${action}: section`);
    await click(buttonIn(section, action));
    assert.equal(
      elements.content.innerHTML,
      '<p class="hint">The page changed. Open cookiecutter again.</p>',
      `${action}: hint`
    );
    assert.equal(elements["site-label"].textContent, "—", `${action}: label`);
    assert.equal(elements.status.textContent, "", `${action}: no status`);
    assert.equal(mock.tabsQueryCalls.length, 1, `${action}: no refresh`);
    assert.equal(mock.tabsGetCalls.length, 0, `${action}: no tab read`);
    assert.equal(mock.setCalls.length, 0, `${action}: no write`);
    assert.deepEqual(mock.store, {}, `${action}: storage untouched`);
    assert.deepEqual(mock.sentMessages, [
      shopChoose(action === "Allow" ? "allow" : "refuse", false),
    ]);
    assert.equal(mock.sentMessages.filter((m) => m.type === "sweep").length, 0);
    assert.equal(mock.cookies.length, 1, `${action}: cookie untouched`);
  }
});

test("step 4a2 round 1 group F a saved Refuse stops when the sweep says the page changed", async () => {
  const elements = await loadPopup(
    shopOptions({
      setup: () => {
        mock.sendMessageImpl = (msg) =>
          msg.type === "choose"
            ? { ok: true }
            : { removed: 0, kept: 0, failed: 0, pageChanged: true };
      },
    })
  );
  assert.equal(byClass(elements.header, "site-note").length, 1);
  const section = sectionFor(elements, "Advertising");
  assert.ok(section);
  await click(buttonIn(section, "Refuse"));
  assert.equal(
    elements.content.innerHTML,
    '<p class="hint">Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open cookiecutter again.</p>'
  );
  assert.equal(elements["site-label"].textContent, "—");
  assert.equal(byClass(elements.header, "site-note").length, 0);
  assert.equal(elements.status.textContent, "");
  assert.equal(mock.tabsQueryCalls.length, 1, "no refresh");
  assert.equal(mock.tabsGetCalls.length, 0, "no tab read");
  assert.equal(mock.setCalls.length, 0, "no write");
  assert.deepEqual(mock.store, {}, "storage untouched");
  assert.deepEqual(mock.sentMessages, [shopChoose("refuse", false), shopSweep()]);
  assert.equal(mock.cookies.length, 1, "cookie untouched");
});

test("step 4a2 round 1 group F the page-changed hint stays after the status timer", async () => {
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  };
  try {
    let chooseCount = 0;
    const elements = await loadPopup(
      shopOptions({
        setup: () => {
          mock.sendMessageImpl = (msg) => {
            if (msg.type === "choose") {
              chooseCount++;
              return { ok: true };
            }
            return { removed: 0, kept: 0, failed: 0, pageChanged: true };
          };
        },
      })
    );
    let section = sectionFor(elements, "Advertising");
    await click(buttonIn(section, "Allow"));
    assert.equal(elements.status.textContent, "Allowed.");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 2500);
    section = sectionFor(elements, "Advertising");
    assert.ok(section);
    await click(buttonIn(section, "Refuse"));
    assert.equal(chooseCount, 2);
    const hintHtml =
      '<p class="hint">Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open cookiecutter again.</p>';
    assert.equal(elements.content.innerHTML, hintHtml);
    for (const timer of timers.splice(0)) timer.fn();
    await settle();
    assert.equal(elements.status.textContent, "");
    assert.equal(elements.content.innerHTML, hintHtml);
    assert.equal(elements["site-label"].textContent, "—");
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

// ── Step 4b: separately kept cookies in the popup ───────────────────────────
function secretPartitioned(name, domain, partitionKey) {
  const cookie = baseCookie(name, domain, { partitionKey });
  Object.defineProperty(cookie, "value", {
    enumerable: true,
    get() {
      throw new Error("cookie value must not be read");
    },
  });
  return cookie;
}

test("step 4b popup lists own partitioned cookies and reads them with an empty key", async () => {
  const cookies = [
    baseCookie("plainCookie", ".example.com"),
    secretPartitioned("ownOne", ".example.com", {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: false,
    }),
    secretPartitioned("ownHost", ".example.com", {
      topLevelSite: "https://www.example.com",
      hasCrossSiteAncestor: false,
    }),
    secretPartitioned("foreignOne", ".example.com", {
      topLevelSite: "https://other.test",
      hasCrossSiteAncestor: false,
    }),
    secretPartitioned("crossOne", ".example.com", {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: true,
    }),
    secretPartitioned("siblingOne", ".example.com", {
      topLevelSite: "https://shop.example.com",
      hasCrossSiteAncestor: false,
    }),
  ];
  const elements = await loadPopup({ cookies });
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
  ]);
  const names = byClass(elements.content, "name")
    .map((node) => node.textContent)
    .sort();
  assert.deepEqual(names, ["ownHost", "ownOne", "plainCookie"]);
});

test("step 4b popup lists separate cookies without the old kept note", async () => {
  const ownKey = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  let elements = await loadPopup({
    cookies: [secretPartitioned("_ga", ".example.com", ownKey)],
  });
  let section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "kept-note").length, 0);
  assert.deepEqual(byClass(section, "name").map((node) => node.textContent), ["_ga"]);

  elements = await loadPopup({
    cookies: [
      secretPartitioned("_ga", ".example.com", ownKey),
      secretPartitioned("_gid", ".example.com", ownKey),
    ],
  });
  section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "kept-note").length, 0);
  assert.deepEqual(
    byClass(section, "name").map((node) => node.textContent),
    ["_ga", "_gid"]
  );
});

test("step 4b popup keeps the guess note for a separate name guess and clears notes after Allow", async () => {
  const ownKey = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  let elements = await loadPopup({
    cookies: [secretPartitioned("guest_id", ".example.com", ownKey)],
  });
  let section = sectionFor(elements, "Social");
  assert.ok(section);
  let notes = byClass(section, "kept-note");
  assert.equal(notes.length, 1);
  assert.equal(
    notes[0].textContent,
    "1 stays: we are only guessing from the cookie’s name."
  );

  elements = await loadPopup({
    cookies: [secretPartitioned("_ga", ".example.com", ownKey)],
    setup: () => {
      mock.store.siteChoices = siteChoiceStore("www.example.com", {
        analytics: "allow",
      });
    },
  });
  section = sectionFor(elements, "Analytics");
  assert.ok(section);
  assert.equal(byClass(section, "kept-note").length, 0);
});

test("step 4b popup removes a separate cookie after Refuse anyway", async () => {
  const ownKey = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  const separate = secretPartitioned("_ga", ".example.com", ownKey);
  const elements = await loadPopup({
    cookies: [separate],
    setup: () => {
      mock.sendMessageImpl = (msg) => sendToWorker(msg);
    },
  });
  let section = sectionFor(elements, "Analytics");
  assert.ok(section);
  await click(buttonIn(section, "Refuse"));
  const warningEl = section.querySelector(".warning");
  assert.ok(warningEl);
  await click(buttonIn(warningEl, "Refuse anyway"));
  assert.deepEqual(mock.cookies, []);
  assert.equal(mock.removeAttempts.length, 1);
  assert.deepEqual(mock.removeAttempts[0].partitionKey, ownKey);
  section = sectionFor(elements, "Analytics");
  assert.equal(section, undefined);
  assert.deepEqual(
    elements.status.textContent,
    "Removed 1 cookie(s)."
  );
});

// ── Step 4b2: a sweep reply is checked before it is shown ───────────────────
async function popupAfterSweep(reply) {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => routeMessages(() => reply),
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  await click(buttonIn(section.querySelector(".warning"), "Refuse anyway"));
  return elements;
}

const sweepStatus = async (reply) => (await popupAfterSweep(reply)).status.textContent;

test("step 4b2 a sweep reply without two real counts says the check failed", async () => {
  const failed = "Could not check the cookies. Try again.";
  const bad = [undefined, null, "2", "1", true, -1, 1.5, NaN, Infinity, {}, [3]];
  for (const value of bad) {
    for (const error of [undefined, true]) {
      const label = `${String(value)} error=${error}`;
      assert.equal(await sweepStatus({ removed: value, kept: 0, failed: 0, error }), failed, `removed ${label}`);
      assert.equal(await sweepStatus({ removed: 2, kept: 0, failed: value, error }), failed, `failed ${label}`);
    }
  }
  for (const reply of [undefined, null, {}, [], "ok", 1, true, { error: true }]) {
    assert.equal(await sweepStatus(reply), failed, `reply ${JSON.stringify(reply)}`);
  }
});

test("step 4b2 good sweep counts keep their texts", async () => {
  for (const [reply, text] of [
    [{ removed: 2, kept: 0, failed: 0 }, "Removed 2 cookie(s)."],
    [{ removed: 0, kept: 1, failed: 3 }, "Could not remove 3 cookie(s)."],
    [{ removed: 0, kept: 1, failed: 0 }, "Nothing to remove now."],
    [{ removed: 2, kept: 0, failed: 1, error: true }, "Removed 2 cookie(s). Could not remove 1 cookie(s). Could not check the rest."],
    [{ removed: 0, kept: 0, failed: 0, error: true }, "Could not check the cookies. Try again."],
  ]) {
    assert.equal(await sweepStatus(reply), text);
  }
});

test("step 4b2 a changed page is reported even without counts", async () => {
  const elements = await popupAfterSweep({ pageChanged: true });
  assert.equal(elements.status.textContent, "");
  assert.match(elements.content.innerHTML, /The page changed, so the cookies already there were not cleaned up/);
});

test("step 4c H an Unidentified sweep removes only the confirmed unknown", async () => {
  const login = baseCookie("sessionid", ".example.com");
  const unknown = baseCookie("invented_cookie_4c", ".example.com");
  const tracker = baseCookie("_ga", ".example.com");
  const elements = await loadPopup({
    cookies: [login, unknown, tracker],
    setup: () => {
      mock.sendMessageImpl = (msg) => sendToWorker(msg);
    },
  });
  const section = sectionFor(elements, "Unidentified");
  assert.ok(section);
  await click(buttonIn(section, "Refuse"));
  const warning = section.querySelector(".warning");
  assert.ok(warning);
  assert.deepEqual(mock.cookies, [login, unknown, tracker]);
  assert.deepEqual(mock.removeAttempts, []);
  await click(buttonIn(warning, "Refuse anyway"));
  assert.deepEqual(mock.cookies, [login, tracker]);
  assert.equal(elements.status.textContent, "Removed 1 cookie(s).");
});

test("step 4c L sweep status joins every applicable sentence", async () => {
  const cases = [
    [{ removed: 1, kept: 0, failed: 0 }, "Removed 1 cookie(s)."],
    [{ removed: 0, kept: 0, failed: 2 }, "Could not remove 2 cookie(s)."],
    [
      { removed: 0, kept: 0, failed: 0, blocked: 1 },
      "1 stays: deleting it would also delete another cookie with the same name.",
    ],
    [
      { removed: 0, kept: 0, failed: 0, blocked: 3 },
      "3 stay: deleting them would also delete other cookies with the same name.",
    ],
    [
      { removed: 2, kept: 0, failed: 1, blocked: 3 },
      "Removed 2 cookie(s). Could not remove 1 cookie(s). 3 stay: deleting them would also delete other cookies with the same name.",
    ],
    [
      { removed: 2, kept: 0, failed: 1, blocked: 3, error: true },
      "Removed 2 cookie(s). Could not remove 1 cookie(s). 3 stay: deleting them would also delete other cookies with the same name. Could not check the rest.",
    ],
  ];
  for (const [reply, text] of cases) {
    assert.equal(await sweepStatus(reply), text, JSON.stringify(reply));
  }

  const odd = [
    undefined,
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    1e20,
    NaN,
    Infinity,
    "1",
    true,
    {},
    [1],
  ];
  for (const blocked of odd) {
    assert.equal(
      await sweepStatus({ removed: 0, kept: 0, failed: 0, blocked }),
      "Nothing to remove now.",
      String(blocked)
    );
  }
});
