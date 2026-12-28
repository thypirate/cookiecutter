// Enforcement worker: whenever a cookie is set, decide whether the user has
// refused its category for that site and, if so, remove it immediately.
import browser from "./browser.js";
import { classify } from "./cookie-db.js";
import { getState, decisionFor, baseDomain } from "./storage.js";
import {
  BLOCKABLE,
  domainsForCategory,
  trackerCategory,
  trackerUrlPatterns,
} from "./trackers.js";

// Resource types we block for trackers. main_frame is excluded so a direct
// visit to a tracker domain still loads (rare, but avoids surprises).
const RES = [
  "script", "xmlhttprequest", "image", "sub_frame", "ping",
  "media", "websocket", "font", "stylesheet", "object", "other",
];

function urlForCookie(cookie) {
  const host = cookie.domain.replace(/^\./, "");
  const protocol = cookie.secure ? "https" : "http";
  return `${protocol}://${host}${cookie.path || "/"}`;
}

async function removeCookie(cookie) {
  try {
    await browser.cookies.remove({
      url: urlForCookie(cookie),
      name: cookie.name,
      storeId: cookie.storeId,
    });
  } catch (e) {
    // Cookie may already be gone, or be partitioned in a way we can't touch.
    console.debug("Cookie Guardian: could not remove", cookie.name, e);
  }
}

browser.cookies.onChanged.addListener(async ({ cookie, removed, cause }) => {
  // Only act when a cookie is freshly written. Ignore our own removals and
  // expirations to avoid loops.
  if (removed) return;
  if (cause && cause !== "explicit") return;

  const info = classify(cookie);
  // Never delete cookies we only guessed from the domain — they may be the
  // site's own login/security cookies. Only act on positively-identified ones.
  if (info.inferred) return;

  const state = await getState();
  const domain = baseDomain(cookie.domain);
  const decision = decisionFor(state, domain, info.category);

  if (decision === "refuse") {
    await removeCookie(cookie);
  }
});

// Sweep existing cookies for a domain against the current policy. Called by
// the popup after the user changes a setting so choices apply retroactively.
async function sweep(domain) {
  const state = await getState();
  const all = await browser.cookies.getAll({});
  let removed = 0;
  for (const cookie of all) {
    if (baseDomain(cookie.domain) !== domain) continue;
    const info = classify(cookie);
    if (info.inferred) continue; // see note in onChanged — don't delete guesses
    if (decisionFor(state, domain, info.category) === "refuse") {
      await removeCookie(cookie);
      removed++;
    }
  }
  return removed;
}

browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "sweep" && msg.domain) {
    sweep(msg.domain).then((removed) => sendResponse({ removed }));
    return true; // keep the channel open for the async response
  }
});

// --- Network-level tracker blocking (declarativeNetRequest) -----------------
//
// Cookie deletion happens *after* a tracker has already loaded. Blocking its
// network requests stops it loading at all. We translate the same per-category
// / per-site decisions into block + allow-exception rules.

function buildRules(state) {
  const rules = [];
  let id = 1;
  const sites = state.sites || {};

  for (const category of BLOCKABLE) {
    const requestDomains = domainsForCategory(category);
    if (!requestDomains.length) continue;

    const globallyRefused = state.policy[category] === "refuse";

    if (globallyRefused) {
      // Block everywhere…
      rules.push({
        id: id++,
        priority: 1,
        action: { type: "block" },
        condition: { requestDomains, resourceTypes: RES },
      });
      // …except on sites where the user explicitly allowed this category.
      const allowSites = Object.keys(sites).filter(
        (d) => sites[d][category] === "allow"
      );
      if (allowSites.length) {
        rules.push({
          id: id++,
          priority: 2,
          action: { type: "allow" },
          condition: { requestDomains, initiatorDomains: allowSites, resourceTypes: RES },
        });
      }
    } else {
      // Allowed globally: block only on sites that refuse this category.
      const refuseSites = Object.keys(sites).filter(
        (d) => sites[d][category] === "refuse"
      );
      if (refuseSites.length) {
        rules.push({
          id: id++,
          priority: 2,
          action: { type: "block" },
          condition: { requestDomains, initiatorDomains: refuseSites, resourceTypes: RES },
        });
      }
    }
  }
  return rules;
}

async function rebuildBlockRules() {
  const dnr = browser.declarativeNetRequest;
  if (!dnr?.updateDynamicRules) return; // not supported on this browser

  const state = await getState();
  const addRules = state.networkBlocking ? buildRules(state) : [];

  const existing = await dnr.getDynamicRules();
  await dnr.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules,
  });
}

// Re-derive rules whenever the policy changes or the worker (re)starts.
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.policy || changes.sites || changes.networkBlocking)) {
    rebuildBlockRules();
  }
});
browser.runtime.onInstalled.addListener(rebuildBlockRules);
browser.runtime.onStartup?.addListener(rebuildBlockRules);
rebuildBlockRules();

// --- Blocked-tracker counter + toolbar badge (Privacy Badger style) ---------
//
// declarativeNetRequest blocks silently, so to show a count we *observe* the
// same requests with a non-blocking webRequest listener and tally the ones our
// policy blocks, per tab.

let cachedState = null;
async function refreshState() {
  cachedState = await getState();
}
refreshState();
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local") refreshState();
});

const tabCounts = new Map(); // tabId -> number blocked on the current page

browser.action?.setBadgeBackgroundColor?.({ color: "#f06363" });
if (browser.action?.setBadgeTextColor) {
  browser.action.setBadgeTextColor({ color: "#ffffff" });
}

function paintBadge(tabId) {
  const n = tabCounts.get(tabId) || 0;
  browser.action.setBadgeText({ tabId, text: n ? String(n) : "" });
}

// Resolve the site (document) that initiated a request, across browsers.
function initiatorSite(details) {
  const ref = details.initiator || details.originUrl || details.documentUrl;
  if (!ref) return null;
  try {
    return baseDomain(new URL(ref).hostname);
  } catch {
    return null;
  }
}

function onTrackerRequest(details) {
  if (details.tabId < 0 || !cachedState || !cachedState.networkBlocking) return;
  let host;
  try {
    host = new URL(details.url).hostname;
  } catch {
    return;
  }
  const category = trackerCategory(host);
  if (!category) return;

  const site = initiatorSite(details);
  const decision = site
    ? decisionFor(cachedState, site, category)
    : cachedState.policy[category];
  if (decision !== "refuse") return;

  tabCounts.set(details.tabId, (tabCounts.get(details.tabId) || 0) + 1);
  paintBadge(details.tabId);
}

if (browser.webRequest?.onBeforeRequest) {
  browser.webRequest.onBeforeRequest.addListener(onTrackerRequest, {
    urls: trackerUrlPatterns(),
  });
}

// Reset a tab's count when it navigates to a new page.
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    tabCounts.set(tabId, 0);
    paintBadge(tabId);
  }
});
browser.tabs.onRemoved.addListener((tabId) => tabCounts.delete(tabId));

// Let the popup read the live count for the active tab.
browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "getCount" && typeof msg.tabId === "number") {
    sendResponse({ count: tabCounts.get(msg.tabId) || 0 });
  }
});
