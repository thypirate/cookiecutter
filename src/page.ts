// Shared page helpers for the popup and the worker: which page the popup
// showed, which cookie store lists a tab, and own message fields.

export function ownFields(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const key of Object.keys(value)) out[key] = (value as Record<string, unknown>)[key];
  return out;
}

export function pageOf(tab: unknown): Page | null {
  if (!tab || typeof tab !== "object") return null;
  if (!Number.isInteger((tab as Record<string, unknown>).id as number)) return null;
  if (typeof (tab as Record<string, unknown>).url !== "string" || !(tab as Record<string, unknown>).url) return null;
  let url: URL;
  try {
    url = new URL((tab as Record<string, unknown>).url as string);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return {
    tabId: (tab as Record<string, unknown>).id as number,
    scheme: url.protocol.slice(0, -1) as "http" | "https",
    host: url.hostname,
  };
}

export function isPartitioned(cookie: unknown): boolean {
  if (!cookie || typeof cookie !== "object") return false;
  const key = (cookie as Record<string, unknown>).partitionKey;
  return key !== undefined && key !== null;
}

export function hasWholeKey(cookie: unknown): boolean {
  if (!cookie || typeof cookie !== "object") return false;
  if (!isPartitioned(cookie)) return true;
  const key = Reflect.get(cookie, "partitionKey");
  if (!key || typeof key !== "object" || Array.isArray(key)) return false;
  const whole = ownFields(key);
  return (
    Object.prototype.hasOwnProperty.call(whole, "topLevelSite") &&
    Object.prototype.hasOwnProperty.call(whole, "hasCrossSiteAncestor") &&
    typeof whole.topLevelSite === "string" &&
    Boolean(whole.topLevelSite) &&
    typeof whole.hasCrossSiteAncestor === "boolean"
  );
}

export function isOwnPartition(page: unknown, cookie: unknown): boolean {
  if (!page || typeof page !== "object") return false;
  const scheme = (page as Record<string, unknown>).scheme;
  const host = (page as Record<string, unknown>).host;
  if (scheme !== "http" && scheme !== "https") return false;
  if (typeof host !== "string" || !host) return false;
  if (!isPartitioned(cookie)) return false;
  const key = (cookie as Record<string, unknown>).partitionKey;
  if (typeof key !== "object" || Array.isArray(key)) return false;
  if (!Object.prototype.hasOwnProperty.call(key, "hasCrossSiteAncestor")) {
    return false;
  }
  if ((key as Record<string, unknown>).hasCrossSiteAncestor !== false) return false;
  if (!Object.prototype.hasOwnProperty.call(key, "topLevelSite")) {
    return false;
  }
  const topLevelSite = (key as Record<string, unknown>).topLevelSite;
  if (typeof topLevelSite !== "string") return false;
  const prefix = `${scheme}://`;
  if (!topLevelSite.startsWith(prefix)) return false;
  const siteHost = topLevelSite.slice(prefix.length);
  if (!siteHost) return false;
  if (host === siteHost) return true;
  return host.endsWith(`.${siteHost}`);
}

export function storeOf(stores: unknown, tabId: number): string | null {
  if (!Array.isArray(stores)) return null;
  const matching = (stores as unknown[]).filter(
    (store) =>
      store &&
      typeof store === "object" &&
      Array.isArray((store as Record<string, unknown>).tabIds) &&
      ((store as Record<string, unknown>).tabIds as unknown[]).includes(tabId)
  );
  if (matching.length !== 1) return null;
  const id = (matching[0] as Record<string, unknown>).id;
  if (typeof id !== "string" || !id) return null;
  return id;
}
