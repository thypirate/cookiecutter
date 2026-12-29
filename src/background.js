// Enforcement worker: whenever a cookie is set, decide whether the shared
// policy says to keep it or remove it, and sweep only when the popup asks.
import browser from "./browser.js";
import { classify } from "./cookie-db.js";
import {
  baseDomain,
  choiceFor,
  decide,
  getState,
  isKnownCategory,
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

browser.cookies.onChanged.addListener(async ({ cookie, removed, cause }) => {
  // Only act when a cookie is freshly written. Ignore removal events and
  // non-explicit causes to avoid loops.
  if (removed) return;
  if (cause && cause !== "explicit") return;

  const info = classify(cookie);
  const domain = baseDomain(cookie.domain);
  let state;
  try {
    state = await getState();
  } catch {
    return;
  }
  const decision = decide(state, domain, info);
  if (decision.action === "delete") {
    await removeCookie(cookie);
  }
});

async function sweep(domain, category) {
  if (typeof domain !== "string" || !domain) return zeroResult();
  if (!isKnownCategory(category) || category === "necessary") {
    return zeroResult();
  }

  // Reread the saved choice; stop unless this site/category is explicitly
  // refused. Never trust a choice or classification from the message.
  let state;
  try {
    state = await getState();
  } catch {
    return errorResult();
  }
  const choice = choiceFor(state, domain, category);
  if (
    (choice.origin !== "site" && choice.origin !== "global") ||
    choice.decision !== "refuse"
  ) {
    return zeroResult();
  }

  const result = zeroResult();
  let all;
  try {
    all = await browser.cookies.getAll({});
  } catch {
    return errorResult(result);
  }
  for (const cookie of all) {
    if (baseDomain(cookie.domain) !== domain) continue;
    const info = classify(cookie);
    if (info.category !== category) continue;
    const decision = decide(state, domain, info);
    if (decision.action === "delete") {
      let freshState;
      try {
        freshState = await getState();
      } catch {
        return errorResult(result);
      }
      const freshChoice = choiceFor(freshState, domain, category);
      if (
        (freshChoice.origin !== "site" && freshChoice.origin !== "global") ||
        freshChoice.decision !== "refuse"
      ) {
        return result;
      }
      const freshDecision = decide(freshState, domain, info);
      if (freshDecision.action === "delete") {
        const outcome = await removeCookie(cookie);
        if (outcome === "removed") result.removed++;
        else result.failed++;
      } else {
        result.kept++;
      }
    } else {
      result.kept++;
    }
  }
  return result;
}

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "sweep") return;
  if (!isPopupSender(sender)) {
    sendResponse(zeroResult());
    return;
  }
  sweep(msg.domain, msg.category)
    .then((result) => sendResponse(result))
    .catch(() => sendResponse(errorResult()));
  return true; // keep the channel open for the async response
});
