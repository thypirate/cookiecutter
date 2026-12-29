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
};

const VALID_SOURCES = new Set(["exact", "vendor", "pattern", "domain", "unknown"]);

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function ownValue(obj, key) {
  return hasOwn(obj, key) ? obj[key] : undefined;
}

function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function copyOwn(obj) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  for (const key of Object.keys(obj)) {
    if (hasOwn(obj, key)) setOwn(out, key, obj[key]);
  }
  return out;
}

function asObject(value) {
  return value && typeof value === "object" ? value : {};
}

export function isKnownCategory(category) {
  return typeof category === "string" && hasOwn(DEFAULT_POLICY, category);
}

const CHOICE_LOCK = "cookie-guardian-choices";

async function withChoiceLock(task) {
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

export async function getState() {
  const {
    policy = {},
    sites = {},
    policyAcks = {},
    siteAcks = {},
    autoReject = true,
  } = await browser.storage.local.get([
    "policy",
    "sites",
    "policyAcks",
    "siteAcks",
    "autoReject",
  ]);
  const storedPolicy =
    policy && typeof policy === "object" ? copyOwn(policy) : {};
  return {
    // Merged view for display only; never treat these defaults as explicit.
    policy: { ...DEFAULT_POLICY, ...storedPolicy },
    // Choices exactly as saved, without defaults.
    storedPolicy,
    sites: asObject(sites),
    policyAcks: asObject(policyAcks),
    siteAcks: asObject(siteAcks),
    autoReject,
  };
}

export async function setAutoReject(on) {
  await browser.storage.local.set({ autoReject: !!on });
}

export async function setGlobalPolicy(category, decision, options = {}) {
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
    ]);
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
    const payload = { policy: nextPolicy };
    if (hadAck) payload.policyAcks = nextAcks;
    await browser.storage.local.set(payload);
    return { ok: true };
  });
}

export async function setSitePolicy(domain, category, decision, options = {}) {
  if (typeof domain !== "string" || !domain) {
    return { ok: false, error: "invalid-domain" };
  }
  if (!isKnownCategory(category)) return { ok: false, error: "unknown-category" };
  if (decision !== "allow" && decision !== "refuse") {
    return { ok: false, error: "invalid-decision" };
  }
  if (category === "necessary" && decision === "refuse") {
    return { ok: false, error: "necessary" };
  }

  return withChoiceLock(async () => {
    const { sites = {}, siteAcks = {} } = await browser.storage.local.get([
      "sites",
      "siteAcks",
    ]);
    const nextSites = copyOwn(sites);
    const currentSite = ownValue(nextSites, domain);
    const nextSite = copyOwn(currentSite);
    const nextAcks = copyOwn(siteAcks);
    const currentAcks = ownValue(nextAcks, domain);
    const nextSiteAcks = copyOwn(currentAcks);

    if (decision === "refuse") {
      const alreadyAcked =
        ownValue(nextSite, category) === "refuse" &&
        ownValue(nextSiteAcks, category) === true;
      if (!alreadyAcked && options?.acknowledge !== true) {
        return { ok: false, needsWarning: true };
      }
      setOwn(nextSite, category, "refuse");
      setOwn(nextSiteAcks, category, true);
      setOwn(nextSites, domain, nextSite);
      setOwn(nextAcks, domain, nextSiteAcks);
      await browser.storage.local.set({
        sites: nextSites,
        siteAcks: nextAcks,
      });
      return { ok: true };
    }

    setOwn(nextSite, category, "allow");
    const hadAck =
      hasOwn(currentAcks, category) || hasOwn(nextAcks, domain);
    if (hasOwn(nextSiteAcks, category)) delete nextSiteAcks[category];
    setOwn(nextSites, domain, nextSite);
    if (Object.keys(nextSiteAcks).length > 0) {
      setOwn(nextAcks, domain, nextSiteAcks);
    } else if (hasOwn(nextAcks, domain)) {
      delete nextAcks[domain];
    }
    const payload = { sites: nextSites };
    if (hadAck) payload.siteAcks = nextAcks;
    await browser.storage.local.set(payload);
    return { ok: true };
  });
}

export async function clearSitePolicy(domain) {
  return withChoiceLock(async () => {
    const { sites = {}, siteAcks = {} } = await browser.storage.local.get([
      "sites",
      "siteAcks",
    ]);
    const nextSites = {};
    if (sites && typeof sites === "object") {
      for (const key of Object.keys(sites)) {
        if (key === domain) continue;
        if (hasOwn(sites, key)) setOwn(nextSites, key, sites[key]);
      }
    }
    const nextAcks = {};
    if (siteAcks && typeof siteAcks === "object") {
      for (const key of Object.keys(siteAcks)) {
        if (key === domain) continue;
        if (hasOwn(siteAcks, key)) setOwn(nextAcks, key, siteAcks[key]);
      }
    }
    await browser.storage.local.set({ sites: nextSites, siteAcks: nextAcks });
    return { ok: true };
  });
}

// Resolve the effective decision for a category on a given site, with the
// stored scope that supplied it. Site wins over global, which wins over the
// built-in default.
export function choiceFor(state, domain, category) {
  if (!isKnownCategory(category)) {
    return { decision: undefined, origin: "default" };
  }
  const sites = state && state.sites;
  const site = ownValue(sites, domain);
  if (site && typeof site === "object" && hasOwn(site, category)) {
    const decision = site[category];
    if (decision === "allow" || decision === "refuse") {
      return { decision, origin: "site" };
    }
    return { decision: undefined, origin: "site" };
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
export function decisionFor(state, domain, category) {
  return choiceFor(state, domain, category).decision;
}

function hasAcknowledgement(state, origin, domain, category) {
  if (origin === "site") {
    const siteAcks = ownValue(state && state.siteAcks, domain);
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
// Inputs: current state, site key and the result of classify().
export function decide(state, domain, info) {
  const category = info && info.category;
  const source = info && info.source;
  const choice = choiceFor(state, domain, category);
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
    explicit && hasAcknowledgement(state, origin, domain, category);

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

// Reduce a cookie's domain (".foo.example.com") to its registrable base
// ("example.com"). Good enough for grouping; not a full PSL implementation.
export function baseDomain(host) {
  const clean = (host || "").replace(/^\./, "").toLowerCase();
  const parts = clean.split(".");
  if (parts.length <= 2) return clean;
  // Handle the common two-level public suffixes (co.uk, com.br, ...).
  const twoLevel = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/;
  const lastTwo = parts.slice(-2).join(".");
  if (twoLevel.test(lastTwo)) return parts.slice(-3).join(".");
  return lastTwo;
}
