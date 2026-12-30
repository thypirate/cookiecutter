// Enforcement worker: whenever a cookie is set, decide whether the shared
// policy says to keep it or remove it. The popup only asks: the worker checks
// the sender and the open page before it saves a choice or sweeps.
import browser from "./browser.js";
import { classify } from "./cookie-db.js";
import {
  isPartitioned,
  ownFields,
  pageOf,
  storeOf,
} from "./page.js";
import {
  choiceFor,
  cookieKey,
  covers,
  decide,
  getState,
  isKnownCategory,
  setSitePolicy,
  siteKeys,
} from "./storage.js";

const POPUP_PATH = "src/popup.html";

function zeroResult() {
  return { removed: 0, kept: 0, failed: 0 };
}

function errorResult(result = zeroResult()) {
  return { ...result, error: true };
}

function isPopupSender(sender) {
  if (!sender || sender.id !== browser.runtime.id) return false;
  if (typeof sender.url !== "string" || !sender.url) return false;
  const cut = sender.url.search(/[?#]/);
  const address = cut === -1 ? sender.url : sender.url.slice(0, cut);
  return address === browser.runtime.getURL(POPUP_PATH);
}

function urlForCookie(cookie) {
  const host = cookie.domain.replace(/^\./, "");
  const protocol = cookie.secure ? "https" : "http";
  return `${protocol}://${host}${cookie.path || "/"}`;
}

async function removeCookie(cookie) {
  try {
    const details = await browser.cookies.remove({
      url: urlForCookie(cookie),
      name: cookie.name,
      storeId: cookie.storeId,
    });
    return details ? "removed" : "failed";
  } catch {
    return "failed";
  }
}

// Read the stores first and the tab last, so the tab is fresh when it is
// compared with the page the popup showed.
async function checkPage(msg) {
  if (!Number.isInteger(msg.tabId)) return "changed";
  let stores;
  try {
    stores = await browser.cookies.getAllCookieStores();
  } catch {
    return "error";
  }
  let tab;
  try {
    tab = await browser.tabs.get(msg.tabId);
  } catch {
    return "changed";
  }
  if (!tab) return "changed";
  if (tab.active !== true) return "changed";
  if (tab.incognito !== false) return "changed";
  const page = pageOf(tab);
  if (!page) return "changed";
  if (page.tabId !== msg.tabId) return "changed";
  if (page.scheme !== msg.scheme || page.host !== msg.host) return "changed";
  const storeId = storeOf(stores, page.tabId);
  if (storeId === null) return "changed";
  if (storeId !== msg.storeId) return "changed";
  return "ok";
}

browser.cookies.onChanged.addListener(async ({ cookie, removed, cause }) => {
  // Only act when a cookie is freshly written. Ignore removal events and
  // non-explicit causes to avoid loops.
  if (removed) return;
  if (cause && cause !== "explicit") return;
  if (typeof cookie?.storeId !== "string" || !cookie.storeId) return;
  if (isPartitioned(cookie)) return;

  const info = classify(cookie);
  const place = { storeId: cookie.storeId, key: cookieKey(cookie) };
  let state;
  try {
    state = await getState();
  } catch {
    return;
  }
  const decision = decide(state, place, info);
  if (decision.action === "delete") {
    await removeCookie(cookie);
  }
});

async function handleChoose(msg, sender) {
  if (!isPopupSender(sender)) {
    return { ok: false, error: "not-allowed" };
  }
  const page = await checkPage(msg);
  if (page === "error") return { ok: false, error: "error" };
  if (page !== "ok") return { ok: false, error: "page-changed" };
  try {
    return await setSitePolicy(
      { storeId: msg.storeId, host: msg.host },
      msg.category,
      msg.decision,
      { acknowledge: msg.acknowledge === true }
    );
  } catch {
    return { ok: false, error: "error" };
  }
}

async function sweep(msg, sender) {
  if (!isPopupSender(sender)) return zeroResult();
  const { storeId, host, category } = msg;
  if (typeof storeId !== "string" || !storeId) return zeroResult();
  const keys = siteKeys(host);
  if (keys.length === 0) return zeroResult();
  if (!isKnownCategory(category) || category === "necessary") {
    return zeroResult();
  }
  const page = await checkPage(msg);
  if (page === "error") return errorResult();
  if (page !== "ok") return { ...zeroResult(), pageChanged: true };

  const ownPlace = { storeId, key: keys[0] };
  const isExplicitRefuse = (currentState) => {
    const choice = choiceFor(currentState, ownPlace, category);
    return (
      (choice.origin === "site" || choice.origin === "global") &&
      choice.decision === "refuse"
    );
  };

  // Reread the saved choice; stop unless the host's own key is explicitly
  // refused. Never trust a choice or classification from the message.
  let state;
  try {
    state = await getState();
  } catch {
    return errorResult();
  }
  if (!isExplicitRefuse(state)) return zeroResult();

  const result = zeroResult();
  let all;
  try {
    all = await browser.cookies.getAll({ storeId });
  } catch {
    return errorResult(result);
  }
  for (const cookie of all) {
    if (!cookie || cookie.storeId !== storeId) continue;
    if (isPartitioned(cookie)) continue;
    if (!covers(host, cookie)) continue;
    const info = classify(cookie);
    if (info.category !== category) continue;
    const place = { storeId, key: cookieKey(cookie) };
    const decision = decide(state, place, info);
    if (decision.action !== "delete") {
      result.kept++;
      continue;
    }
    let freshState;
    try {
      freshState = await getState();
    } catch {
      return errorResult(result);
    }
    if (!isExplicitRefuse(freshState)) return result;
    // A default Refuse never deletes in a sweep: the cookie's own key must
    // also be an explicit site or global Refuse.
    const ownChoice = choiceFor(freshState, place, category);
    if (
      (ownChoice.origin !== "site" && ownChoice.origin !== "global") ||
      ownChoice.decision !== "refuse"
    ) {
      result.kept++;
      continue;
    }
    const freshDecision = decide(freshState, place, info);
    if (freshDecision.action === "delete") {
      const outcome = await removeCookie(cookie);
      if (outcome === "removed") result.removed++;
      else result.failed++;
    } else {
      result.kept++;
    }
  }
  return result;
}

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const message = ownFields(msg);
  const safeSender = ownFields(sender);
  if (!message.type) return;
  if (message.type === "choose") {
    handleChoose(message, safeSender)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, error: "error" }));
    return true; // keep the channel open for the async response
  }
  if (message.type !== "sweep") return;
  sweep(message, safeSender)
    .then((result) => sendResponse(result))
    .catch(() => sendResponse(errorResult()));
  return true; // keep the channel open for the async response
});
