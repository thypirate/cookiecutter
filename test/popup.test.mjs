// Popup behaviour tests for the decisions that guard cookie deletion.
// Uses a small DOM double and the real popup.js against test/helpers.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mock, reset, cookie as baseCookie } from "./helpers.mjs";

const storage = await import("../src/storage.js");
const POPUP_URL = new URL("../src/popup.js", import.meta.url).href;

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
} = {}) {
  reset();
  htmlAssignments = [];
  mock.cookies = cookies;
  mock.tabsQuery = async () => [{ id: 1, url: tab }];
  if (setup) await setup();
  const elements = {
    content: makeNode("main"),
    "site-label": makeNode("p"),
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
    const beforeSent = mock.sentMessages.length;

    await click(buttonIn(section, "Refuse"));

    const warningEl = section.querySelector(".warning");
    assert.ok(warningEl, `${sectionLabel}: warning shown`);
    assert.equal(
      byClass(warningEl, "warning-text")[0].textContent,
      warning,
      sectionLabel
    );
    assert.equal(mock.setCalls.length, beforeSets, `${sectionLabel}: no write`);
    assert.equal(mock.sentMessages.length, beforeSent, `${sectionLabel}: no send`);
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

  assert.equal(mock.store.sites["example.com"].unknown, "refuse");
  assert.equal(mock.store.siteAcks["example.com"].unknown, true);
  const lastSet = mock.setCalls[mock.setCalls.length - 1];
  assert.deepEqual(Object.keys(lastSet).sort(), ["siteAcks", "sites"]);
  assert.deepEqual(mock.sentMessages, [
    { type: "sweep", domain: "example.com", category: "unknown" },
  ]);
  assert.equal(elements.status.textContent, "Nothing to remove now.");
});

test("Allow sends no sweep", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  const section = sectionFor(elements, "Analytics");
  await click(buttonIn(section, "Allow"));

  assert.equal(mock.store.sites["example.com"].analytics, "allow");
  assert.equal(mock.sentMessages.length, 0);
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
      mock.store.sites = { "example.com": { analytics: "refuse" } };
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
      mock.store.sites = { "example.com": { unknown: "refuse" } };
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
        mock.sendMessageImpl = sent;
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
  assert.equal(mock.sentMessages.length, 0);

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
  assert.equal(mock.sentMessages.length, 0);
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
      mock.sendMessageImpl = () => ({ removed: 2, kept: 0, failed: 0 });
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
      mock.sendMessageImpl = () => ({
        removed: 2,
        kept: 0,
        failed: 0,
        error: true,
      });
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
        mock.sendMessageImpl = sent;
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
