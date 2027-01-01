// Shared test harness: a mock of the browser extension APIs the modules use
// (chrome.storage.local, chrome.cookies, chrome.runtime), installed on
// globalThis BEFORE the src modules are dynamically imported so that
// src/browser.js binds to it.

const EXTENSION_ID = "the-platter-test";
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
  lockImpl: null,
  lockRequests: [],
  runtimeId: EXTENSION_ID,
  popupUrl: POPUP_URL,
  listeners: { changed: [], message: [] },
};

const lockQueues = new Map();
const lockManager = {
  request(name, callback) {
    mock.lockRequests.push(name);
    if (mock.lockImpl) return mock.lockImpl(name, callback);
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
  mock.removeKeyImpl = null;
  mock.clearImpl = null;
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
  mock.lockImpl = null;
  mock.lockRequests = [];
  setLocksAvailable(true);
  // listeners persist — they are registered once at module import time.
}

const snapshot = (keys) => {
  const out = {};
  if (keys === null) return { ...mock.store };
  const arr = Array.isArray(keys) ? keys : [keys];
  for (const k of arr) if (k in mock.store) out[k] = mock.store[k];
  return out;
};

const ownKey = (value) =>
  Boolean(value) &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.prototype.hasOwnProperty.call(value, "topLevelSite") &&
  Object.prototype.hasOwnProperty.call(value, "hasCrossSiteAncestor") &&
  typeof value.topLevelSite === "string" &&
  Boolean(value.topLevelSite) &&
  typeof value.hasCrossSiteAncestor === "boolean";

const sameKey = (left, right) =>
  ownKey(left) &&
  ownKey(right) &&
  left.topLevelSite === right.topLevelSite &&
  left.hasCrossSiteAncestor === right.hasCrossSiteAncestor;
const sameTopSite = (left, right) =>
  left &&
  typeof left === "object" &&
  !Array.isArray(left) &&
  Object.prototype.hasOwnProperty.call(left, "topLevelSite") &&
  typeof left.topLevelSite === "string" &&
  right &&
  typeof right === "object" &&
  !Array.isArray(right) &&
  Object.prototype.hasOwnProperty.call(right, "topLevelSite") &&
  left.topLevelSite === right.topLevelSite;

const visibleAt = (cookie, address) => {
  if (!address) return true;
  let url;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const locallySecure =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (cookie.secure && url.protocol !== "https:" && !locallySecure) return false;
  const domain = String(cookie.domain || "").replace(/^\./, "");
  const hostOnly =
    typeof cookie.hostOnly === "boolean"
      ? cookie.hostOnly
      : !String(cookie.domain || "").startsWith(".");
  if (
    hostOnly
      ? url.hostname !== domain
      : !(url.hostname === domain || url.hostname.endsWith(`.${domain}`))
  ) {
    return false;
  }
  const path = cookie.path || "/";
  const requestPath = url.pathname || "/";
  return (
    requestPath === path ||
    (requestPath.startsWith(path) &&
      (path.endsWith("/") || requestPath[path.length] === "/"))
  );
};

const getAllMatches = (cookie, details) => {
  if (!details) return true;
  if (
    details.storeId !== undefined &&
    cookie.storeId !== details.storeId
  ) {
    return false;
  }
  if (details.name !== undefined && cookie.name !== details.name) return false;
  if (!visibleAt(cookie, details.url)) return false;
  const hasKey =
    Object.prototype.hasOwnProperty.call(details, "partitionKey") &&
    details.partitionKey !== undefined;
  if (!hasKey) {
    return cookie.partitionKey === undefined || cookie.partitionKey === null;
  }
  const key = details.partitionKey;
  const empty =
    key !== null &&
    typeof key === "object" &&
    !Array.isArray(key) &&
    Object.keys(key).length === 0;
  if (empty) return true;
  return ownKey(key)
    ? sameKey(cookie.partitionKey, key)
    : sameTopSite(cookie.partitionKey, key);
};

// Every open extension page hears about a change, also its own.
const storeChanged = (keys) =>
  queueMicrotask(() => mock.storageChanged?.(Object.fromEntries(keys.map((key) => [key, {}])), "local"));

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
        storeChanged(Object.keys(obj));
        return Promise.resolve();
      },
      async remove(key) {
        if (mock.removeKeyImpl) return mock.removeKeyImpl(key);
        delete mock.store[key];
        storeChanged([key]);
      },
      async clear() {
        if (mock.clearImpl) return mock.clearImpl();
        const keys = Object.keys(mock.store);
        mock.store = {};
        storeChanged(keys);
      },
    },
    onChanged: { addListener: (fn) => { mock.storageChanged = fn; } },
  },
  cookies: {
    onChanged: { addListener: (fn) => mock.listeners.changed.push(fn) },
    getAll: (details) => {
      mock.cookieGetAllCalls.push(details ? { ...details } : details);
      if (mock.getAllImpl) return Promise.resolve(mock.getAllImpl(details));
      return Promise.resolve(
        mock.cookies.filter((item) => getAllMatches(item, details))
      );
    },
    getAllCookieStores: () => {
      mock.getAllCookieStoresCalls.push(true);
      if (mock.getAllCookieStoresImpl) {
        return Promise.resolve(mock.getAllCookieStoresImpl());
      }
      return Promise.resolve([{ id: "0", tabIds: [1] }]);
    },
    remove: (details) => {
      const attempt = {
        url: details?.url,
        name: details?.name,
        storeId: details?.storeId,
      };
      if (
        details &&
        Object.prototype.hasOwnProperty.call(details, "partitionKey") &&
        details.partitionKey !== undefined
      ) {
        attempt.partitionKey = details.partitionKey;
      }
      mock.removeAttempts.push(attempt);
      if (mock.removeImpl) return mock.removeImpl(details);
      const { url, name, storeId } = details;
      const hasKey =
        Object.prototype.hasOwnProperty.call(details, "partitionKey") &&
        details.partitionKey !== undefined;
      const matches = (item) => {
        if (item.name !== name) return false;
        if (storeId !== undefined && item.storeId !== storeId) return false;
        if (!visibleAt(item, url)) return false;
        if (item.partitionKey === undefined || item.partitionKey === null) {
          return true;
        }
        if (!hasKey) return false;
        if (ownKey(details.partitionKey)) {
          return sameKey(item.partitionKey, details.partitionKey);
        }
        return (
          sameTopSite(item.partitionKey, details.partitionKey) &&
          item.partitionKey?.hasCrossSiteAncestor === true
        );
      };
      if (mock.cookies.some(matches)) {
        mock.cookies = mock.cookies.filter((c) => !matches(c));
        mock.removed.push(name);
      }
      const answer = { name, url, storeId };
      if (hasKey) answer.partitionKey = details.partitionKey;
      return Promise.resolve(answer);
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
    onUpdated: {
      addListener(fn) {
        mock.tabUpdated = fn;
      },
    },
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
