// Shared test harness: a mock of the browser extension APIs the modules use
// (chrome.storage.local, chrome.cookies, chrome.runtime), installed on
// globalThis BEFORE the src modules are dynamically imported so that
// src/browser.js binds to it.

const EXTENSION_ID = "cookie-cutter-test";
const POPUP_URL = `chrome-extension://${EXTENSION_ID}/src/popup.html`;

export const mock = {
  store: {},
  cookies: [],
  removed: [],
  removeAttempts: [],
  setCalls: [],
  removeImpl: null,
  getAllImpl: null,
  getImpl: null,
  setImpl: null,
  tabsQuery: null,
  tabsQueryCalls: [],
  tabsGet: null,
  tabsGetCalls: [],
  storageGetCalls: [],
  cookieGetAllCalls: [],
  getAllCookieStoresImpl: null,
  getAllCookieStoresCalls: [],
  sendMessageImpl: null,
  sentMessages: [],
  lockRequests: [],
  runtimeId: EXTENSION_ID,
  popupUrl: POPUP_URL,
  listeners: { changed: [], message: [] },
};

const lockQueues = new Map();
const lockManager = {
  request(name, callback) {
    mock.lockRequests.push(name);
    const previous = lockQueues.get(name) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    lockQueues.set(name, previous.then(() => current));
    return previous.then(async () => {
      try {
        return await callback();
      } finally {
        release();
      }
    });
  },
};

export function setLocksAvailable(available) {
  Object.defineProperty(globalThis, "navigator", {
    value: available ? { locks: lockManager } : {},
    configurable: true,
    writable: true,
  });
}

setLocksAvailable(true);

export function reset() {
  mock.store = {};
  mock.cookies = [];
  mock.removed = [];
  mock.removeAttempts = [];
  mock.setCalls = [];
  mock.removeImpl = null;
  mock.getAllImpl = null;
  mock.getImpl = null;
  mock.setImpl = null;
  mock.tabsQuery = null;
  mock.tabsQueryCalls = [];
  mock.tabsGet = null;
  mock.tabsGetCalls = [];
  mock.storageGetCalls = [];
  mock.cookieGetAllCalls = [];
  mock.getAllCookieStoresImpl = null;
  mock.getAllCookieStoresCalls = [];
  mock.sendMessageImpl = null;
  mock.sentMessages = [];
  mock.lockRequests = [];
  setLocksAvailable(true);
  // listeners persist — they are registered once at module import time.
}

const snapshot = (keys) => {
  const out = {};
  const arr = Array.isArray(keys) ? keys : [keys];
  for (const k of arr) if (k in mock.store) out[k] = mock.store[k];
  return out;
};

const api = {
  storage: {
    local: {
      get(keys, cb) {
        mock.storageGetCalls.push(Array.isArray(keys) ? keys.slice() : keys);
        if (mock.getImpl) {
          const result = mock.getImpl(keys);
          if (typeof cb === "function") {
            Promise.resolve(result).then(cb);
            return;
          }
          return Promise.resolve(result);
        }
        const out = snapshot(keys);
        if (typeof cb === "function") return void cb(out); // callback form (content.js)
        return Promise.resolve(out); // promise form (storage.js)
      },
      set(obj) {
        mock.setCalls.push({ ...obj });
        if (mock.setImpl) return Promise.resolve(mock.setImpl(obj));
        Object.assign(mock.store, obj);
        return Promise.resolve();
      },
    },
  },
  cookies: {
    onChanged: { addListener: (fn) => mock.listeners.changed.push(fn) },
    getAll: (details) => {
      mock.cookieGetAllCalls.push(details ? { ...details } : details);
      if (mock.getAllImpl) return Promise.resolve(mock.getAllImpl(details));
      let list = mock.cookies.slice();
      if (details && details.storeId !== undefined) {
        list = list.filter((c) => c.storeId === details.storeId);
      }
      const hasKey =
        Boolean(details) &&
        Object.prototype.hasOwnProperty.call(details, "partitionKey") &&
        details.partitionKey !== undefined;
      if (hasKey) {
        const key = details.partitionKey;
        const empty =
          key !== null &&
          typeof key === "object" &&
          !Array.isArray(key) &&
          Object.keys(key).length === 0;
        if (!empty) throw new Error("unsupported partitionKey in test helper");
      } else {
        list = list.filter(
          (c) => c.partitionKey === undefined || c.partitionKey === null
        );
      }
      return Promise.resolve(list);
    },
    getAllCookieStores: () => {
      mock.getAllCookieStoresCalls.push(true);
      if (mock.getAllCookieStoresImpl) {
        return Promise.resolve(mock.getAllCookieStoresImpl());
      }
      return Promise.resolve([{ id: "0", tabIds: [1] }]);
    },
    remove: (details) => {
      mock.removeAttempts.push({
        url: details?.url,
        name: details?.name,
        storeId: details?.storeId,
      });
      if (mock.removeImpl) return mock.removeImpl(details);
      const { url, name, storeId } = details;
      // Match the specific cookie by name + host, like the real API — not just
      // by name (two sites can set a cookie of the same name).
      const host = url ? new URL(url).hostname : null;
      const ordinaryOnly =
        details.partitionKey === undefined || details.partitionKey === null;
      const matches = (c) =>
        c.name === name &&
        (!host || c.domain.replace(/^\./, "") === host) &&
        (storeId === undefined || c.storeId === storeId) &&
        (!ordinaryOnly ||
          c.partitionKey === undefined ||
          c.partitionKey === null);
      if (!mock.cookies.some(matches)) return Promise.resolve(null);
      mock.cookies = mock.cookies.filter((c) => !matches(c));
      mock.removed.push(name);
      return Promise.resolve({ name, url, storeId });
    },
  },
  runtime: {
    id: EXTENSION_ID,
    getURL: (path) =>
      `chrome-extension://${EXTENSION_ID}/${String(path).replace(/^\/+/, "")}`,
    sendMessage: (msg) => {
      mock.sentMessages.push(msg);
      if (mock.sendMessageImpl) return Promise.resolve(mock.sendMessageImpl(msg));
      return Promise.resolve({ removed: 0, kept: 0, failed: 0 });
    },
    onMessage: { addListener: (fn) => mock.listeners.message.push(fn) },
  },
  tabs: {
    query: (...args) => {
      mock.tabsQueryCalls.push(args);
      if (!mock.tabsQuery) {
        return Promise.resolve([
          {
            id: 1,
            url: "https://www.example.com/",
            incognito: false,
            active: true,
          },
        ]);
      }
      return Promise.resolve(mock.tabsQuery(...args));
    },
    get: (tabId) => {
      mock.tabsGetCalls.push(tabId);
      if (!mock.tabsGet) {
        if (tabId !== 1) return Promise.resolve(undefined);
        return Promise.resolve({
          id: 1,
          url: "https://www.example.com/",
          incognito: false,
          active: true,
        });
      }
      return Promise.resolve(mock.tabsGet(tabId));
    },
  },
};

// src/browser.js reads `globalThis.browser ?? globalThis.chrome` at load time.
globalThis.chrome = api;

// Fire a cookies.onChanged event at every registered background listener and
// wait for the (async) handlers to settle.
export async function fireChanged(cookie, cause = "explicit", removed = false) {
  await Promise.all(
    mock.listeners.changed.map((fn) => fn({ cookie, removed, cause }))
  );
}

// Send a runtime message (e.g. the popup's "sweep") and await the response.
export function sendMessage(
  msg,
  sender = { id: mock.runtimeId, url: mock.popupUrl }
) {
  return new Promise((resolve) => {
    for (const fn of mock.listeners.message) {
      const keptOpen = fn(msg, sender, resolve);
      if (keptOpen) return; // handler will call resolve() asynchronously
    }
    resolve(undefined);
  });
}

// Minimal cookie factory.
export function cookie(name, domain, extra = {}) {
  return { name, domain, path: "/", secure: true, storeId: "0", ...extra };
}
