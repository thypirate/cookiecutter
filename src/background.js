// Enforcement worker: whenever a cookie is set, decide whether the user has
// refused its category for that site and, if so, remove it immediately.
import browser from "./browser.js";
import { classify } from "./cookie-db.js";
import { getState, decisionFor, baseDomain } from "./storage.js";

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
