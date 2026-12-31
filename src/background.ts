// Enforcement worker: whenever a cookie is set, decide whether the shared
// policy says to keep it or remove it. The popup only asks: the worker checks
// the sender and the open page before it saves a choice or sweeps.
import browser from "./browser.js";
import { classify } from "./cookie-db.js";
import {
  hasWholeKey,
  isOwnPartition,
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
  withChoiceLock,
} from "./storage.js";

const POPUP_PATH = "src/popup.html";

type PageCheck = "ok" | "changed" | "error";

function zeroResult(): SweepAnswer {
  return { removed: 0, kept: 0, failed: 0 };
}

function errorResult(result: SweepAnswer = zeroResult()): SweepAnswer {
  return { ...result, error: true };
}

function isPopupSender(sender: UnknownRecord): boolean {
  if (!sender || sender.id !== browser.runtime.id) return false;
  if (typeof sender.url !== "string" || !sender.url) return false;
  const cut = sender.url.search(/[?#]/);
  const address = cut === -1 ? sender.url : sender.url.slice(0, cut);
  return address === browser.runtime.getURL(POPUP_PATH);
}

function urlForCookie(cookie: SafeCookie): string {
  const host = cookie.domain.replace(/^\./, "");
  const protocol = cookie.secure ? "https" : "http";
  return `${protocol}://${host}${cookie.path || "/"}`;
}

function identity(cookie: SafeCookie): string {
  // Cookie values are never part of identity; these fields distinguish
  // every store row and both parts of a whole partition key.
  const partition = cookie.partitionKey;
  return JSON.stringify([
    cookie.storeId,
    cookie.name,
    cookie.domain,
    cookie.hostOnly,
    cookie.path,
    partition?.topLevelSite,
    partition?.hasCrossSiteAncestor,
  ]);
}

function placeOf(cookie: SafeCookie): KeyPlace {
  // A foreign partition cannot inherit this site's choice.
  const key = cookieKey(cookie);
  if (!isPartitioned(cookie)) return { storeId: cookie.storeId, key };
  const partition = cookie.partitionKey;
  const host = cookie.domain.replace(/^\./, "");
  const site = partition?.topLevelSite;
  let scheme: "http" | "https" | null = null;
  if (typeof site === "string" && site) {
    try {
      const url = new URL(site);
      if (url.protocol === "http:") scheme = "http";
      else if (url.protocol === "https:") scheme = "https";
    } catch {
      scheme = null;
    }
  }
  const own =
    scheme !== null &&
    hasWholeKey(cookie) &&
    isOwnPartition({ tabId: 0, scheme, host }, cookie);
  return { storeId: own ? cookie.storeId : "", key };
}

async function reachOf(cookie: SafeCookie): Promise<SafeCookie[] | null> {
  // One removal can affect ordinary cookies and a separate cookie with the
  // same key, so the target and complete reach must be present before removal.
  if (!hasWholeKey(cookie)) return null;
  const details = {
    url: urlForCookie(cookie),
    name: cookie.name,
    storeId: cookie.storeId,
  };
  const ordinary = await browser.cookies.getAll(details);
  const rows: SafeCookie[] = Array.from(ordinary);
  if (isPartitioned(cookie) && cookie.partitionKey) {
    const separate = await browser.cookies.getAll({
      ...details,
      partitionKey: cookie.partitionKey,
    });
    rows.push(...Array.from(separate));
  }
  const byIdentity = new Map<string, SafeCookie>();
  for (const row of rows) {
    if (row && row.storeId === cookie.storeId) {
      byIdentity.set(identity(row), row);
    }
  }
  const reach = Array.from(byIdentity.values());
  return byIdentity.has(identity(cookie)) ? reach : null;
}

async function removeCookie(cookie: SafeCookie): Promise<void> {
  const details: chrome.cookies.CookieDetails = {
    url: urlForCookie(cookie),
    name: cookie.name,
    storeId: cookie.storeId,
  };
  if (isPartitioned(cookie) && cookie.partitionKey) {
    details.partitionKey = cookie.partitionKey;
  }
  await browser.cookies.remove(details);
}

// Read the stores first and the tab last, so the tab is fresh when it is
// compared with the page the popup showed.
async function checkPage(msg: UnknownRecord): Promise<PageCheck> {
  if (!Number.isInteger(msg.tabId)) return "changed";
  let stores;
  try {
    stores = await browser.cookies.getAllCookieStores();
  } catch {
    return "error";
  }
  let tab: Unchecked<chrome.tabs.Tab> | undefined;
  try {
    tab = await browser.tabs.get(msg.tabId as number);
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

browser.cookies.onChanged.addListener(async ({ cookie, removed, cause }: SafeCookieChange) => {
  // Only act when a cookie is freshly written. Ignore removal events and
  // non-explicit causes to avoid loops.
  if (removed) return;
  if (cause && cause !== "explicit") return;
  if (typeof cookie?.storeId !== "string" || !cookie.storeId) return;

  const info = classify(cookie);
  let state;
  try {
    state = await getState();
  } catch {
    return;
  }
  if (decide(state, placeOf(cookie), info).action !== "delete") return;

  let reach: SafeCookie[] | null;
  try {
    reach = await reachOf(cookie);
  } catch {
    return;
  }
  if (!reach) return;
  await withChoiceLock(async () => {
    let freshState: SavedState;
    try {
      freshState = await getState();
    } catch {
      return "kept";
    }
    const deletesAll = reach.every(
      (row) =>
        decide(freshState, placeOf(row), classify(row)).action === "delete"
    );
    if (!deletesAll) return "kept";
    try {
      await removeCookie(cookie);
    } catch {
      return "kept";
    }
    return "done";
  });
});

// A default Refuse never proves explicit sweep intent.
function strictlyRefused(
  state: SavedState,
  cookie: SafeCookie,
  category: Category
): boolean {
  const info = classify(cookie);
  if (info.category !== category) return false;
  const choice = choiceFor(state, placeOf(cookie), info.category);
  if (
    (choice.origin !== "site" && choice.origin !== "global") ||
    choice.decision !== "refuse"
  ) {
    return false;
  }
  return decide(state, placeOf(cookie), info).action === "delete";
}

function withBlocked(result: SweepAnswer, blocked: number): SweepAnswer {
  if (blocked > 0) return { ...result, blocked };
  return result;
}

// Sent, unchecked, blocked and kept are disjoint; the final jar verifies only
// rows whose status depends on whether the removal happened.
async function finishSweep(
  storeId: string,
  attempted: Set<string>,
  unchecked: Set<string>,
  blocked: Set<string>,
  kept: Set<string>,
  readError: boolean
): Promise<SweepAnswer> {
  if (attempted.size === 0 && unchecked.size === 0) {
    const count = [...kept].filter(
      (id) => !blocked.has(id)
    ).length;
    const answer = withBlocked(
      { removed: 0, kept: count, failed: 0 },
      blocked.size
    );
    return readError ? errorResult(answer) : answer;
  }

  let finalCookies: SafeCookie[];
  try {
    finalCookies = await browser.cookies.getAll({
      storeId,
      partitionKey: {},
    });
  } catch {
    return errorResult();
  }
  const present = new Set(
    finalCookies
      .filter((row) => row && row.storeId === storeId)
      .map(identity)
  );
  let removed = 0;
  let failed = 0;
  for (const id of attempted) {
    if (present.has(id)) failed++;
    else removed++;
  }
  for (const id of unchecked) {
    if (!attempted.has(id) && present.has(id)) failed++;
  }
  let blockedCount = 0;
  for (const id of blocked) {
    if (
      present.has(id) &&
      !attempted.has(id) &&
      !unchecked.has(id)
    ) {
      blockedCount++;
    }
  }
  let keptCount = 0;
  for (const id of kept) {
    if (
      present.has(id) &&
      !attempted.has(id) &&
      !unchecked.has(id) &&
      !blocked.has(id)
    ) {
      keptCount++;
    }
  }
  const answer = withBlocked(
    { removed, kept: keptCount, failed },
    blockedCount
  );
  return readError ? errorResult(answer) : answer;
}

async function handleChoose(msg: UnknownRecord, sender: UnknownRecord) {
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

async function sweep(msg: UnknownRecord, sender: UnknownRecord): Promise<SweepAnswer> {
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
  const isExplicitRefuse = (currentState: SavedState) => {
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
  let all: SafeCookie[];
  try {
    all = await browser.cookies.getAll({ storeId, partitionKey: {} });
  } catch {
    return errorResult(result);
  }
  const attempted = new Set<string>();
  const unchecked = new Set<string>();
  const blocked = new Set<string>();
  const kept = new Set<string>();
  let readError = false;
  for (const cookie of all) {
    if (!cookie || cookie.storeId !== storeId) continue;
    if (
      isPartitioned(cookie) &&
      !isOwnPartition(
        { tabId: msg.tabId, scheme: msg.scheme, host },
        cookie
      )
    ) {
      continue;
    }
    if (!covers(host as string, cookie)) continue;
    const info = classify(cookie);
    if (info.category !== category) continue;
    const id = identity(cookie);
    if (!strictlyRefused(state, cookie, category)) {
      kept.add(id);
      continue;
    }
    let reach: SafeCookie[] | null;
    try {
      reach = await reachOf(cookie);
    } catch {
      unchecked.add(id);
      continue;
    }
    if (!reach) {
      unchecked.add(id);
      continue;
    }
    const locked = await withChoiceLock(async () => {
      let freshState: SavedState;
      try {
        freshState = await getState();
      } catch {
        return "error";
      }
      if (!isExplicitRefuse(freshState)) return "stop";
      if (!strictlyRefused(freshState, cookie, category)) return "kept";
      if (
        reach.some(
          (row) => !strictlyRefused(freshState, row, category)
        )
      ) {
        return "blocked";
      }
      for (const row of reach) attempted.add(identity(row));
      try {
        await removeCookie(cookie);
      } catch {
        // The final read decides whether this attempted reach was removed.
      }
      return "done";
    });
    if (locked === "error" || (typeof locked === "object" && locked.ok === false)) {
      readError = true;
      break;
    }
    if (locked === "stop") break;
    if (locked === "kept") kept.add(id);
    if (locked === "blocked") blocked.add(id);
  }
  for (const id of attempted) {
    unchecked.delete(id);
    blocked.delete(id);
    kept.delete(id);
  }
  for (const id of unchecked) {
    blocked.delete(id);
    kept.delete(id);
  }
  for (const id of blocked) {
    kept.delete(id);
  }
  return finishSweep(
    storeId,
    attempted,
    unchecked,
    blocked,
    kept,
    readError
  );
}

browser.runtime.onMessage.addListener((msg: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => {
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
