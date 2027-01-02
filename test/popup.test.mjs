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

function makeNode(tagName) {
  const node = {
    tagName: String(tagName).toUpperCase(),
    className: "",
    textContent: "",
    children: [],
    parentNode: null,
    attributes: new Map(),
    listeners: {},
    _root: false,
    get isConnected() {
      let current = this;
      while (current.parentNode) current = current.parentNode;
      return current._root === true;
    },
    set innerHTML(_value) {
      throw new Error("popup must not assign innerHTML");
    },
    replaceChildren(...children) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      for (const child of children) this.appendChild(child);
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

function hintIn(elements) {
  const hints = byClass(elements.content, "hint");
  assert.equal(hints.length, 1, "one hint node");
  assert.equal(elements.content.children.length, 1, "hint is the only node");
  const hint = hints[0];
  assert.equal(elements.content.children[0], hint);
  assert.equal(hint.tagName, "P");
  assert.equal(hint.className, "hint", "hint class");
  assert.equal(hint.children.length, 0, "hint has no parsed nodes");
  return hint.textContent;
}
function hintText(elements) {
  const hints = byClass(elements.content, "hint");
  assert.equal(hints.length, 1, "one hint node");
  assert.equal(hints[0].children.length, 0, "hint has no parsed nodes");
  return hints[0].textContent;
}

function buttonIn(root, text) {
  return byTag(root, "button").find((node) => node.textContent === text);
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const within = async (promise, label, milliseconds = 1500) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label}: timed out`)),
          milliseconds
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

async function click(node, detail = 1) {
  assert.ok(node, "button exists");
  const listener = node.listeners.click;
  assert.equal(typeof listener, "function", `has click listener: ${node.textContent}`);
  const result = listener({ detail, preventDefault() {}, stopPropagation() {} });
  await Promise.resolve(result);
  await settle();
}
async function startClick(node, detail = 1) {
  assert.ok(node, "button exists");
  const listener = node.listeners.click;
  assert.equal(typeof listener, "function", `has click listener: ${node.textContent}`);
  const result = listener({ detail, preventDefault() {}, stopPropagation() {} });
  await settle();
  return Promise.resolve(result);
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
  mock.cookies = cookies;
  const active = { id: tabId, url: tab };
  if (!omitIncognito) active.incognito = incognito;
  mock.tabsQuery = async () => [active];
  mock.tabsGet = (id) =>
    id === tabId ? { ...active, active: true } : undefined;
  if (stores !== undefined) {
    mock.getAllCookieStoresImpl = async () => stores;
  }
  globalThis.chrome.tabs.sendMessage = async () => undefined;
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
    "banner-result": makeNode("p"),
    "auto-reject": Object.assign(makeNode("input"), {
      checked: false,
      disabled: true,
      indeterminate: false,
    }),
  };
  elements["read-page"] = Object.assign(makeNode("button"), { disabled: true });
  elements.reading = makeNode("div");
  elements["read-page"]._root = true;
  elements["find-pages"] = Object.assign(makeNode("button"), { disabled: true });
  elements["find-pages"]._root = true;
  elements.unblock = Object.assign(makeNode("button"), { disabled: true });
  elements.unblock._root = true;
  elements.reading._root = true;
  elements["show-saved"] = Object.assign(makeNode("button"), { disabled: true });
  elements["show-saved"]._root = true;
  elements.saved = makeNode("div");
  elements.saved._root = true;
  elements.header._root = true;
  elements.content._root = true;
  elements.status._root = true;
  elements["banner-result"]._root = true;
  elements["auto-reject"]._root = true;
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
      "If you refuse, we may delete cookies we don’t know, now and later. That could log you out of this site.",
    ],
    [
      "guest_id",
      "Social",
      "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site.",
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

test("step 5a fix 3 Cancel does nothing while an action runs", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const warning = section.querySelector(".warning");
  const confirm = buttonIn(warning, "Refuse anyway");
  const cancel = buttonIn(warning, "Cancel");
  const started = deferred();
  const release = deferred();
  mock.sendMessageImpl = async (message) => {
    if (message.type === "choose" && message.acknowledge === true) {
      started.resolve();
      await release.promise;
      return { ok: true };
    }
    return sendToWorker(message);
  };
  const running = startClick(confirm);
  await within(started.promise, "confirmed Refuse action starts");
  assert.equal(cancel.disabled, true, "Cancel disabled during action");
  const beforeCancel = mock.sentMessages.length;
  try {
    await within(click(cancel), "disabled Cancel returns");
    assert.equal(section.querySelector(".warning"), warning);
    assert.equal(mock.sentMessages.length, beforeCancel, "Cancel sends nothing");
  } finally {
    release.resolve();
  }
  await within(running, "confirmed Refuse action ends");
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
    hintIn(elements),
    /Could not check the cookies\. Try again\./
  );
  assert.doesNotMatch(hintIn(elements), /Open a normal web page/);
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
    hintIn(elements),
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
    hintIn(elements),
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
    hintIn(elements),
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

test("step 5a review D1 repeat mouse detail is ignored across renders", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("_ga", ".example.com"),
      baseCookie("_fbp", ".example.com"),
    ],
    setup: async () => {
      await storage.setSitePolicy(
        { storeId: "0", host: "www.example.com" },
        "analytics",
        "refuse",
        { acknowledge: true }
      );
      await storage.setSitePolicy(
        { storeId: "0", host: "www.example.com" },
        "advertising",
        "refuse",
        { acknowledge: true }
      );
    },
  });
  mock.sendMessageImpl = m => sendToWorker(m);
  const analytics = sectionFor(elements, "Analytics");
  await click(buttonIn(analytics, "Refuse"), 1);
  assert.deepEqual(mock.cookies.map(c => c.name), ["_fbp"]);
  assert.equal(byClass(sectionFor(elements, "Analytics"), "cookie").length, 0);
  const advertising = sectionFor(elements, "Advertising");
  const before = mock.sentMessages.length;
  await click(buttonIn(advertising, "Refuse"), 2);
  assert.equal(mock.sentMessages.length, before, "repeat detail sends nothing");
  assert.equal(
    mock.sentMessages.filter((message) => message.category === "advertising").length,
    0
  );

  for (const detail of [0, 1]) {
    const current = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
    });
    await click(buttonIn(sectionFor(current, "Analytics"), "Allow"), detail);
    assert.deepEqual(mock.sentMessages.map((message) => message.type), ["choose"]);
  }
});

test("step 5a review D2 detached Refuse anyway sends nothing", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const confirm = buttonIn(section.querySelector(".warning"), "Refuse anyway");
  await click(buttonIn(section.querySelector(".warning"), "Cancel"));
  const before = mock.sentMessages.length;
  await click(confirm);
  assert.equal(mock.sentMessages.length, before, "detached control is ignored");
  assert.equal(section.querySelector(".warning"), null);
});

test("step 5a review D3 box and buttons share one busy state", async () => {
  let elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: () => {
      mock.store.autoReject = true;
    },
  });
  const box = elements["auto-reject"];
  const saveStarted = deferred();
  const releaseSave = deferred();
  mock.setImpl = async (values) => {
    saveStarted.resolve();
    await releaseSave.promise;
    Object.assign(mock.store, values);
  };
  box.checked = false;
  const saving = box.listeners.change();
  await within(saveStarted.promise, "box save starts");
  const allow = buttonIn(sectionFor(elements, "Analytics"), "Allow");
  const before = mock.sentMessages.length;
  try {
    await within(click(allow), "Allow during box save");
    assert.equal(mock.sentMessages.length, before, "Allow waits for box");
    assert.equal(box.disabled, true);
  } finally {
    releaseSave.resolve();
  }
  await within(Promise.resolve(saving), "box save ends");
  await click(allow);
  assert.equal(elements.status.textContent, "Allowed.");

  elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: () => {
      mock.store.autoReject = true;
    },
  });
  const chooseStarted = deferred();
  const releaseChoose = deferred();
  mock.sendMessageImpl = async (message) => {
    if (message.type === "choose") {
      chooseStarted.resolve();
      await releaseChoose.promise;
      return { ok: true };
    }
    return { removed: 0, kept: 0, failed: 0 };
  };
  const secondBox = elements["auto-reject"];
  const secondAllow = buttonIn(sectionFor(elements, "Analytics"), "Allow");
  const running = startClick(secondAllow);
  await within(chooseStarted.promise, "Allow starts");
  assert.equal(secondBox.disabled, true, "box disabled during Allow");
  const beforeSets = mock.setCalls.length;
  secondBox.checked = false;
  try {
    await within(secondBox.listeners.change(), "box change during Allow");
    assert.equal(mock.setCalls.length, beforeSets, "box save is ignored");
  } finally {
    releaseChoose.resolve();
  }
  await within(running, "Allow ends");
  assert.equal(secondBox.disabled, false);
  assert.equal(elements.status.textContent, "Allowed.", "last action owns status");
});

test("step 5a review D4 save refresh detects every page field change", async () => {
  const cases = [
    {
      label: "tab",
      tab: { id: 2, url: "http://shop.example.com/page", incognito: false },
      stores: [{ id: "9", tabIds: [2] }],
    },
    {
      label: "store",
      tab: { id: 51, url: "http://shop.example.com/page", incognito: false },
      stores: [{ id: "8", tabIds: [51] }],
    },
    {
      label: "scheme",
      tab: { id: 51, url: "https://shop.example.com/page", incognito: false },
      stores: [{ id: "9", tabIds: [51] }],
    },
    {
      label: "host",
      tab: { id: 51, url: "http://other.example.com/page", incognito: false },
      stores: [{ id: "9", tabIds: [51] }],
    },
  ];
  for (const { label, tab, stores } of cases) {
    const elements = await loadPopup(shopOptions());
    mock.sendMessageImpl = (message) =>
      message.type === "choose"
        ? { ok: true }
        : { removed: 0, kept: 0, failed: 0 };
    mock.tabsQuery = async () => [tab];
    mock.getAllCookieStoresImpl = async () => stores;
    await click(buttonIn(sectionFor(elements, "Advertising"), "Allow"));
    assert.equal(
      hintIn(elements),
      "The page changed. Open The Platter again.",
      label
    );
    assert.equal(elements["site-label"].textContent, "—", label);
    assert.equal(elements.status.textContent, "Allowed.", label);
  }
});

test("step 5a review D5 known box recovers after transient reads", async () => {
  for (const failure of ["tab", "store", "state"]) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      setup: () => {
        mock.store.autoReject = true;
      },
    });
    const box = elements["auto-reject"];
    assert.equal(box.checked, true);
    assert.equal(box.disabled, false);
    mock.sendMessageImpl = () => ({ ok: true });
    if (failure === "tab") {
      mock.tabsQuery = async () => {
        throw new Error("tab failed");
      };
    } else if (failure === "store") {
      mock.getAllCookieStoresImpl = async () => {
        throw new Error("store failed");
      };
    } else {
      mock.getImpl = () => {
        throw new Error("state failed");
      };
    }
    await click(buttonIn(sectionFor(elements, "Analytics"), "Allow"));
    assert.equal(box.checked, true, failure);
    assert.equal(box.disabled, false, failure);
  }

  for (const failure of ["tab", "store", "state"]) {
    const setup = () => {
      if (failure === "tab") {
        mock.tabsQuery = async () => {
          throw new Error("tab failed");
        };
      } else if (failure === "store") {
        mock.getAllCookieStoresImpl = async () => {
          throw new Error("store failed");
        };
      } else {
        mock.getImpl = () => {
          throw new Error("state failed");
        };
      }
    };
    const elements = await loadPopup({ setup });
    assert.equal(elements["auto-reject"].disabled, true, failure);
  }
});

test("step 5a review D6 warnings use the exact text with and without cookies", async () => {
  const filled = [
    ["Functional", "intercom-id", "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site."],
    ["Analytics", "_ga", "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site."],
    ["Advertising", "_fbp", "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site."],
    ["Social", "VISITOR_INFO1_LIVE", "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site."],
    ["Unidentified", "madeUpName", "If you refuse, we may delete cookies we don’t know, now and later. That could log you out of this site."],
  ];
  for (const [label, name, text] of filled) {
    const elements = await loadPopup({
      cookies: [baseCookie(name, ".example.com")],
    });
    const section = sectionFor(elements, label);
    await click(buttonIn(section, "Refuse"));
    assert.equal(
      byClass(section.querySelector(".warning"), "warning-text")[0].textContent,
      text,
      `${label}: filled`
    );
  }

  const elements = await loadPopup();
  for (const label of ["Functional", "Analytics", "Advertising", "Social", "Unidentified"]) {
    const section = sectionFor(elements, label);
    await click(buttonIn(section, "Refuse"));
    const expected =
      label === "Unidentified"
        ? "If you refuse, we may delete cookies we don’t know, now and later. That could log you out of this site."
        : "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site.";
    assert.equal(
      byClass(section.querySelector(".warning"), "warning-text")[0].textContent,
      expected,
      `${label}: empty`
    );
  }
});

test("step 5a review D7 hint is the sole direct p.hint", async () => {
  for (const text of [
    "Could not check the cookies. Try again.",
    "Open a normal web page to inspect its cookies.",
  ]) {
    const elements = await loadPopup(
      text.startsWith("Could")
        ? {
            setup: () => {
              mock.tabsQuery = async () => {
                throw new Error("tab failed");
              };
            },
          }
        : { tab: "chrome://extensions/" }
    );
    assert.equal(elements.content.children.length, 1);
    const hint = elements.content.children[0];
    assert.equal(hint.tagName, "P");
    assert.equal(hint.className, "hint");
    assert.equal(hint.textContent, text);
    assert.equal(hint.children.length, 0);
  }
});

test("step 5a review D8 three quick clicks hold one save and one sweep", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: async () => {
      await storage.setSitePolicy(
        { storeId: "0", host: "www.example.com" },
        "analytics",
        "refuse",
        { acknowledge: true }
      );
    },
  });
  const started = deferred();
  const release = deferred();
  mock.sendMessageImpl = async (message) => {
    if (message.type === "choose") return { ok: true };
    started.resolve();
    await release.promise;
    return { removed: 1, kept: 0, failed: 0 };
  };
  const refuse = buttonIn(sectionFor(elements, "Analytics"), "Refuse");
  const running = startClick(refuse, 1);
  await within(started.promise, "sweep starts");
  const buttons = byTag(elements.content, "button");
  assert.ok(buttons.every((button) => button.disabled));
  try {
    await within(click(refuse, 1), "second click");
    await within(click(refuse, 1), "third click");
    assert.deepEqual(
      mock.sentMessages.map((message) => message.type),
      ["choose", "sweep"]
    );
  } finally {
    release.resolve();
  }
  await within(running, "sweep ends");
  assert.equal(elements.status.textContent, "Removed 1 cookie(s).");
  assert.ok(byTag(elements.content, "button").every((button) => !button.disabled));
});

test("step 5a review D9 actions can retry after save and sweep failures", async () => {
  let elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  const allow = buttonIn(sectionFor(elements, "Analytics"), "Allow");
  mock.sendMessageImpl = () => ({ ok: false });
  await click(allow);
  assert.equal(elements.status.textContent, "Could not save your choice. Try again.");
  const retryStarted = deferred();
  const releaseRetry = deferred();
  mock.sendMessageImpl = async () => {
    retryStarted.resolve();
    await releaseRetry.promise;
    return { ok: true };
  };
  const retrying = startClick(allow);
  await within(retryStarted.promise, "Allow retry starts");
  try {
    assert.equal(elements.status.textContent, "", "old save status cleared");
  } finally {
    releaseRetry.resolve();
  }
  await within(retrying, "Allow retry ends");

  elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: async () => {
      await storage.setSitePolicy(
        { storeId: "0", host: "www.example.com" },
        "analytics",
        "refuse",
        { acknowledge: true }
      );
    },
  });
  let section = sectionFor(elements, "Analytics");
  let refuse = buttonIn(section, "Refuse");
  let sweeps = 0;
  mock.sendMessageImpl = (message) => {
    if (message.type === "choose") return { ok: true };
    sweeps++;
    return sweeps === 1
      ? { removed: 0, kept: 0, failed: 0, error: true }
      : { removed: 0, kept: 0, failed: 0 };
  };
  await click(refuse);
  section = sectionFor(elements, "Analytics");
  refuse = buttonIn(section, "Refuse");
  await click(refuse);
  assert.equal(sweeps, 2);
  assert.equal(elements.status.textContent, "Nothing to remove now.");

  elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
  });
  section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  const confirm = buttonIn(section.querySelector(".warning"), "Refuse anyway");
  let confirmations = 0;
  mock.sendMessageImpl = (message) => {
    if (message.type === "choose" && message.acknowledge === true) {
      confirmations++;
      return confirmations === 1 ? { ok: false } : { ok: true };
    }
    return { removed: 0, kept: 0, failed: 0 };
  };
  await click(confirm);
  assert.equal(confirm.disabled, false, "Refuse anyway unlocks after failure");
  await click(confirm);
  assert.equal(confirmations, 2);
});

test("step 5a review D10 empty categories wait for confirmation and use every store key", async () => {
  for (const mixed of [false, true]) {
    const choices = {
      "www.example.com": { analytics: "refuse" },
      ".www.example.com": { analytics: mixed ? "allow" : "refuse" },
      ".example.com": { analytics: "refuse" },
    };
    const elements = await loadPopup({
      stores: [{ id: "8", tabIds: [1] }],
      setup: () => {
        mock.store.siteChoices = { "8": choices };
      },
    });
    const section = sectionFor(elements, "Analytics");
    assert.equal(byClass(section, "mixed").length, mixed ? 1 : 0);
    assert.equal(
      buttonIn(section, "Refuse").className.includes("on"),
      mixed ? false : true
    );
    const beforeSets = mock.setCalls.length;
    const beforeSent = mock.sentMessages.length;
    await click(buttonIn(section, "Refuse"));
    assert.equal(mock.setCalls.length, beforeSets);
    assert.equal(
      mock.sentMessages.filter((message) => message.type === "sweep").length,
      0
    );
    assert.equal(mock.sentMessages.length, beforeSent + 1);
    assert.equal(mock.sentMessages.at(-1).storeId, "8");
  }
});

test("step 5a review D11 worker extras stay out and kept is safe", async () => {
  const extra = "<b>invented-extra-text</b>";
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  mock.sendMessageImpl = (message) =>
    message.type === "choose"
      ? { ok: true, extra }
      : { removed: 0, kept: 0, failed: 0, extra };
  await click(buttonIn(sectionFor(elements, "Analytics"), "Allow"));
  for (const root of [elements.content, elements.status, elements.header]) {
    assert.equal(
      [root.textContent, ...walk(root).map((node) => node.textContent)]
        .join(" ")
        .includes(extra),
      false
    );
  }

  const unclear = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: () => {
      mock.sendMessageImpl = () => ({ ok: false, extra });
    },
  });
  await click(buttonIn(sectionFor(unclear, "Analytics"), "Allow"));
  assert.equal(
    unclear.status.textContent,
    "Could not save your choice. Try again."
  );
  assert.equal(unclear.status.textContent.includes(extra), false);

  for (const kept of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(
      await sweepStatus({ removed: 0, kept, failed: 0 }),
      "Could not check the cookies. Try again.",
      String(kept)
    );
  }
});

test("step 5a review D12 category counts are real and buttons are explicit", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("_ga", ".example.com"),
      baseCookie("_gid", ".example.com"),
    ],
  });
  assert.equal(
    byClass(sectionFor(elements, "Analytics"), "count")[0].textContent,
    " (2)"
  );
  for (const button of byTag(elements.content, "button")) {
    assert.equal(button.getAttribute("type"), "button", button.textContent);
  }
});

test("step 5b an unknown auto-reject box shows neither on nor off", async () => {
  let elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
    setup: () => {
      mock.store.autoReject = true;
    },
  });
  assert.equal(elements["auto-reject"].indeterminate, false);
  assert.equal(elements["auto-reject"].disabled, false);

  for (const options of [
    { incognito: true },
    { tab: "chrome://extensions/" },
    { tab: null },
    {
      setup: () => {
        mock.getImpl = () => {
          throw new Error("state failed");
        };
      },
    },
  ]) {
    elements = await loadPopup(options);
    assert.equal(elements["auto-reject"].indeterminate, true, JSON.stringify(options));
    assert.equal(elements["auto-reject"].disabled, true, JSON.stringify(options));
  }
});

test("step 5a part 1 auto-reject stays blocked until its save settles", async () => {
  for (const [saved, attempted, succeeds] of [
    [true, false, true],
    [false, true, true],
    [true, false, false],
    [false, true, false],
  ]) {
    const elements = await loadPopup({
      setup: () => {
        mock.store.autoReject = saved;
      },
    });
    const box = elements["auto-reject"];
    const started = deferred();
    const release = deferred();
    mock.setImpl = async () => {
      started.resolve();
      await release.promise;
      if (!succeeds) throw new Error("write failed");
      mock.store.autoReject = attempted;
    };
    box.checked = attempted;
    const saving = box.listeners.change();
    await within(started.promise, `${saved} -> ${attempted}: save starts`);
    assert.equal(box.disabled, true, `${saved} -> ${attempted}: blocked`);

    box.checked = saved;
    const ignored = box.listeners.change();
    await within(Promise.resolve(ignored), "blocked second change");
    assert.equal(mock.setCalls.length, 1, "second change does nothing");

    try {
      release.resolve();
    } finally {
      await within(Promise.resolve(saving), "save settles");
    }
    assert.equal(box.disabled, false, `${saved} -> ${attempted}: enabled`);
    assert.equal(
      box.checked,
      succeeds ? attempted : saved,
      `${saved} -> ${attempted}: displayed value`
    );
    assert.equal(
      elements.status.textContent,
      succeeds
        ? attempted
          ? "Auto-reject on (reload pages)."
          : "Auto-reject off."
        : "Could not save your choice. Try again."
    );
  }
});

test("step 5a part 2 Allow, Refuse and Refuse anyway run alone", async () => {
  for (const action of ["Allow", "Refuse", "Refuse anyway"]) {
    const elements = await loadPopup({
      cookies: [
        baseCookie(action === "Allow" ? "_ga" : "madeUpName", ".example.com"),
      ],
      setup: () => {
        mock.sendMessageImpl = (msg) =>
          msg.type === "choose"
            ? sendToWorker(msg)
            : { removed: 0, kept: 0, failed: 0 };
      },
    });
    let section =
      sectionFor(elements, action === "Allow" ? "Analytics" : "Unidentified");
    let button = buttonIn(section, action === "Allow" ? "Allow" : "Refuse");
    if (action === "Refuse anyway") {
      await click(button);
      button = buttonIn(section.querySelector(".warning"), "Refuse anyway");
    }
    const beforeMessages = mock.sentMessages.length;

    const started = deferred();
    const release = deferred();
    const original = mock.sendMessageImpl;
    mock.sendMessageImpl = async (msg) => {
      started.resolve();
      await release.promise;
      return original(msg);
    };
    elements.status.textContent = "old status";
    const running = startClick(button);
    await within(started.promise, `${action}: starts`);
    assert.equal(elements.status.textContent, "", `${action}: old status cleared`);
    const buttons = byTag(elements.content, "button");
    assert.ok(buttons.length > 1, `${action}: buttons found`);
    assert.ok(buttons.every((item) => item.disabled), `${action}: all disabled`);
    const second = startClick(button);
    await within(second, `${action}: duplicate returns`);
    assert.equal(
      mock.sentMessages.length,
      beforeMessages + 1,
      `${action}: one action only`
    );
    try {
      release.resolve();
    } finally {
      await within(running, `${action}: finishes`);
    }
    const after = byTag(elements.content, "button");
    assert.ok(after.every((item) => !item.disabled), `${action}: enabled again`);
  }
});

test("step 5a part 2 buttons recover after save and message errors", async () => {
  for (const failure of ["save", "message"]) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      setup: () => {
        mock.sendMessageImpl = () =>
          failure === "message"
            ? Promise.reject(new Error("message rejected"))
            : { ok: true };
      },
    });
    const section = sectionFor(elements, "Analytics");
    if (failure === "save") {
      mock.sendMessageImpl = () => ({ ok: false });
    }
    await click(buttonIn(section, "Allow"));
    assert.ok(
      byTag(elements.content, "button").every((button) => !button.disabled),
      failure
    );
  }
});

test("step 5a part 2 status persists and the next action clears it", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  const section = sectionFor(elements, "Analytics");
  await click(buttonIn(section, "Allow"));
  assert.equal(elements.status.textContent, "Allowed.");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(elements.status.textContent, "Allowed.", "no short timer");
  const next = sectionFor(elements, "Analytics");
  const started = deferred();
  const release = deferred();
  mock.sendMessageImpl = async () => {
    started.resolve();
    await release.promise;
    return { ok: true };
  };
  const running = startClick(buttonIn(next, "Refuse"));
  await within(started.promise, "next action");
  try {
    assert.equal(elements.status.textContent, "", "next action clears status");
  } finally {
    release.resolve();
  }
  await within(running, "next action settles");
  assert.ok(
    byTag(elements.content, "button").every((button) => !button.disabled)
  );
});

test("step 5a part 4 scope lines are literal and distinguish same-name cookies", async () => {
  const counter = { reads: 0 };
  const key = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  const cookies = [
    countedCookie("_ga", "www.example.com", counter),
    countedCookie("_ga", ".example.com", counter),
    countedCookie("_ga", ".example.com", counter),
  ];
  Object.assign(cookies[0], { hostOnly: true, path: "/account" });
  Object.assign(cookies[1], { hostOnly: false });
  Object.assign(cookies[2], { hostOnly: false, partitionKey: key });
  const elements = await loadPopup({ cookies });
  const section = sectionFor(elements, "Analytics");
  const rows = byClass(section, "cookie");
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((row) => {
      assert.equal(row.children[0].className, "name");
      assert.equal(row.children[1].className, "scope");
      return row.children[1].textContent;
    }),
    [
      "Only on www.example.com, only under /account",
      "Shared across example.com",
      "Shared across example.com · kept separately by the browser",
    ]
  );
  for (const line of byClass(section, "scope")) {
    assert.equal(line.children.length, 0);
  }
  assert.equal(counter.reads, 0);
});

test("step 5b five faults name guesses are labelled as guesses", async () => {
  const elements = await loadPopup({
    cookies: [
      baseCookie("twitter_theme", ".example.com"),
      baseCookie("_ga", ".example.com"),
    ],
  });
  const social = sectionFor(elements, "Social");
  const guessed = byClass(social, "cookie")[0];
  assert.match(
    byClass(guessed, "desc")[0].textContent,
    /^Our guess from the name: /
  );
  assert.equal(
    byClass(guessed, "owner")[0].textContent,
    "🏢 Maybe X Corp."
  );
  const analytics = sectionFor(elements, "Analytics");
  const exact = byClass(analytics, "cookie")[0];
  assert.doesNotMatch(byClass(exact, "desc")[0].textContent, /guess/i);
  assert.doesNotMatch(byClass(exact, "owner")[0].textContent, /Maybe/i);
});

test("step 5a part 5 empty categories keep safe controls", async () => {
  let elements = await loadPopup();
  assert.equal(
    hintText(elements),
    "No cookies found for this site. 🎉"
  );
  assert.equal(
    byClass(elements.content, "empty-note")[0].textContent,
    "No cookies in these categories now. You can still choose:"
  );
  const expected = [
    "Functional",
    "Analytics",
    "Advertising",
    "Social",
    "Unidentified",
  ];
  const empty = byClass(elements.content, "category");
  assert.equal(empty.length, expected.length);
  for (const label of expected) {
    const section = sectionFor(elements, label);
    assert.ok(section, label);
    assert.equal(byClass(section, "count")[0].textContent, " (0)");
    assert.equal(byClass(section, "category-blurb").length, 0);
    assert.equal(byClass(section, "kept-note").length, 0);
    assert.equal(byClass(section, "cookie").length, 0);
    assert.deepEqual(
      byTag(section, "button").map((button) => button.textContent),
      ["Allow", "Refuse"]
    );
  }
  assert.equal(sectionFor(elements, "Necessary"), undefined);

  elements = await loadPopup({
    cookies: [baseCookie("_ga", ".example.com")],
  });
  assert.equal(
    byClass(elements.content, "empty-note").length,
    1,
    "note after the filled category"
  );
  assert.deepEqual(
    byClass(sectionFor(elements, "Functional"), "cookie"),
    []
  );

  elements = await loadPopup({
    setup: () => {
      mock.store.siteChoices = {
        "0": {
          "www.example.com": { analytics: "allow" },
          ".example.com": { analytics: "refuse" },
        },
      };
    },
  });
  const mixed = sectionFor(elements, "Analytics");
  assert.equal(byClass(mixed, "mixed")[0].textContent, "Mixed");
  assert.equal(buttonIn(mixed, "Allow").className.includes("on"), false);
  assert.equal(buttonIn(mixed, "Refuse").className.includes("on"), false);

  for (const choice of ["Allow", "Refuse"]) {
    elements = await loadPopup();
    const category = sectionFor(elements, "Advertising");
    await click(buttonIn(category, choice));
    assert.equal(mock.sentMessages.length >= 1, true, choice);
    assert.equal(mock.sentMessages[0].category, "advertising");
    assert.equal(
      mock.sentMessages[0].decision,
      choice.toLowerCase()
    );
    if (choice === "Refuse") {
      assert.ok(category.querySelector(".warning"));
    }
  }
});

test("step 5a part 5 hint pages have no empty-category controls", async () => {
  const elements = await loadPopup({ tab: "chrome://extensions/" });
  assert.equal(
    hintIn(elements),
    "Open a normal web page to inspect its cookies."
  );
  assert.equal(byClass(elements.content, "empty-note").length, 0);
  assert.equal(byClass(elements.content, "category").length, 0);
});

test("step 5a part 7 Refuse again after acknowledgement warns only once", async () => {
  const elements = await loadPopup({
    cookies: [baseCookie("madeUpName", ".example.com")],
    setup: () => {
      mock.sendMessageImpl = (msg) => sendToWorker(msg);
    },
  });
  let section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  await click(buttonIn(section.querySelector(".warning"), "Refuse anyway"));
  section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Refuse"));
  assert.equal(section.querySelector(".warning"), null);
  assert.equal(
    mock.sentMessages.filter(
      (message) =>
        message.type === "choose" &&
        message.category === "unknown" &&
        message.decision === "refuse"
    ).length,
    3
  );
  assert.equal(
    mock.sentMessages.filter((message) => message.type === "sweep").length,
    2
  );
});

test("step 5a part 7 cookie and page text stays literal", async () => {
  const names = [
    "<img src=x onerror=alert(1)>",
    "\"quoted\" &amp",
    "x".repeat(400),
    "__proto__",
    "constructor",
  ];
  const elements = await loadPopup({
    cookies: names.map((name) => baseCookie(name, ".example.com")),
  });
  const shown = byClass(elements.content, "name");
  assert.deepEqual(shown.map((node) => node.textContent).sort(), names.sort());
  assert.ok(shown.every((node) => node.children.length === 0));

  mock.sendMessageImpl = () => ({
    ok: true,
    needsWarning: true,
    error: "page-changed",
    extra: "<script>invented()</script>",
  });
  const section = sectionFor(elements, "Unidentified");
  await click(buttonIn(section, "Allow"));
  assert.equal(hintIn(elements), "The page changed. Open The Platter again.");
  assert.equal(
    walk(elements.content).some(
      (node) => node.textContent.includes("<script>invented()</script>")
    ),
    false
  );
});

test("step 5a part 7 popup excludes uncovered own keys and other stores", async () => {
  const key = {
    topLevelSite: "https://www.example.com",
    hasCrossSiteAncestor: false,
  };
  const kept = baseCookie("_ga", ".example.com", { partitionKey: key });
  const uncovered = baseCookie("_gid", "other.test", {
    hostOnly: true,
    partitionKey: key,
  });
  const wrongStore = baseCookie("_gat", ".example.com", { storeId: "1" });
  const elements = await loadPopup({
    cookies: [kept, uncovered, wrongStore],
    setup: () => {
      mock.getAllImpl = () => mock.cookies.slice();
    },
  });
  assert.deepEqual(
    byClass(elements.content, "name").map((node) => node.textContent),
    ["_ga"]
  );
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
  ]);
});

test("step 5a part 7 tabs without addresses keep the normal-page text", async () => {
  for (const tab of ["", null]) {
    const elements = await loadPopup({ tab });
    assert.equal(
      hintIn(elements),
      "Open a normal web page to inspect its cookies."
    );
    assert.equal(elements["auto-reject"].disabled, true);
    assert.equal(mock.cookieGetAllCalls.length, 0);
  }
});

test("step 5a part 7 odd save answers use the approved text", async () => {
  const checkText =
    "Could not check if your choice was saved. Open The Platter again.";
  const saveText = "Could not save your choice. Try again.";
  for (const [reply, expected] of [
    [{ ok: true, error: null }, checkText],
    [{ ok: true, needsWarning: false }, checkText],
    [{ ok: false, needsWarning: true, error: "denied" }, checkText],
    [{ ok: false, needsWarning: false }, checkText],
    [{ ok: false }, saveText],
  ]) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      setup: () => {
        mock.sendMessageImpl = () => reply;
      },
    });
    await click(buttonIn(sectionFor(elements, "Analytics"), "Allow"));
    assert.equal(elements.status.textContent, expected, JSON.stringify(reply));
  }
});

test("step 5a part 7 sweep counts require safe own fields", async () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  assert.equal(
    await sweepStatus({ removed: maximum, kept: 0, failed: 0 }),
    `Removed ${maximum} cookie(s).`
  );
  assert.equal(
    await sweepStatus({ removed: maximum + 1, kept: 0, failed: 0 }),
    "Could not check the cookies. Try again."
  );
  assert.equal(
    await sweepStatus(
      Object.assign(Object.create({ removed: 1 }), { kept: 0, failed: 0 })
    ),
    "Could not check the cookies. Try again."
  );
  assert.equal(
    await sweepStatus({ removed: 0, failed: 0 }),
    "Could not check the cookies. Try again."
  );
  for (const pageChanged of [false, 1, "true"]) {
    assert.equal(
      await sweepStatus({
        removed: 1,
        kept: 0,
        failed: 0,
        pageChanged,
      }),
      "Removed 1 cookie(s)."
    );
  }
  assert.equal(
    await sweepStatus({ removed: 2, kept: 1, failed: 3 }),
    "Removed 2 cookie(s). Could not remove 3 cookie(s)."
  );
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
      hintIn(elements),
      /The Platter does not work in private windows yet\./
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
      hintIn(elements),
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
  const privateText = "The Platter does not work in private windows yet.";
  const errorText = "Could not check the cookies. Try again.";
  const cases = [
    {
      label: "incognito true",
      options: { incognito: true },
      text: privateText,
      storeCalls: 0,
    },
    {
      label: "missing incognito",
      options: { omitIncognito: true },
      text: privateText,
      storeCalls: 0,
    },
    {
      label: "incognito null",
      options: { incognito: null },
      text: privateText,
      storeCalls: 0,
    },
    {
      label: "incognito 0",
      options: { incognito: 0 },
      text: privateText,
      storeCalls: 0,
    },
    {
      label: "no tab",
      options: {
        setup: () => {
          mock.tabsQuery = async () => [];
        },
      },
      text: errorText,
      storeCalls: 0,
    },
    {
      label: "no store",
      options: { stores: [] },
      text: errorText,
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
      text: errorText,
      storeCalls: 1,
    },
    {
      label: "store without an id",
      options: { stores: [{ id: "", tabIds: [1] }] },
      text: errorText,
      storeCalls: 1,
    },
    {
      label: "store with a numeric id",
      options: { stores: [{ id: 8, tabIds: [1] }] },
      text: errorText,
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
      text: errorText,
      storeCalls: 1,
    },
  ];
  for (const { label, options, text, storeCalls } of cases) {
    const elements = await loadPopup({
      cookies: [baseCookie("_ga", ".example.com")],
      ...options,
    });
    assert.equal(hintIn(elements), text, `${label}: exact hint`);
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
    hintIn(elements),
    "The page changed. Open The Platter again."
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
    hintIn(elements),
    "Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open The Platter again."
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
      "Could not check if your choice was saved. Open The Platter again.",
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
    "Could not check if your choice was saved. Open The Platter again."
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
    "Could not check if your choice was saved. Open The Platter again.";
  const saveText = "Could not save your choice. Try again.";
  const pageChangedText = "The page changed. Open The Platter again.";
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
          hintIn(elements),
          pageChangedText,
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
        hintIn(elements),
        "The page changed. Open The Platter again.",
        `${action}: refresh reports the new page`
      );
      assert.equal(elements["site-label"].textContent, "—", action);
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
      hintIn(elements),
      "The page changed. Open The Platter again.",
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
    hintIn(elements),
    "Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open The Platter again."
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

test("step 4a2 round 1 group F the page-changed hint stays without a status timer", async () => {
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
    assert.equal(timers.length, 0);
    section = sectionFor(elements, "Advertising");
    assert.ok(section);
    await click(buttonIn(section, "Refuse"));
    assert.equal(chooseCount, 2);
    const hintText =
      "Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open The Platter again.";
    assert.equal(hintIn(elements), hintText);
    await settle();
    assert.equal(elements.status.textContent, "");
    assert.equal(hintIn(elements), hintText);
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
  assert.ok(section);
  assert.equal(byClass(section, "count")[0].textContent, " (0)");
  assert.equal(byClass(section, "cookie").length, 0);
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
  assert.match(
    hintIn(elements),
    /The page changed, so the cookies already there were not cleaned up/
  );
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

test("step 5a round 2: a known box becomes unavailable on private and non-web pages", async () => {
  for (const [url, incognito] of [["https://www.example.com/", true], ["chrome://extensions/", false]]) {
    const e = await loadPopup();
    assert.equal(e["auto-reject"].disabled, false);
    mock.tabsQuery = async () => [{ id: 1, incognito, url }];
    mock.sendMessageImpl = () => ({ ok: true });
    await click(buttonIn(sectionFor(e,"Analytics"),"Allow"));
    assert.equal(e["auto-reject"].disabled, true);
    assert.equal(mock.cookieGetAllCalls.length, 1);
  }
});

test("step 5a round 2: failed reread preserves off and shows one exact hint", async () => {
  for (const failure of ["tabsQuery", "getAllCookieStoresImpl", "getImpl", "getAllImpl"]) {
    const e = await loadPopup({setup:()=>{ mock.store.autoReject=false; }});
    mock.sendMessageImpl = () => ({ok:true});
    mock[failure] = async () => { throw Error("unavailable"); };
    await click(buttonIn(sectionFor(e,"Analytics"),"Allow"));
    assert.equal(e["auto-reject"].disabled,false);
    assert.equal(e["auto-reject"].checked,false);
    assert.equal(hintIn(e),"Could not check the cookies. Try again.");
  }
});

test("step 5a round 2: box save clears old status immediately", async () => {
  const e=await loadPopup();
  await click(buttonIn(sectionFor(e,"Functional"),"Allow"));
  assert.equal(e.status.textContent,"Allowed.");
  const gate=deferred();
  mock.setImpl=async obj=>{ await gate.promise; Object.assign(mock.store,obj); };
  const b=e["auto-reject"];
  b.checked=false;
  const saving=b.listeners.change();
  try {
    assert.equal(e.status.textContent,"");
    assert.ok(byTag(e.content,"button").every(n=>n.disabled));
  } finally {
    gate.resolve();
    await within(saving,"save finishes");
  }
  assert.equal(e.status.textContent,"Auto-reject off.");
});

test("step 5a round 2: hold a confirmed sweep through settlement and check final messages", async () => {
  const e=await loadPopup();
  const section=sectionFor(e,"Unidentified");
  await click(buttonIn(section,"Refuse"));
  const confirm=buttonIn(section,"Refuse anyway");
  const started=deferred(), gate=deferred();
  mock.sendMessageImpl=async msg=>{
    if(msg.type==="choose") return {ok:true};
    started.resolve();
    await gate.promise;
    return {removed:0,kept:0,failed:0};
  };
  const running=startClick(confirm);
  try {
    await within(started.promise,"sweep begins");
    assert.equal(e["auto-reject"].disabled,true);
    assert.ok(byTag(e.content,"button").every(n=>n.disabled));
    await within(click(confirm),"repeat while held");
  } finally {
    gate.resolve();
    await within(running,"sweep finishes");
  }
  assert.deepEqual(mock.sentMessages.map(m=>m.type),["choose","choose","sweep"]);
  assert.equal(e["auto-reject"].disabled,false);
  assert.equal(e.status.textContent,"Nothing to remove now.");
});

test("step 5a round 2: extra worker fields stay out of every surface after page change or sweep", async () => {
  const extra="<b>invented-extra-text</b>";
  for (const stop of [true,false]) {
    const e=await loadPopup();
    mock.sendMessageImpl=m=>m.type==="choose"
      ? stop ? {ok:false,error:"page-changed",extra} : {ok:true}
      : {removed:1,kept:0,failed:0,extra};
    await click(buttonIn(sectionFor(e,"Advertising"),"Refuse"));
    for (const root of [e.content,e.status,e.header]) {
      assert.ok([root,...walk(root)].every(n=>!n.textContent.includes(extra)));
    }
    assert.equal(e.status.textContent,stop?"":"Removed 1 cookie(s).");
    if(stop) assert.equal(hintIn(e),"The page changed. Open The Platter again.");
  }
});

test("step 5a round 2: acknowledged Refuse refresh keeps the action page", async () => {
  const e=await loadPopup();
  mock.sendMessageImpl=m=>m.type==="choose"?{ok:true}:{removed:1,kept:0,failed:0};
  mock.tabsQuery=async()=>[{id:1,incognito:false,url:"https://other.test/"}];
  await click(buttonIn(sectionFor(e,"Analytics"),"Refuse"));
  assert.deepEqual(mock.sentMessages.map(m=>m.type),["choose","sweep"]);
  assert.equal(hintIn(e),"The page changed. Open The Platter again.");
  assert.equal(e.status.textContent,"Removed 1 cookie(s).");
  assert.equal(e["site-label"].textContent,"—");
});

test("step 5a round 2: hold initial listing and reject a disabled control while idle", async () => {
  const gate=deferred();
  let e;
  try {
    e=await loadPopup({setup:()=>{mock.getAllImpl=()=>gate.promise;}});
    assert.equal(e["auto-reject"].disabled,true);
  } finally {
    gate.resolve([]);
    await settle();
  }
  assert.equal(e["auto-reject"].disabled,false);
  const a=buttonIn(sectionFor(e,"Analytics"),"Allow");
  a.disabled=true;
  await click(a);
  assert.equal(mock.sentMessages.length,0);
});

test("step 5a round 2: agreeing Allow on empty Analytics in store 8", async () => {
  const e=await loadPopup({
    stores:[{id:"8",tabIds:[1]}],
    setup:()=>{mock.store.siteChoices=siteChoiceStore("www.example.com",{analytics:"allow"},"8");}
  });
  const s=sectionFor(e,"Analytics");
  assert.equal(buttonIn(s,"Allow").className,"on");
  assert.equal(buttonIn(s,"Refuse").className,"");
  assert.equal(s.querySelector(".mixed"),null);
});

test("show the actual guessed description for analytics too", async()=>{
   const e=await loadPopup({cookies:[baseCookie("cheap_shipping",".example.com")]});
   const row=byClass(sectionFor(e,"Analytics"),"cookie")[0];
   assert.equal(byClass(row,"desc")[0].textContent,"Our guess from the name: It may study how people use the site.");
});

test("step 6a each cookie shows what it does, who it is from and how long it stays", async () => {
  const soon = baseCookie("_ga", ".example.com", { session: false, expirationDate: Date.now() / 1000 + 10 * 86400 });
  const odd = baseCookie("madeUpName", ".example.com", { session: true });
  for (const made of [soon, odd]) {
    Object.defineProperty(made, "value", {
      enumerable: true,
      get() {
        throw new Error("cookie value must not be read");
      },
    });
  }
  const elements = await loadPopup({ cookies: [soon, odd] });
  const analytics = sectionFor(elements, "Analytics");
  const known = byClass(analytics, "cookie")[0];
  assert.deepEqual(known.children.map((line) => line.className), ["name", "scope", "desc", "owner", "stays"]);
  assert.match(byClass(known, "desc")[0].textContent, /^Google Analytics — recognises your browser/);
  assert.equal(byClass(known, "owner")[0].textContent, "🏢 Google LLC");
  assert.match(byClass(known, "stays")[0].textContent, /^Stays until .* \(about 10 days\), unless/);
  assert.match(byClass(analytics, "category-blurb")[0].textContent, /come back\. If you refuse: the site may count you/);
  const unknown = byClass(sectionFor(elements, "Unidentified"), "cookie")[0];
  assert.deepEqual(unknown.children.map((line) => line.className), ["name", "scope", "desc", "stays"]);
  assert.equal(byClass(unknown, "desc")[0].textContent, "We don’t know what this does. It stays unless you refuse it.");
  assert.match(byClass(unknown, "stays")[0].textContent, /^Stays until you close the browser, or longer/);
});

// ── Step 8a: read this page ─────────────────────────────────────────────────
const PAGE_URL = "https://www.example.com/page";
const READING = {
  ok: true,
  url: PAGE_URL,
  title: "Privacy <b>policy</b>",
  lang: "en",
  hiddenText: false,
  gaps: false,
  blocks: [
    { kind: "heading", text: "Privacy policy" },
    { kind: "paragraph", text: "We share your personal data with <i>partners</i> and with the police." },
    { kind: "paragraph", text: "We do not sell your personal data, and you can read more about this below." },
  ],
};

async function loadReader(reply, options = {}) {
  const sent = [];
  const elements = await loadPopup({ tab: PAGE_URL, ...options });
  globalThis.chrome.tabs.sendMessage = async (...args) => {
    sent.push(args);
    return typeof reply === "function" ? reply() : reply;
  };
  return { elements, sent };
}
test("step 6c Unblock sends one exact message and says what happened", async () => {
  const hid = "We hid what covered the page. Reload the page to bring it back. If it asked about cookies, it has no answer from this button.";
  for (const [reply, text] of [
    [{ url: PAGE_URL, hidden: 2, scroll: true }, hid],
    [{ url: PAGE_URL, hidden: 1, scroll: false }, hid],
    [{ url: PAGE_URL, hidden: 0, scroll: true }, "The page can scroll again. Reload the page to undo this."],
    [{ url: PAGE_URL, hidden: 0, scroll: false }, "We found nothing that we can safely hide."],
    [{ url: PAGE_URL + "2", hidden: 1, scroll: false }, "The page changed. Open The Platter again."],
    [undefined, "Could not read this page. Reload it and try again."],
  ]) {
    const { elements, sent } = await loadReader(reply);
    assert.equal(elements.unblock.disabled, false);
    assert.equal(sent.length, 0, "nothing before the click");
    await click(elements.unblock);
    assert.deepEqual(sent, [[1, { type: "unblock", url: PAGE_URL }, { frameId: 0 }]]);
    assert.deepEqual(readingText(elements), [text]);
    assert.equal(mock.sentMessages.length, 0, "the worker is not asked");
  }
  const closed = await loadPopup({ tab: "chrome://settings" });
  assert.equal(closed.unblock.disabled, true);
});

test("step 11c the popup asks every frame once and shows only an exact banner result", async () => {
  const rejected =
    "Since this page loaded, we pressed the reject button of a cookie banner.";
  const hidden =
    "Since this page loaded, we hid something that looked like a cookie banner. We pressed no button in it.";
  for (const [reply, text] of [
    [{ banner: "rejected" }, rejected],
    [{ banner: "hidden" }, hidden],
    [undefined, ""],
    [{ banner: "unknown" }, ""],
    [{ banner: "rejected", extra: true }, ""],
    [new Error("no response"), ""],
  ]) {
    const sent = [];
    const elements = await loadPopup({
      setup: async () => {
        globalThis.chrome.tabs.sendMessage = async (...args) => {
          sent.push(args);
          if (reply instanceof Error) throw reply;
          return reply;
        };
      },
    });
    assert.deepEqual(sent, [[1, { type: "banner-result" }]]);
    assert.equal(elements["banner-result"].textContent, text);
  }

  let answer;
  const pending = new Promise((resolve) => {
    answer = resolve;
  });
  const elements = await loadPopup({
    setup: async () => {
      globalThis.chrome.tabs.sendMessage = () => pending;
    },
  });
  mock.tabUpdated(1, { status: "loading" });
  answer({ banner: "rejected" });
  await settle();
  assert.equal(elements["banner-result"].textContent, "");
});

const ABOUT = "Simple rules sorted the sentences of this page. “Sounds like” is a guess about a sentence, not a fact about the company. “Not clear” means that the rules found no simple answer; it is not a warning. Open a topic to read the sentences. Explaining a page saves and sends nothing.";
const LEGAL = "The rules can miss or misread things. This is not legal advice.";
const NOT_FOUND = "We could not find a sentence about these. The page may still say something, in other words or in a menu, pop-up or picture.";
const readingText = (elements) => walk(elements.reading).map((node) => node.textContent).filter(Boolean);

test("step 8a nothing is read before the click, then one exact message is sent", async () => {
  const { elements, sent } = await loadReader(READING);
  assert.equal(elements["read-page"].disabled, false);
  assert.deepEqual(sent, []);
  const writes = mock.setCalls.length;
  await click(elements["read-page"]);
  assert.deepEqual(sent, [[1, { type: "read-page", url: PAGE_URL }, { frameId: 0 }]]);
  assert.equal(mock.setCalls.length, writes, "nothing saved");
  assert.deepEqual(readingText(elements), [
    "Privacy <b>policy</b>",
    ABOUT,
    "In short",
    "Sounds like yes: sharing data.",
    "Not clear: selling data.",
    "Data about you",
    "Sharing data: sounds like yes",
    "Other companies or people get data about you.",
    "This one sounds like yes:",
    "We share your personal data with <i>partners</i> and with the police.",
    "Selling data: not clear",
    "Someone pays to get data about you.",
    "This one sounds like no, but with a limit:",
    "We do not sell your personal data, and you can read more about this below.",
    "Not found",
    "Collecting data, Ads, Training AI, Where you are, Health, Face, voice or fingerprints, Children, Other countries, How long they keep it, Using cookies, Cookies for ads, Cookies that measure, Cookies from other companies, Seeing your data, Deleting your data, Correcting your data, Saying no, Consent, Complaining, Agreeing without a click, Changes to this text. " + NOT_FOUND,
    "This site’s cookies",
    "We see no cookies of this site now, so there is nothing to compare.",
    "Follow", FOLLOW_ASK, PAGE_URL, "Follow",
    LEGAL,
  ]);
  assert.equal(byTag(elements.reading, "blockquote").length, 2);
  await click(elements["read-page"], 2);
  assert.equal(sent.length, 1, "a double click reads once");
});

test("step 8a each failed answer has its own text", async () => {
  const error = "Could not read this page. Reload it and try again.";
  const hidden = "Some text on this page is hidden, so we did not read it. If parts of the page are closed, open them and try again.";
  for (const [reply, text] of [
    [undefined, error],
    [() => { throw new Error("no receiver"); }, error],
    [{ ok: false, reason: "empty" }, "We found almost no text on this page."],
    [{ ok: false, reason: "hidden" }, hidden],
    [{ ok: false, reason: "too-long" }, "This page is too long for us to read."],
    [{ ...READING, url: PAGE_URL + "2" }, "The page changed. Open The Platter again."],
  ]) {
    const { elements } = await loadReader(reply);
    await click(elements["read-page"]);
    assert.deepEqual(readingText(elements), [text]);
    assert.equal(elements["read-page"].disabled, false, "can try again");
  }
  const { elements } = await loadReader({ ...READING, hiddenText: true });
  await click(elements["read-page"]);
  assert.ok(readingText(elements).includes(hidden));
});

test("step 8a a page that changes before or during the read shows no result", async () => {
  const changed = ["The page changed. Open The Platter again."];
  const tab = { id: 1, url: PAGE_URL, incognito: false };
  for (const other of [
    { ...tab, id: 2 },
    { ...tab, url: "https://other.example/page" },
    { ...tab, url: "http://www.example.com/page" },
    { ...tab, url: PAGE_URL + "/other" },
    { ...tab, incognito: true },
    { ...tab, incognito: undefined },
  ]) {
    const { elements, sent } = await loadReader(READING);
    mock.tabsQuery = async () => [other];
    await click(elements["read-page"]);
    assert.deepEqual(readingText(elements), changed);
    assert.equal(sent.length, 0, "no message");
  }
  for (const after of [{ ...tab, url: PAGE_URL + "#part" }, { ...tab, id: 2 }]) {
    const { elements } = await loadReader(() => {
      mock.tabsQuery = async () => [after];
      return READING;
    });
    await click(elements["read-page"]);
    assert.deepEqual(readingText(elements), changed);
  }
});

test("step 8a the button is off without a normal page and while another action runs", async () => {
  for (const options of [{ incognito: true }, { omitIncognito: true }, { tab: "chrome://settings/" }]) {
    const { elements, sent } = await loadReader(READING, options);
    assert.equal(elements["read-page"].disabled, true);
    await click(elements["read-page"]);
    assert.equal(sent.length, 0);
  }
  const held = deferred();
  const { elements } = await loadReader(() => held.promise);
  let running;
  try {
    running = startClick(elements["read-page"]);
    await settle();
    assert.equal(elements["auto-reject"].disabled, true);
    assert.equal(elements["read-page"].disabled, true);
  } finally {
    held.resolve(READING);
  }
  await within(running, "read");
  assert.equal(elements["auto-reject"].disabled, false);
});

test("step 8b a page that we cannot explain says why and shows no parts", async () => {
  const long = (text) => [{ kind: "paragraph", text }, { kind: "paragraph", text }];
  for (const [blocks, text] of [
    [long("Recolhemos os seus dados pessoais quando utiliza o nosso site e podemos partilhar com parceiros."), "We can only explain policies in English for now."],
    [long("We sell shoes and bags to you, and our shop in the city is open on all days of the week."), "This does not look like a privacy or cookie policy."],
  ]) {
    const { elements } = await loadReader({ ...READING, title: "", hiddenText: true, gaps: true, blocks });
    await click(elements["read-page"]);
    assert.deepEqual(readingText(elements), ["This page has no title.", text]);
  }
});

test("step 8a a result goes away when the popup can no longer show this page", async () => {
  const { elements } = await loadReader(READING);
  await click(elements["read-page"]);
  assert.notDeepEqual(readingText(elements), []);
  mock.tabsQuery = async () => { throw new Error("no tab"); };
  await click(buttonIn(sectionFor(elements, "Analytics"), "Allow"));
  assert.deepEqual(readingText(elements), []);
  assert.equal(elements["read-page"].disabled, true);
});

test("step 8a a reload or a new address takes the result away", async () => {
  const gone = ["The page changed. Open The Platter again."];
  for (const info of [{ status: "loading" }, { url: PAGE_URL + "/new" }]) {
    const { elements } = await loadReader(READING);
    mock.tabUpdated(1, info);
    assert.deepEqual(readingText(elements), [], "nothing to take away");
    await click(elements["read-page"]);
    mock.tabUpdated(2, info);
    mock.tabUpdated(1, { title: "New title" });
    mock.tabUpdated(1, { status: "complete" });
    assert.ok(readingText(elements).includes(LEGAL), "the result stays");
    mock.tabUpdated(1, info);
    assert.deepEqual(readingText(elements), gone);

    const held = deferred();
    const second = await loadReader(() => held.promise);
    let running;
    try {
      running = startClick(second.elements["read-page"]);
      await settle();
      mock.tabUpdated(1, info);
    } finally {
      held.resolve(READING);
    }
    await within(running, "read");
    assert.deepEqual(readingText(second.elements), gone, "the same address with a new page");
  }
});

test("step 8b left-out text and a missing summary are said", async () => {
  const blocks = [
    { kind: "heading", text: "Privacy policy" },
    { kind: "paragraph", text: "We […] sell your personal data to the partners that you can find in this list." },
  ];
  const { elements } = await loadReader({ ...READING, gaps: true, blocks });
  await click(elements["read-page"]);
  const text = readingText(elements);
  assert.deepEqual(text.slice(1, 5), [
    ABOUT,
    "“[…]” marks something that we did not read, such as a form field or a picture. Look at the page for the full sentence.",
    "In short",
    "Not clear: sharing data, selling data.",
  ]);
  assert.ok(text.includes("We cannot tell what this one means:"));
});

test("step 8b parts of a quote are marked, more sentences are counted, other topics get no sound", async () => {
  const P = (text) => ({ kind: "paragraph", text });
  const blocks = [
    ...READING.blocks,
    P("We do not:"), { kind: "item", text: "train AI with your data." },
    P("We ask for your consent first."),
    ...["one", "two", "three", "four", "five"].map((name) => P(`Children can visit room ${name}.`)),
  ];
  const { elements } = await loadReader({ ...READING, blocks });
  await click(elements["read-page"]);
  const text = readingText(elements);
  const at = text.indexOf("We do not:");
  assert.deepEqual(text.slice(at, at + 2), ["We do not:", "… train AI with your data."]);
  assert.ok(text.includes("Consent: 1 sentence"));
  const children = text.indexOf("Children: 5 sentences");
  assert.deepEqual(text.slice(children + 1, children + 6), [
    "Children often get extra protection.", "Children can visit room one.", "Children can visit room two.", "Children can visit room three.", "And 2 more on the page.",
  ]);
  assert.ok(!text.some((one) => /^(?:Sounds|Look|Partly).*(?:children|consent)/.test(one)), "no sound in the short part");
});

// ── Step 8c: find the privacy pages ──────────────────────────────
const LINKS = {
  url: PAGE_URL,
  more: false,
  links: [
    { label: "Privacy <b>policy</b>", address: "https://www.example.com/privacy?a=<i>" },
    { label: "Cookies", address: "https://other.example/cookies" },
  ],
};
const LINKS_TEXT = "These links look like privacy or cookie pages. Open one, then press “Explain this page” there. Opening it is like clicking the link.";
const MORE_LINKS = "There may be more such links on this page.";
const NO_LINKS = "We could not find a link to another privacy or cookie page here. We only know English link names for now. Look at the bottom of the page or in its menu.";
const CHANGED = "The page changed. Open The Platter again.";

async function loadLinks(reply = LINKS, create = async () => ({})) {
  const { elements, sent } = await loadReader(reply);
  const opened = [];
  globalThis.chrome.tabs.create = async (...args) => {
    opened.push(args);
    return create();
  };
  return { elements, sent, opened, open: () => byTag(elements.reading, "button") };
}

test("step 8c links are asked for on a click, shown as text, and opened once", async () => {
  const { elements, sent, opened, open } = await loadLinks();
  assert.deepEqual(sent, []);
  const writes = mock.setCalls.length;
  await click(elements["find-pages"]);
  assert.deepEqual(sent, [[1, { type: "find-privacy-pages", url: PAGE_URL }, { frameId: 0 }]]);
  assert.deepEqual(readingText(elements), [
    LINKS_TEXT, "Privacy <b>policy</b>", "https://www.example.com/privacy?a=<i>", "Open", "Cookies", "https://other.example/cookies", "Open",
  ]);
  assert.deepEqual(open().map((button) => button.getAttribute("aria-label")), ["Open Privacy <b>policy</b>", "Open Cookies"]);
  assert.deepEqual(opened, [], "nothing opens by itself");
  await click(open()[1]);
  assert.deepEqual(opened, [[{ url: "https://other.example/cookies" }]]);
  await click(open()[1], 2);
  assert.equal(opened.length, 1, "a double click opens once");
  assert.equal(mock.setCalls.length, writes, "nothing saved");
});

test("step 8c a page without such links, or with more, says so", async () => {
  for (const [reply, text] of [
    [{ url: PAGE_URL, links: [], more: false }, [NO_LINKS]],
    [{ url: PAGE_URL, links: [], more: true }, [`${NO_LINKS} This page is so big that we only searched a part of it.`]],
    [{ url: PAGE_URL, links: [{ label: "Privacy", address: "javascript:alert(1)" }], more: false }, [NO_LINKS]],
    [{ ...LINKS, url: PAGE_URL + "x" }, [CHANGED]],
    [undefined, ["Could not read this page. Reload it and try again."]],
  ]) {
    const { elements } = await loadLinks(() => reply);
    await click(elements["find-pages"]);
    assert.deepEqual(readingText(elements), text);
  }
  const { elements } = await loadLinks({ ...LINKS, more: true });
  await click(elements["find-pages"]);
  assert.equal(readingText(elements).at(-1), MORE_LINKS);
});

test("step 8c a link of a page that is gone does not open", async () => {
  const changes = [
    () => mock.tabUpdated(1, { status: "loading" }),
    () => { mock.tabsQuery = async () => [{ id: 1, url: PAGE_URL + "/other", incognito: false, active: true }]; },
    () => { mock.tabsQuery = async () => [{ id: 1, url: PAGE_URL, incognito: true, active: true }]; },
  ];
  for (const change of changes) {
    const { elements, opened, open } = await loadLinks();
    await click(elements["find-pages"]);
    const [button] = open();
    change();
    await click(button);
    assert.deepEqual(opened, []);
    assert.deepEqual(readingText(elements), [CHANGED]);
  }
  const { elements, opened, open } = await loadLinks();
  await click(elements["find-pages"]);
  const held = deferred();
  mock.tabsQuery = () => held.promise;
  const running = startClick(open()[0]);
  await settle();
  mock.tabUpdated(1, { status: "loading" });
  held.resolve([{ id: 1, url: PAGE_URL, incognito: false, active: true }]);
  await within(running, "open");
  assert.deepEqual(opened, [], "a reload while it was checked");
  assert.deepEqual(readingText(elements), [CHANGED]);
});

test("step 8c a failed open is said, and the buttons wait for a running action", async () => {
  const held = deferred();
  const { elements, opened, open } = await loadLinks(LINKS, () => held.promise);
  await click(elements["find-pages"]);
  const running = startClick(open()[0]);
  await settle();
  const off = [...open(), elements["find-pages"], elements["read-page"]].map((button) => button.disabled);
  held.reject(new Error("no tab"));
  await within(running, "open");
  assert.deepEqual(off, [true, true, true, true]);
  assert.equal(opened.length, 1);
  assert.equal(elements.status.textContent, "Could not open this page.");
  assert.ok(open().every((button) => !button.disabled));
});

// ── Step 8d: the cookies beside the policy ──────────────────────────────────
const COOKIE_READING = {
  ...READING,
  blocks: [
    ...READING.blocks,
    { kind: "cell", text: "_ga", row: 1 },
    { kind: "cell", text: "Counts <b>visits</b>", row: 1 },
    { kind: "paragraph", text: "We also set _ga_*." },
    { kind: "paragraph", text: "A session is short." },
  ],
};
const groupsOf = (elements) =>
  byTag(elements.reading, "details")
    .map((details) => walk(details).map((node) => node.textContent).filter(Boolean))
    .filter(([summary]) => /^(?:Named here|Maybe meant here|We cannot tell|Name not found): /.test(summary));

test("step 8d the page's words stand beside each cookie, and the list below stays", async () => {
  const cookies = ["_ga", "_ga_AB12", "session", "secret_1", "_ga"].map((name, at) =>
    baseCookie(name, at === 4 ? ".example.com" : "www.example.com"));
  const { elements, sent } = await loadReader(COOKIE_READING, { cookies });
  const before = walk(elements.content).map((node) => node.textContent).join("|");
  const writes = mock.setCalls.length;
  const messages = mock.sentMessages.length;
  await click(elements["read-page"]);
  assert.deepEqual(groupsOf(elements), [
    ["Named here: 1", "This is the part of the page that has the name.", "_ga", "_ga", "… Counts <b>visits</b>"],
    ["Maybe meant here: 1", "We did not find the full name in the text that we read, but a form with a placeholder, such as “*”, that seems to fit.", "_ga_AB12", "We also set _ga_*."],
    ["We cannot tell: 1", "These letters are on this page, but they could be an ordinary word or a part of another name there. Read the text to see if it means the cookie.", "session", "A session is short."],
    ["Name not found: 1", "We did not find these names in the text that we read. They may be described on another page or in other words.", "secret_1"],
  ]);
  assert.ok(readingText(elements).includes(
    "We looked for the names of the cookies listed below in this text. Cookies that are already deleted are not compared. A site can describe its own cookies wrongly, so this changes nothing in the list."
  ));
  assert.equal(walk(elements.content).map((node) => node.textContent).join("|"), before, "the cookie list stays");
  assert.deepEqual([mock.setCalls.length, mock.sentMessages.length], [writes, messages], "nothing saved or sent");
  assert.deepEqual(sent, [[1, { type: "read-page", url: PAGE_URL }, { frameId: 0 }]], "no name leaves the popup");
});

test("step 8d review the comparison goes away when the cookies change", async () => {
  const { elements, sent } = await loadReader(COOKIE_READING, { cookies: [baseCookie("_ga", ".example.com")] });
  await click(elements["read-page"]);
  assert.deepEqual(groupsOf(elements).map(([summary]) => summary), ["Named here: 1"]);
  const press = (name) => click(byTag(sectionFor(elements, "Analytics"), "button").find((button) => button.textContent === name));
  await press("Refuse");
  routeMessages(() => {
    mock.cookies = [];
    return { removed: 1, kept: 0, failed: 0 };
  });
  await press("Refuse anyway");
  assert.deepEqual(groupsOf(elements), []);
  assert.ok(readingText(elements).includes("The cookies changed. Press “Explain this page” again to see what the page says about them."));
  assert.ok(readingText(elements).includes("In short"), "the explanation stays");
  assert.equal(sent.length, 1, "the page was not read again");
});

test("step 8d only the cookies in the list below are compared", async () => {
  const other = { ...baseCookie("_ga", ".other.test") };
  const { elements } = await loadReader(COOKIE_READING, { cookies: [baseCookie("_ga_AB12", ".example.com"), other] });
  await click(elements["read-page"]);
  assert.deepEqual(groupsOf(elements).map(([summary]) => summary), ["Maybe meant here: 1"]);
});

test("step 8d a page that we cannot explain is not compared", async () => {
  const blocks = [{ kind: "paragraph", text: "We bake bread with the cookie _ga and it is good for you and for the day." }];
  const { elements } = await loadReader({ ...READING, blocks }, { cookies: [baseCookie("_ga", ".example.com")] });
  await click(elements["read-page"]);
  assert.deepEqual(groupsOf(elements), []);
  assert.ok(!readingText(elements).includes("This site’s cookies"));
});

// ── Step 9a: follow and forget ──────────────────────────────────────────────
const FOLLOWED = "followed:" + PAGE_URL;
const savedText = (elements) => walk(elements.saved).map((node) => node.textContent).filter(Boolean);
const followText = (elements) => byClass(elements.reading, "follow").flatMap((part) => walk(part)).map((node) => node.textContent).filter(Boolean);
const FOLLOW_ASK = "Follow this policy to keep a copy of its text on this device. When you explain it again later, you see what changed. If the page or its address shows your name or other personal details, they are saved too.";
const press = (root, text) => click(buttonIn(root, text));

test("step 9a only Follow saves, and it saves exactly the text that was explained", async () => {
  const { elements, sent } = await loadReader(READING);
  const before = JSON.stringify(mock.store);
  await click(elements["read-page"]);
  assert.deepEqual(followText(elements), ["Follow", FOLLOW_ASK, PAGE_URL, "Follow"]);
  assert.equal(JSON.stringify(mock.store), before, "nothing saved by reading");
  const messages = mock.sentMessages.length;
  await press(elements.reading, "Follow");
  const { title, versions, ...rest } = mock.store[FOLLOWED];
  assert.deepEqual(rest, {});
  assert.equal(title, READING.title);
  assert.equal(versions.length, 1);
  const { at, ...version } = versions[0];
  assert.ok(Math.abs(Date.now() - at) < 60_000);
  assert.deepEqual(version, { blocks: READING.blocks, hiddenText: READING.hiddenText, gaps: READING.gaps });
  assert.equal(elements.status.textContent, "Saved. You follow this policy now.");
  const [, now, address, same, button] = followText(elements);
  assert.equal(same, "We found no change in the text since then.");
  assert.match(now, /^You follow this policy\. Saved on \d{1,2} [A-Z][a-z]+ \d{4}\.$/);
  assert.deepEqual([address, button], [PAGE_URL, "Unfollow"]);
  assert.deepEqual([sent.length, mock.sentMessages.length], [1, messages], "no second read and no message");
  await press(elements.reading, "Unfollow");
  assert.equal(JSON.stringify(mock.store), before);
  assert.equal(elements.status.textContent, "The saved copy is deleted.");
  assert.equal(followText(elements).at(-1), "Follow");
});

test("step 9a a page with a question mark in its address cannot be followed", async () => {
  const tab = PAGE_URL + "?user=7";
  const { elements } = await loadReader({ ...READING, url: tab }, { tab });
  await click(elements["read-page"]);
  assert.deepEqual(followText(elements), ["Follow", "You cannot follow this page. Its address has extra parts that could be about you or that change what the page shows."]);
});

test("step 9a a failed save or delete says so and changes nothing", async () => {
  const { elements } = await loadReader(READING);
  await click(elements["read-page"]);
  mock.setImpl = async () => { throw new Error("quota"); };
  await press(elements.reading, "Follow");
  assert.equal(elements.status.textContent, "Could not save this policy. Nothing was changed.");
  assert.equal(followText(elements).at(-1), "Follow");
  mock.setImpl = null;
  await press(elements.reading, "Follow");
  mock.removeKeyImpl = async () => { throw new Error("disk"); };
  await press(elements.reading, "Unfollow");
  assert.equal(elements.status.textContent, "Could not delete the saved copy. Try again.");
  assert.equal(followText(elements).at(-1), "Unfollow");
  mock.getImpl = async () => { throw new Error("disk"); };
  await click(elements["read-page"]);
  assert.deepEqual(followText(elements), ["Follow", "Could not read what is saved. Try again."]);
});

test("step 9a the saved list shows each policy as text and can unfollow it", async () => {
  const { elements } = await loadReader(READING);
  assert.equal(elements["show-saved"].disabled, false);
  await click(elements["show-saved"]);
  assert.deepEqual(savedText(elements), [
    "Your Allow and Refuse answers, your settings and the policies you follow are saved on this device only. To see what changed, open a policy and press “Explain this page” there.",
    "You do not follow any policy.", "Delete everything",
  ]);
  mock.store["followed:https://b.test/p"] = { title: "<b>B</b>", versions: [{ at: Date.UTC(2027, 0, 5, 12), blocks: [] }] };
  mock.store["followed:https://a.test/p"] = "damaged";
  await click(elements["show-saved"]);
  assert.deepEqual(savedText(elements).slice(1), [
    "https://a.test/p", "https://a.test/p", "We do not know when it was saved.", "Open", "Unfollow",
    "<b>B</b>", "https://b.test/p", "Saved on 5 January 2027.", "Open", "Unfollow", "Delete everything",
  ]);
  await press(elements.saved, "Unfollow");
  assert.deepEqual(Object.keys(mock.store).filter((key) => key.startsWith("followed:")), ["followed:https://b.test/p"]);
  assert.ok(!savedText(elements).includes("https://a.test/p"));
  await click(elements["read-page"]);
  await press(elements.reading, "Follow");
  assert.ok(savedText(elements).includes(PAGE_URL), "an open list shows the new one");
});

test("step 9a the saved list works without a web page", async () => {
  const elements = await loadPopup({ tab: "chrome://settings" });
  assert.equal(elements["show-saved"].disabled, false);
  await click(elements["show-saved"]);
  assert.ok(savedText(elements).includes("You do not follow any policy."));
});

test("step 9a everything goes only after a second click, and no cookie is removed", async () => {
  const fill = () => { mock.store = { autoReject: false, policy: { analytics: "allow" }, [FOLLOWED]: { title: "P", versions: [] } }; };
  const { elements } = await loadReader(READING, { setup: fill, cookies: [baseCookie("_ga", ".example.com")] });
  assert.equal(elements["auto-reject"].checked, false);
  await click(elements["read-page"]);
  await click(elements["show-saved"]);
  await press(elements.saved, "Delete everything");
  assert.ok(FOLLOWED in mock.store, "one click deletes nothing");
  assert.deepEqual(savedText(elements).slice(-3), [
    "This deletes your answers, your settings and every policy you follow. It does not delete cookies now. After that the standard answers count again: auto-reject is on, and cookies for statistics, advertising and social media can be deleted.",
    "Delete everything now", "Cancel",
  ]);
  await press(elements.saved, "Cancel");
  assert.deepEqual(savedText(elements), []);
  assert.ok(FOLLOWED in mock.store);
  await click(elements["show-saved"]);
  await press(elements.saved, "Delete everything");
  mock.clearImpl = async () => { throw new Error("disk"); };
  await press(elements.saved, "Delete everything now");
  assert.equal(elements.status.textContent, "Could not delete what is saved. Try again.");
  assert.ok(FOLLOWED in mock.store);
  mock.clearImpl = null;
  await press(elements.saved, "Delete everything now");
  assert.deepEqual(mock.store, {});
  assert.equal(elements.status.textContent, "Everything that was saved is deleted.");
  assert.equal(elements["auto-reject"].checked, true);
  assert.deepEqual([savedText(elements), readingText(elements)], [[], []]);
  assert.deepEqual([mock.removeAttempts, mock.cookies.length], [[], 1]);
});

test("step 9a a new page takes the Follow button away", async () => {
  const { elements } = await loadReader(READING);
  await click(elements["read-page"]);
  const old = buttonIn(elements.reading, "Follow");
  mock.tabUpdated(1, { status: "loading" });
  await click(old);
  assert.ok(!(FOLLOWED in mock.store));
});

// ── Review of step 9a ───────────────────────────────────────────────────────
const afterEvents = () => new Promise((done) => setTimeout(done, 0));
// Another popup changes what is saved.
const changeElsewhere = async (change, key = FOLLOWED) => {
  change();
  mock.storageChanged({ [key]: {} }, "local");
  await afterEvents();
};

test("step 9a review what another popup saves or deletes is shown here too", async () => {
  const { elements, sent } = await loadReader(READING);
  await click(elements["read-page"]);
  await click(elements["show-saved"]);
  await press(elements.reading, "Follow");
  await afterEvents();
  assert.equal(elements.status.textContent, "Saved. You follow this policy now.", "our own change keeps its message");
  assert.ok(savedText(elements).includes(PAGE_URL));
  await changeElsewhere(() => { delete mock.store[FOLLOWED]; });
  assert.equal(elements.status.textContent, "");
  assert.equal(followText(elements).at(-1), "Follow");
  assert.ok(!savedText(elements).includes(PAGE_URL));
  await changeElsewhere(() => { mock.store[FOLLOWED] = { title: "P", versions: [{ at: 1, blocks: [] }] }; });
  assert.equal(followText(elements).at(-1), "Unfollow");
  const reads = mock.storageGetCalls.length;
  await changeElsewhere(() => {}, "autoReject");
  mock.storageChanged({ [FOLLOWED]: {} }, "session");
  await afterEvents();
  assert.equal(mock.storageGetCalls.length, reads, "other changes are ignored");
  assert.equal(sent.length, 1, "the page is not read again");
});

test("step 9a review a change during an action is shown when the action is done", async () => {
  const { elements } = await loadReader(READING);
  await click(elements["read-page"]);
  let release;
  mock.setImpl = (next) => new Promise((done) => { release = () => { Object.assign(mock.store, next); done(); }; });
  const saving = press(elements.reading, "Follow");
  try {
    while (!release) await afterEvents();
    mock.storageChanged({ [FOLLOWED]: {} }, "local");
    await afterEvents();
    assert.equal(followText(elements).at(-1), "Follow", "nothing is drawn during the action");
  } finally {
    release?.();
    await saving;
  }
  await afterEvents();
  assert.equal(followText(elements).at(-1), "Unfollow");
  assert.equal(elements.status.textContent, "Saved. You follow this policy now.");
});

test("step 9a review a change during another action is not forgotten", async () => {
  const { elements } = await loadReader(READING);
  await click(elements["read-page"]);
  await press(elements.reading, "Follow");
  await afterEvents();
  let release;
  mock.setImpl = (next) => new Promise((done) => { release = () => { Object.assign(mock.store, next); done(); }; });
  elements["auto-reject"].checked = false;
  const saving = elements["auto-reject"].listeners.change();
  try {
    while (!release) await afterEvents();
    await changeElsewhere(() => { delete mock.store[FOLLOWED]; });
    assert.equal(followText(elements).at(-1), "Unfollow", "nothing is drawn during the action");
  } finally {
    release?.();
    await saving;
  }
  await afterEvents();
  assert.equal(followText(elements).at(-1), "Follow");
});

test("step 9a review hidden text is saved as it was, and each Unfollow has its own policy", async () => {
  const { elements } = await loadReader({ ...READING, hiddenText: true });
  await click(elements["read-page"]);
  await press(elements.reading, "Follow");
  assert.equal(mock.store[FOLLOWED].versions[0].hiddenText, true);
  mock.store["followed:https://a.test/p"] = "damaged";
  await click(elements["show-saved"]);
  const buttons = byTag(elements.saved, "button").filter((button) => button.textContent === "Unfollow");
  assert.equal(buttons.length, 2);
  await click(buttons[1]);
  assert.deepEqual(Object.keys(mock.store).filter((key) => key.startsWith("followed:")), ["followed:https://a.test/p"]);
});

test("step 9a review the comparison goes away when one cookie takes the place of another", async () => {
  const { elements, sent } = await loadReader(COOKIE_READING, { cookies: [baseCookie("_ga", ".example.com")] });
  await click(elements["read-page"]);
  assert.equal(groupsOf(elements).length, 1);
  routeMessages(() => ({ ok: true }));
  mock.cookies = [baseCookie("_gid", ".example.com")];
  await click(byTag(sectionFor(elements, "Analytics"), "button").find((button) => button.textContent === "Allow"));
  assert.deepEqual(groupsOf(elements), []);
  assert.equal(sent.length, 1);
});

// ── Step 9b: what changed ───────────────────────────────────────────────────
const DAY = Date.UTC(2026, 11, 1, 12);
const withTexts = (...texts) => [...READING.blocks, ...texts.map((text) => ({ kind: "paragraph", text }))];
const savedCopy = (...versions) => ({ title: "P", versions: versions.map((blocks, index) => ({ at: DAY + index * 86_400_000, blocks, hiddenText: false, gaps: false })) });
const COMPARED = "We compare only the sentences that we could read. A sentence that only moved is not shown, but in a new place it can mean something else.";
const openSaved = async (record, blocks) => {
  const loaded = await loadReader({ ...READING, blocks }, { setup: () => { mock.store = { [FOLLOWED]: record }; } });
  await click(loaded.elements["read-page"]);
  return loaded;
};

test("step 9b explaining a followed policy shows what changed, as text", async () => {
  const before = withTexts("We keep your data for 12 months after you leave.", "We collect your <b>address</b>.");
  const after = withTexts("We keep your data for 24 months after you leave.", "<img src=x> is new here.");
  const { elements, sent } = await openSaved(savedCopy(before), after);
  const text = followText(elements);
  assert.deepEqual(text, [
    "Follow", "You follow this policy. Saved on 1 December 2026.", PAGE_URL,
    "What changed since 1 December 2026",
    "Changed: 1", "Before:", "We keep your data for 12 months after you leave.", "Now:", "We keep your data for 24 months after you leave.",
    "New: 1", "<img src=x> is new here.",
    "No longer there: 1", "We collect your <b>address</b>.",
    COMPARED, "“Save this version” keeps this text and the one before it. Next time we compare with this one.",
    "Save this version", "Unfollow",
  ]);
  assert.equal(sent.length, 1, "one read");
  assert.equal(mock.setCalls.length, 0, "nothing is saved by comparing");
});

test("step 9b saving keeps both texts, and then shows the change before", async () => {
  const before = withTexts("We keep your data for 12 months after you leave.");
  const after = withTexts("We keep your data for 24 months after you leave.");
  const { elements } = await openSaved(savedCopy(before), after);
  await press(elements.reading, "Save this version");
  await afterEvents();
  assert.equal(elements.status.textContent, "Saved. Next time we compare with this version.");
  assert.deepEqual(mock.store[FOLLOWED].versions.map(({ blocks }) => blocks), [before, after]);
  assert.equal(mock.store[FOLLOWED].title, READING.title);
  const text = followText(elements);
  assert.equal(text[3], "We found no change in the text since then.");
  assert.match(text[4], /^What changed between 1 December 2026 and \d{1,2} [A-Z][a-z]+ \d{4}$/);
  assert.ok(text.includes("Changed: 1"));
  assert.ok(!text.includes("Save this version"), "nothing new to save");
});

test("step 9b a version that another popup saved is not lost", async () => {
  const { elements } = await openSaved(savedCopy(withTexts("One old sentence.")), withTexts("One new sentence here."));
  const other = savedCopy(withTexts("One old sentence."), withTexts("The other popup."));
  mock.store[FOLLOWED] = structuredClone(other);
  await press(elements.reading, "Save this version");
  assert.equal(elements.status.textContent, "The saved copy changed in the meantime. Press “Explain this page” again.");
  assert.deepEqual(mock.store[FOLLOWED], other);
  mock.setImpl = async () => { throw new Error("quota"); };
  await press(elements.reading, "Save this version");
  assert.equal(elements.status.textContent, "Could not save this policy. Nothing was changed.");
  assert.deepEqual(mock.store[FOLLOWED], other);
});

test("step 9b a damaged copy and a very different page are said", async () => {
  const damaged = await openSaved({ title: "P", versions: [{ at: DAY, blocks: [{ kind: "paragraph" }] }] }, READING.blocks);
  assert.ok(followText(damaged.elements).includes("The saved copy is damaged, so we cannot compare. Unfollow this policy and follow it again."));
  assert.ok(!followText(damaged.elements).includes("Save this version"));
  const DIFFERENT = "Most of the text is different. The site may also show another version of this page now, for example for another country.";
  const other = await openSaved(savedCopy([{ kind: "paragraph", text: "A text about bread." }]), READING.blocks);
  assert.ok(followText(other.elements).includes(DIFFERENT));
  const same = await openSaved(savedCopy(READING.blocks), withTexts("One more."));
  assert.ok(!followText(same.elements).includes(DIFFERENT));
});

test("step 9b a page with the same sentences in another order is said", async () => {
  const MOVED = "The sentences are the same, but some are in another place now. There they can mean something else.";
  const { elements } = await openSaved(savedCopy(withTexts("First one.", "Second one.")), withTexts("Second one.", "First one."));
  assert.deepEqual(followText(elements).slice(3), [MOVED, "Unfollow"]);
});

test("step 9b only 50 changes of a kind are shown, and the rest are counted", async () => {
  const many = Array.from({ length: 53 }, (_, i) => `Alpha${i} beta${i} gamma${i}.`);
  const { elements } = await openSaved(savedCopy(READING.blocks), withTexts(...many));
  const text = followText(elements);
  assert.ok(text.includes("New: 53") && text.includes("And 3 more.") && text.includes(many[49]) && !text.includes(many[50]));
});

test("step 9b a topic that sounds different now is named", async () => {
  const no = [READING.blocks[0], ...withTexts("We do not sell your personal data.").slice(-1), ...READING.blocks.slice(1).filter(({ text }) => !/sell/.test(text))];
  const yes = no.map((block) => (/sell/.test(block.text) ? { ...block, text: "We sell your personal data." } : block));
  const { elements } = await openSaved(savedCopy(no), yes);
  assert.ok(followText(elements).includes("Selling data: before “sounds like no”, now “sounds like yes”."), followText(elements).join(" | "));
});

test("step 9b a followed policy opens from the list, a damaged address does not", async () => {
  const elements = await loadPopup({ tab: "chrome://settings" });
  const opened = [];
  globalThis.chrome.tabs.create = async (...args) => { opened.push(args); };
  mock.store[FOLLOWED] = savedCopy(READING.blocks);
  mock.store["followed:javascript:alert(1)"] = {};
  await click(elements["show-saved"]);
  assert.deepEqual(opened, []);
  const buttons = byTag(elements.saved, "button").filter((button) => button.textContent === "Open");
  assert.equal(buttons.length, 1);
  await click(buttons[0]);
  assert.deepEqual(opened, [[{ url: PAGE_URL }]]);
});
