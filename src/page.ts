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

export function storeOf(stores: unknown, tabId: number): string | null {
  if (!Array.isArray(stores)) return null;
  const matching = stores.filter(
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
