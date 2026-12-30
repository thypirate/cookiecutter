// Shared page helpers for the popup and the worker: which page the popup
// showed, which cookie store lists a tab, and own message fields.

export function ownFields(value) {
  const out = Object.create(null);
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const key of Object.keys(value)) out[key] = value[key];
  return out;
}

export function pageOf(tab) {
  if (!tab || typeof tab !== "object") return null;
  if (!Number.isInteger(tab.id)) return null;
  if (typeof tab.url !== "string" || !tab.url) return null;
  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return {
    tabId: tab.id,
    scheme: url.protocol.slice(0, -1),
    host: url.hostname,
  };
}

export function storeOf(stores, tabId) {
  if (!Array.isArray(stores)) return null;
  const matching = stores.filter(
    (store) =>
      store &&
      typeof store === "object" &&
      Array.isArray(store.tabIds) &&
      store.tabIds.includes(tabId)
  );
  if (matching.length !== 1) return null;
  const id = matching[0].id;
  if (typeof id !== "string" || !id) return null;
  return id;
}
