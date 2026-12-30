// Shared persistence + decision logic, used by both the popup and the
// background worker so they never disagree on what's allowed.
import browser from "./browser.js";

// What to do with a category when the user hasn't said otherwise.
export const DEFAULT_POLICY = {
  necessary: "allow",
  functional: "allow",
  analytics: "refuse",
  advertising: "refuse",
  social: "refuse",
  unknown: "allow",
} satisfies Record<Category, Decision>;

const VALID_SOURCES = new Set<unknown>(["exact", "vendor", "pattern", "domain", "unknown"]);

// Arrays are never valid maps, at any level.
function hasOwn(obj: unknown, key: PropertyKey): obj is UnknownRecord {
  return (
    Boolean(obj) &&
    !Array.isArray(obj) &&
    Object.prototype.hasOwnProperty.call(obj, key)
  );
}

function ownValue(obj: unknown, key: string): unknown {
  return hasOwn(obj, key) ? obj[key] : undefined;
}

function setOwn(obj: UnknownRecord, key: string, value: unknown): void {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function copyOwn(obj: unknown): UnknownRecord {
  const out: UnknownRecord = {};
  if (!obj || typeof obj !== "object") return out;
  for (const key of Object.keys(obj)) {
    if (hasOwn(obj, key)) setOwn(out, key, obj[key]);
  }
  return out;
}

function copyStoreMap(value: unknown): UnknownRecord {
  const out: UnknownRecord = {};
  if (!value || typeof value !== "object") return out;
  for (const storeId of Object.keys(value)) {
    if (!hasOwn(value, storeId)) continue;
    const inner: UnknownRecord = {};
    const source = asObject(value[storeId]);
    for (const key of Object.keys(source)) {
      if (!hasOwn(source, key)) continue;
      setOwn(inner, key, copyOwn(source[key]));
    }
    setOwn(out, storeId, inner);
  }
  return out;
}

// Arrays are never valid maps, at any level.
function asObject(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

export function isKnownCategory(category: unknown): category is Category {
  return typeof category === "string" && hasOwn(DEFAULT_POLICY, category);
}

const CHOICE_LOCK = "cookie-cutter-choices";

async function withChoiceLock<T>(task: () => Promise<T>) {
  const locks =
    typeof navigator !== "undefined" && navigator ? navigator.locks : null;
  if (!locks || typeof locks.request !== "function") {
    return { ok: false, error: "lock-unavailable" };
  }
  let entered = false;
  try {
    return await locks.request(CHOICE_LOCK, async () => {
      entered = true;
      return await task();
    });
  } catch (error) {
    if (!entered) return { ok: false, error: "lock-unavailable" };
    throw error;
  }
}

export async function getState(): Promise<SavedState> {
  const {
    policy = {},
    siteChoices = {},
    siteChoiceAcks = {},
    policyAcks = {},
    autoReject = true,
  } = await browser.storage.local.get([
    "policy",
    "siteChoices",
    "siteChoiceAcks",
    "policyAcks",
    "autoReject",
  ]) as UnknownRecord;
  const storedPolicy =
    policy && typeof policy === "object" ? copyOwn(policy) : {};
  return {
    // Merged view for display only; never treat these defaults as explicit.
    policy: { ...DEFAULT_POLICY, ...storedPolicy },
    // Choices exactly as saved, without defaults.
    storedPolicy,
    siteChoices: asObject(siteChoices),
    siteChoiceAcks: asObject(siteChoiceAcks),
    policyAcks: asObject(policyAcks),
    autoReject,
  };
}

export async function setAutoReject(on: unknown): Promise<void> {
  await browser.storage.local.set({ autoReject: !!on });
}

export async function setGlobalPolicy(
  category: unknown,
  decision: unknown,
  options: { acknowledge?: unknown } = {}
) {
  if (!isKnownCategory(category)) return { ok: false, error: "unknown-category" };
  if (decision !== "allow" && decision !== "refuse") {
    return { ok: false, error: "invalid-decision" };
  }
  if (category === "necessary" && decision === "refuse") {
    return { ok: false, error: "necessary" };
  }

  return withChoiceLock(async () => {
    const { policy = {}, policyAcks = {} } = await browser.storage.local.get([
      "policy",
      "policyAcks",
    ]) as UnknownRecord;
    const nextPolicy = copyOwn(policy);
    const nextAcks = copyOwn(policyAcks);

    if (decision === "refuse") {
      const alreadyAcked =
        ownValue(nextPolicy, category) === "refuse" &&
        ownValue(nextAcks, category) === true;
      if (!alreadyAcked && options?.acknowledge !== true) {
        return { ok: false, needsWarning: true };
      }
      setOwn(nextPolicy, category, "refuse");
      setOwn(nextAcks, category, true);
      await browser.storage.local.set({
        policy: nextPolicy,
        policyAcks: nextAcks,
      });
      return { ok: true };
    }

    setOwn(nextPolicy, category, "allow");
    const hadAck = hasOwn(nextAcks, category);
    if (hadAck) delete nextAcks[category];
    const payload: { policy: UnknownRecord; policyAcks?: UnknownRecord } = { policy: nextPolicy };
    if (hadAck) payload.policyAcks = nextAcks;
    await browser.storage.local.set(payload);
    return { ok: true };
  });
}

function validPlace(
  place: unknown
): (HostPlace & { keys: string[] }) | null {
  if (!place || typeof place !== "object") return null;
  if (typeof (place as UnknownRecord).storeId !== "string" || !(place as UnknownRecord).storeId) return null;
  const keys = siteKeys((place as UnknownRecord).host);
  if (keys.length === 0) return null;
  return { storeId: (place as UnknownRecord).storeId as string, host: (place as UnknownRecord).host as string, keys };
}

export async function setSitePolicy(
  place: unknown,
  category: unknown,
  decision: unknown,
  options: { acknowledge?: unknown } = {}
) {
  const target = validPlace(place);
  if (!target) return { ok: false, error: "invalid-site" };
  if (!isKnownCategory(category)) return { ok: false, error: "unknown-category" };
  if (decision !== "allow" && decision !== "refuse") {
    return { ok: false, error: "invalid-decision" };
  }
  if (category === "necessary" && decision === "refuse") {
    return { ok: false, error: "necessary" };
  }

  return withChoiceLock(async () => {
    const { siteChoices = {}, siteChoiceAcks = {} } =
      await browser.storage.local.get(["siteChoices", "siteChoiceAcks"]) as UnknownRecord;
    const nextChoices = copyStoreMap(siteChoices);
    const nextAcks = copyStoreMap(siteChoiceAcks);
    const storeChoices = asObject(ownValue(nextChoices, target.storeId));
    const storeAcks = asObject(ownValue(nextAcks, target.storeId));

    if (decision === "refuse") {
      let allAcked = true;
      for (const key of target.keys) {
        const site = ownValue(storeChoices, key);
        const acks = ownValue(storeAcks, key);
        if (
          ownValue(site, category) !== "refuse" ||
          ownValue(acks, category) !== true
        ) {
          allAcked = false;
          break;
        }
      }
      if (!allAcked && options?.acknowledge !== true) {
        return { ok: false, needsWarning: true };
      }
      for (const key of target.keys) {
        const nextSite = copyOwn(ownValue(storeChoices, key));
        setOwn(nextSite, category, "refuse");
        setOwn(storeChoices, key, nextSite);
        const nextSiteAcks = copyOwn(ownValue(storeAcks, key));
        setOwn(nextSiteAcks, category, true);
        setOwn(storeAcks, key, nextSiteAcks);
      }
      setOwn(nextChoices, target.storeId, storeChoices);
      setOwn(nextAcks, target.storeId, storeAcks);
      await browser.storage.local.set({
        siteChoices: nextChoices,
        siteChoiceAcks: nextAcks,
      });
      return { ok: true };
    }

    let acksChanged = false;
    for (const key of target.keys) {
      const nextSite = copyOwn(ownValue(storeChoices, key));
      setOwn(nextSite, category, "allow");
      setOwn(storeChoices, key, nextSite);
      const currentAcks = ownValue(storeAcks, key);
      if (hasOwn(currentAcks, category)) {
        const nextSiteAcks = copyOwn(currentAcks);
        delete nextSiteAcks[category];
        if (Object.keys(nextSiteAcks).length > 0) {
          setOwn(storeAcks, key, nextSiteAcks);
        } else if (hasOwn(storeAcks, key)) {
          delete storeAcks[key];
        }
        acksChanged = true;
      }
    }
    setOwn(nextChoices, target.storeId, storeChoices);
    const payload: {
      siteChoices: UnknownRecord;
      siteChoiceAcks?: UnknownRecord;
    } = { siteChoices: nextChoices };
    if (acksChanged) {
      if (Object.keys(storeAcks).length > 0) {
        setOwn(nextAcks, target.storeId, storeAcks);
      } else if (hasOwn(nextAcks, target.storeId)) {
        delete nextAcks[target.storeId];
      }
      payload.siteChoiceAcks = nextAcks;
    }
    await browser.storage.local.set(payload);
    return { ok: true };
  });
}

export async function clearSitePolicy(place: unknown) {
  const target = validPlace(place);
  if (!target) return { ok: false, error: "invalid-site" };
  return withChoiceLock(async () => {
    const { siteChoices = {}, siteChoiceAcks = {} } =
      await browser.storage.local.get(["siteChoices", "siteChoiceAcks"]) as UnknownRecord;
    const nextChoices = copyStoreMap(siteChoices);
    const nextAcks = copyStoreMap(siteChoiceAcks);
    for (const map of [nextChoices, nextAcks]) {
      const store = ownValue(map, target.storeId);
      if (!store || typeof store !== "object") continue;
      for (const key of target.keys) {
        if (hasOwn(store, key)) delete store[key];
      }
    }
    await browser.storage.local.set({
      siteChoices: nextChoices,
      siteChoiceAcks: nextAcks,
    });
    return { ok: true };
  });
}

// Resolve the effective decision for a category on a given key, with the
// stored scope that supplied it. Site wins over global, which wins over the
// built-in default.
export function choiceFor(
  state: SavedState,
  place: unknown,
  category: unknown
): Choice {
  if (!isKnownCategory(category)) {
    return { decision: undefined, origin: "default" };
  }
  if (place && typeof place === "object") {
    const storeId = (place as UnknownRecord).storeId;
    const key = (place as UnknownRecord).key;
    if (
      typeof storeId === "string" &&
      storeId &&
      typeof key === "string" &&
      key
    ) {
      const store = ownValue(state && state.siteChoices, storeId);
      const site = ownValue(store, key);
      if (site && typeof site === "object" && hasOwn(site, category)) {
        const decision = site[category];
        if (decision === "allow" || decision === "refuse") {
          return { decision, origin: "site" };
        }
        return { decision: undefined, origin: "site" };
      }
    }
  }
  const stored = state && state.storedPolicy;
  if (stored && typeof stored === "object" && hasOwn(stored, category)) {
    const decision = stored[category];
    if (decision === "allow" || decision === "refuse") {
      return { decision, origin: "global" };
    }
    return { decision: undefined, origin: "global" };
  }
  return { decision: DEFAULT_POLICY[category], origin: "default" };
}

// Kept for callers that only need the effective allow/refuse value.
export function decisionFor(
  state: SavedState,
  place: unknown,
  category: unknown
): Decision | undefined {
  return choiceFor(state, place, category).decision;
}

function hasAcknowledgement(
  state: SavedState,
  origin: Choice["origin"],
  place: { storeId: string; key: string },
  category: Category
): boolean {
  if (origin === "site") {
    const store = ownValue(state && state.siteChoiceAcks, place.storeId);
    const siteAcks = ownValue(store, place.key);
    return (
      Boolean(siteAcks) &&
      typeof siteAcks === "object" &&
      ownValue(siteAcks, category) === true
    );
  }
  if (origin === "global") {
    return ownValue(state && state.policyAcks, category) === true;
  }
  return false;
}

// The single decision shared by popup display, cookie events and sweeps.
// Inputs: current state, place { storeId, key } and the result of classify().
export function decide(
  state: SavedState,
  place: unknown,
  info: DecisionInfo
): DecisionOutcome {
  const category = info && info.category;
  const source = info && info.source;
  if (
    !place ||
    typeof place !== "object" ||
    typeof (place as UnknownRecord).key !== "string" ||
    !(place as UnknownRecord).key
  ) {
    return { action: "keep", origin: "default", reason: "unknown-site" };
  }
  const choice = choiceFor(state, place, category);
  const origin = choice.origin;

  if (!isKnownCategory(category)) {
    return { action: "keep", origin, reason: "unknown-category" };
  }
  if (category === "necessary") {
    return { action: "keep", origin, reason: "necessary" };
  }
  if (choice.decision === "allow") {
    return { action: "keep", origin, reason: "allowed" };
  }
  if (!VALID_SOURCES.has(source)) {
    return { action: "keep", origin, reason: "unknown-source" };
  }
  if (choice.decision !== "refuse") {
    return { action: "keep", origin, reason: "unknown-decision" };
  }

  const explicit = origin === "site" || origin === "global";
  const acknowledged =
    explicit && hasAcknowledgement(state, origin, place as { storeId: string; key: string }, category);

  if (source === "exact" || source === "vendor") {
    return { action: "delete", origin, reason: "confirmed" };
  }
  if (source === "pattern") {
    if (acknowledged) return { action: "delete", origin, reason: "confirmed" };
    return { action: "keep", origin, reason: "name-guess" };
  }
  if (source === "domain") {
    return { action: "keep", origin, reason: "domain-guess" };
  }
  // source === "unknown"
  if (acknowledged) return { action: "delete", origin, reason: "confirmed" };
  return { action: "keep", origin, reason: "unidentified" };
}

// A usable host is lower case, equals URL's hostname of itself, and has no
// empty label except after one final dot.
function usableHost(host: unknown): string | null {
  if (typeof host !== "string" || !host) return null;
  if (host !== host.toLowerCase()) return null;
  const scheme = "https";
  let parsed;
  try {
    parsed = new URL(`${scheme}://${host}/`);
  } catch {
    return null;
  }
  if (parsed.hostname !== host) return null;
  const labels = host.split(".");
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] === "" && i !== labels.length - 1) return null;
  }
  return host;
}

function isIpHost(host: string): boolean {
  if (host.startsWith("[") && host.endsWith("]")) return true;
  const labels = host.split(".");
  return (
    labels.length === 4 &&
    labels.every((label) => /^\d{1,3}$/.test(label) && Number(label) <= 255)
  );
}

// The keys a site choice is saved under, in order: the host itself, its dot
// key and each parent at a dot. A final dot stays on every key. IPs and single
// labels only use themselves.
export function siteKeys(host: unknown): string[] {
  if (usableHost(host) === null) return [];
  const finalDot = (host as string).endsWith(".");
  const trimmed = finalDot ? (host as string).slice(0, -1) : (host as string);
  const labels = trimmed.split(".");
  if (isIpHost(trimmed) || labels.length === 1) return [host as string];
  const suffix = finalDot ? "." : "";
  const keys: string[] = [host as string, "." + (host as string)];
  for (let i = 1; i < labels.length - 1; i++) {
    keys.push("." + labels.slice(i).join(".") + suffix);
  }
  return keys;
}

// One key for a cookie: the host for host-only cookies, a leading dot for
// shared ones. An unusable domain or shared IP gives null.
export function cookieKey(cookie: SafeCookie): string | null {
  if (!cookie || typeof cookie.domain !== "string") return null;
  const raw = cookie.domain;
  const host = raw.startsWith(".") ? raw.slice(1) : raw;
  if (usableHost(host) === null) return null;
  const hostOnly =
    typeof cookie.hostOnly === "boolean" ? cookie.hostOnly : !raw.startsWith(".");
  if (hostOnly) return host;
  if (!siteKeys(host).includes("." + host)) return null;
  return "." + host;
}

// A cookie is covered by a host when one of the host's keys matches the
// cookie's key. The path is ignored.
export function covers(host: string, cookie: SafeCookie): boolean {
  const key = cookieKey(cookie);
  if (key === null) return false;
  return siteKeys(host).includes(key);
}
