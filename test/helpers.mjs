// Shared test harness: a mock of the browser extension APIs the modules use
// (chrome.storage.local, chrome.cookies, chrome.runtime), installed on
// globalThis BEFORE the src modules are dynamically imported so that
// src/browser.js binds to it.

export const mock = {
  store: {},
  cookies: [],
  removed: [],
  listeners: { changed: [], message: [] },
};

export function reset() {
  mock.store = {};
  mock.cookies = [];
  mock.removed = [];
  // listeners persist — they are registered once at module import time.
}

const api = {
  storage: {
    local: {
      get(keys, cb) {
        const out = {};
        const arr = Array.isArray(keys) ? keys : [keys];
        for (const k of arr) if (k in mock.store) out[k] = mock.store[k];
        if (typeof cb === "function") return void cb(out); // callback form (content.js)
        return Promise.resolve(out); // promise form (storage.js)
      },
      set(obj) {
        Object.assign(mock.store, obj);
        return Promise.resolve();
      },
    },
  },
  cookies: {
    onChanged: { addListener: (fn) => mock.listeners.changed.push(fn) },
    getAll: () => Promise.resolve(mock.cookies.slice()),
    remove: ({ url, name }) => {
      // Match the specific cookie by name + host, like the real API — not just
      // by name (two sites can set a cookie of the same name).
      const host = url ? new URL(url).hostname : null;
      mock.removed.push(name);
      mock.cookies = mock.cookies.filter(
        (c) =>
          !(c.name === name && (!host || c.domain.replace(/^\./, "") === host))
      );
      return Promise.resolve();
    },
  },
  runtime: {
    onMessage: { addListener: (fn) => mock.listeners.message.push(fn) },
  },
};

// src/browser.js reads `globalThis.browser ?? globalThis.chrome` at load time.
globalThis.chrome = api;

// Fire a cookies.onChanged event at every registered background listener and
// wait for the (async) handlers to settle.
export async function fireChanged(cookie, cause = "explicit") {
  await Promise.all(
    mock.listeners.changed.map((fn) => fn({ cookie, removed: false, cause }))
  );
}

// Send a runtime message (e.g. the popup's "sweep") and await the response.
export function sendMessage(msg) {
  return new Promise((resolve) => {
    for (const fn of mock.listeners.message) {
      const keptOpen = fn(msg, {}, resolve);
      if (keptOpen) return; // handler will call resolve() asynchronously
    }
    resolve(undefined);
  });
}

// Minimal cookie factory.
export function cookie(name, domain, extra = {}) {
  return { name, domain, path: "/", secure: true, storeId: "0", ...extra };
}
