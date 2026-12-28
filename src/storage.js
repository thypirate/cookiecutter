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

export async function getState() {
  const {
    policy = {},
    sites = {},
    autoReject = true,
  } = await browser.storage.local.get(["policy", "sites", "autoReject"]);
  return {
    policy: { ...DEFAULT_POLICY, ...(policy && typeof policy === "object" ? policy : {}) },
    sites: sites && typeof sites === "object" ? sites : {},
    autoReject,
  };
}

export async function setAutoReject(on) {
  await browser.storage.local.set({ autoReject: !!on });
}

export async function setGlobalPolicy(category, decision) {
  const { policy } = await browser.storage.local.get(["policy"]);
  const next = copyOwn(policy);
  setOwn(next, category, decision);
  await browser.storage.local.set({ policy: next });
}

export async function setSitePolicy(domain, category, decision) {
  const { sites } = await browser.storage.local.get(["sites"]);
  const nextSites = copyOwn(sites);
  const currentSite = ownValue(nextSites, domain);
  const nextSite = copyOwn(currentSite);
  setOwn(nextSite, category, decision);
  setOwn(nextSites, domain, nextSite);
  await browser.storage.local.set({ sites: nextSites });
}

export async function clearSitePolicy(domain) {
  const { sites } = await browser.storage.local.get(["sites"]);
  const nextSites = {};
  if (sites && typeof sites === "object") {
    for (const key of Object.keys(sites)) {
      if (key === domain) continue;
      if (hasOwn(sites, key)) setOwn(nextSites, key, sites[key]);
    }
  }
  await browser.storage.local.set({ sites: nextSites });
}

// Resolve the effective decision for a category on a given domain:
// a per-site choice wins over the global policy.
export function decisionFor(state, domain, category) {
  const sites = state && state.sites;
  const site = ownValue(sites, domain);
  if (site && typeof site === "object" && hasOwn(site, category)) {
    const decision = site[category];
    if (decision) return decision;
  }
  const policy = state && state.policy;
  if (hasOwn(policy, category)) return policy[category];
  return undefined;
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
