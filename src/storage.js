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
  unknown: "refuse",
};

export async function getState() {
  const {
    policy = {},
    sites = {},
    networkBlocking = true,
    autoReject = true,
  } = await browser.storage.local.get([
    "policy",
    "sites",
    "networkBlocking",
    "autoReject",
  ]);
  return {
    policy: { ...DEFAULT_POLICY, ...policy },
    sites,
    networkBlocking,
    autoReject,
  };
}

export async function setNetworkBlocking(on) {
  await browser.storage.local.set({ networkBlocking: !!on });
}

export async function setAutoReject(on) {
  await browser.storage.local.set({ autoReject: !!on });
}

export async function setGlobalPolicy(category, decision) {
  const { policy } = await getState();
  policy[category] = decision;
  await browser.storage.local.set({ policy });
}

export async function setSitePolicy(domain, category, decision) {
  const { sites } = await getState();
  const site = sites[domain] ?? {};
  site[category] = decision;
  sites[domain] = site;
  await browser.storage.local.set({ sites });
}

export async function clearSitePolicy(domain) {
  const { sites } = await getState();
  delete sites[domain];
  await browser.storage.local.set({ sites });
}

// Resolve the effective decision for a category on a given domain:
// a per-site choice wins over the global policy.
export function decisionFor(state, domain, category) {
  const site = state.sites[domain];
  if (site && site[category]) return site[category];
  return state.policy[category];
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
