import browser from "./browser.js";
import { CATEGORIES, classify } from "./cookie-db.js";
import { describeCookie } from "./ai.js";
import {
  isOwnPartition,
  isPartitioned,
  ownFields,
  pageOf,
  storeOf,
} from "./page.js";
import {
  getState,
  setAutoReject,
  decide,
  choiceFor,
  cookieKey,
  covers,
  siteKeys,
} from "./storage.js";

type CookieEntry = {
  cookie: SafeCookie;
  info: DecisionInfo;
};

type CookieGroups = Partial<Record<Category, CookieEntry[]>>;
type PopupPage = Page & { storeId: string };
type SaveResult = "ok" | "stop";

const $content = document.getElementById("content") as HTMLElement;
const $site = document.getElementById("site-label") as HTMLElement;
const $status = document.getElementById("status") as HTMLElement;
const $autoReject = document.getElementById("auto-reject") as HTMLInputElement;

const SITE_NOTE_TEXT =
  "Your choice also covers cookies this site shares with related addresses. The last choice wins.";

let savedAutoReject = true;
let siteNote: HTMLElement | null = null;

function updateSiteNote(host: string | null): void {
  if (host && siteKeys(host).length > 1) {
    if (!siteNote) {
      if (
        !$site.parentNode ||
        typeof $site.parentNode.insertBefore !== "function"
      ) {
        return;
      }
      siteNote = makeElement("p", "site-note");
      $site.parentNode.insertBefore(siteNote, $site.nextSibling ?? null);
    }
    siteNote.textContent = SITE_NOTE_TEXT;
    return;
  }
  if (siteNote) {
    siteNote.remove();
    siteNote = null;
  }
}

$autoReject.addEventListener("change", async () => {
  if ($autoReject.disabled) return;
  const next = $autoReject.checked;
  try {
    await setAutoReject(next);
  } catch {
    $autoReject.checked = savedAutoReject;
    setStatus("Could not save your choice. Try again.");
    return;
  }
  savedAutoReject = next;
  setStatus(next ? "Auto-reject on (reload pages)." : "Auto-reject off.");
});

const CATEGORY_ORDER: Category[] = [
  "necessary",
  "functional",
  "analytics",
  "advertising",
  "social",
  "unknown",
];

function groupByCategory(cookies: SafeCookie[]): CookieGroups {
  const groups: CookieGroups = Object.create(null);
  for (const cookie of cookies) {
    const info = classify(cookie);
    (groups[info.category] ??= []).push({ cookie, info });
  }
  return groups;
}

// Ask the AI placeholder to identify anything the static DB couldn't.
// Returns null today; when enabled it moves cookies out of "unknown".
async function enrichUnknown(groups: CookieGroups): Promise<CookieGroups> {
  const unknowns = groups.unknown ?? [];
  if (!unknowns.length) return groups;

  const results = await Promise.all(
    unknowns.map(({ cookie }) =>
      describeCookie({ name: cookie.name, domain: cookie.domain })
    )
  );

  const stillUnknown: CookieEntry[] = [];
  results.forEach((guess, i) => {
    const entry = unknowns[i];
    if (
      guess &&
      Object.prototype.hasOwnProperty.call(CATEGORIES, guess.category)
    ) {
      entry.info = {
        category: guess.category,
        desc: guess.desc,
        owner: guess.owner ?? entry.info.owner ?? null,
        intrusive: CATEGORIES[guess.category].intrusive,
        ai: true,
      };
      (groups[guess.category] ??= []).push(entry);
    } else {
      stillUnknown.push(entry);
    }
  });

  if (stillUnknown.length) groups.unknown = stillUnknown;
  else delete groups.unknown;
  return groups;
}

function setStatus(text: string): void {
  $status.textContent = text;
  if (text) setTimeout(() => (($status.textContent = "")), 2500);
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function warningText(category: Category): string {
  return category === "unknown"
    ? "We don’t know what these cookies do. Deleting them could log you out of this site."
    : "Some of these are only a guess from the cookie’s name. Deleting a wrong guess could break part of this site.";
}

function keptNoteText(
  reason: DecisionOutcome["reason"] | "partitioned",
  count: number
): string {
  const stays = count === 1 ? "stays" : "stay";
  if (reason === "name-guess") {
    return `${count} ${stays}: we are only guessing from the cookie’s name.`;
  }
  if (reason === "domain-guess") {
    return `${count} ${stays}: we only guessed from the company’s domain.`;
  }
  if (reason === "partitioned") {
    return count === 1
      ? "1 stays: the browser keeps it separately for this site, and we cannot delete it yet."
      : `${count} stay: the browser keeps them separately for this site, and we cannot delete them yet.`;
  }
  return `${count} ${stays}: we are not sure what ${
    count === 1 ? "it is" : "they are"
  }.`;
}

function render(
  host: string,
  storeId: string,
  state: SavedState,
  groups: CookieGroups,
  page: PopupPage
): void {
  $site.textContent = host;
  updateSiteNote(host);
  $content.innerHTML = "";

  const hostPlace = { storeId, host };
  const present = CATEGORY_ORDER.filter((c) => groups[c]?.length);
  if (!present.length) {
    $content.innerHTML = `<p class="hint">No cookies found for this site. 🎉</p>`;
    return;
  }

  for (const cat of present) {
    const meta = CATEGORIES[cat];
    const rows = groups[cat]!.map((entry) => {
      const place = { storeId, key: cookieKey(entry.cookie) };
      return {
        ...entry,
        place,
        choice: choiceFor(state, place, cat),
        decision: decide(state, place, entry.info),
      };
    });
    const decisions = new Set<Decision | "none">(
      rows.map((row) =>
        row.choice.decision === "allow" || row.choice.decision === "refuse"
          ? row.choice.decision
          : "none"
      )
    );
    const mixed = decisions.size > 1;
    const effective = mixed ? null : [...decisions][0];
    const isNecessary = cat === "necessary";

    const section = makeElement("section", "category");
    const head = makeElement("div", "category-head");
    const title = makeElement("span", "category-title", meta.label);
    title.appendChild(makeElement("span", "count", ` (${rows.length})`));
    head.appendChild(title);

    if (isNecessary) {
      head.appendChild(makeElement("span", "always-kept", "Always kept"));
    } else {
      if (mixed) head.appendChild(makeElement("span", "mixed", "Mixed"));
      const toggle = makeElement("span", "toggle");
      for (const choice of ["allow", "refuse"] as const) {
        const btn = makeElement(
          "button",
          effective === choice ? "on" : "",
          choice === "allow" ? "Allow" : "Refuse"
        );
        btn.setAttribute("data-decision", choice);
        btn.addEventListener("click", () => {
          if (choice === "allow") onAllow(section, page, cat);
          else onRefuseClick(section, page, cat);
        });
        toggle.appendChild(btn);
      }
      head.appendChild(toggle);
    }
    section.appendChild(head);
    section.appendChild(makeElement("p", "category-blurb", meta.blurb));

    if (!isNecessary) {
      const counts = new Map<DecisionOutcome["reason"] | "partitioned", number>();
      for (const row of rows) {
        if (row.choice.decision !== "refuse") continue;
        if (isPartitioned(row.cookie) && row.decision.action === "delete") {
          counts.set("partitioned", (counts.get("partitioned") || 0) + 1);
          continue;
        }
        if (row.decision.action !== "keep") continue;
        counts.set(
          row.decision.reason,
          (counts.get(row.decision.reason) || 0) + 1
        );
      }
      for (const [reason, count] of counts) {
        section.appendChild(
          makeElement("p", "kept-note", keptNoteText(reason, count))
        );
      }
    }

    const list = document.createElement("div");
    for (const { cookie, info } of rows) {
      const row = makeElement("div", "cookie");
      row.appendChild(makeElement("div", "name", cookie.name));
      row.appendChild(
        makeElement("div", `desc${info.ai ? " ai" : ""}`, info.desc)
      );
      if (info.owner) {
        row.appendChild(makeElement("div", "owner", `🏢 ${info.owner}`));
      }
      list.appendChild(row);
    }
    section.appendChild(list);
    $content.appendChild(section);
  }
}

const SAVE_ERROR_TEXT = "Could not save your choice. Try again.";
const CHECK_SAVED_TEXT =
  "Could not check if your choice was saved. Open Cookie Cutter again.";
const PAGE_CHANGED_SAVE_TEXT = "The page changed. Open Cookie Cutter again.";
const PAGE_CHANGED_SWEEP_TEXT =
  "Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open Cookie Cutter again.";

async function sendChoose(
  page: PopupPage,
  category: Category,
  decision: Decision,
  acknowledge: boolean
): Promise<unknown> {
  try {
    return await browser.runtime.sendMessage({
      type: "choose",
      tabId: page.tabId,
      storeId: page.storeId,
      scheme: page.scheme,
      host: page.host,
      category,
      decision,
      acknowledge: acknowledge === true,
    });
  } catch {
    return null;
  }
}

function showHint(text: string): void {
  $content.innerHTML = `<p class="hint">${text}</p>`;
  $site.textContent = "—";
}

function showPageChanged(text: string): void {
  showHint(text);
  updateSiteNote(null);
}

async function saveChoice(
  section: HTMLElement,
  page: PopupPage,
  category: Category,
  decision: Decision,
  acknowledge: boolean
): Promise<SaveResult> {
  const res = ownFields(
    await sendChoose(page, category, decision, acknowledge)
  );
  if (res.error === "page-changed") {
    showPageChanged(PAGE_CHANGED_SAVE_TEXT);
    return "stop";
  }
  if (
    res.ok === true &&
    res.error === undefined &&
    res.needsWarning === undefined
  ) {
    return "ok";
  }
  if (
    res.ok === false &&
    res.needsWarning === true &&
    res.error === undefined
  ) {
    showWarning(section, page, category);
    return "stop";
  }
  if (res.ok === false && res.needsWarning === undefined) {
    setStatus(SAVE_ERROR_TEXT);
    return "stop";
  }
  setStatus(CHECK_SAVED_TEXT);
  return "stop";
}

function showWarning(
  section: HTMLElement,
  page: PopupPage,
  category: Category
): void {
  if (section.querySelector(".warning")) return;
  const warning = makeElement("div", "warning");
  warning.appendChild(makeElement("p", "warning-text", warningText(category)));
  const actions = makeElement("div", "warning-actions");

  const confirm = makeElement("button", "confirm-refuse", "Refuse anyway");
  confirm.setAttribute("type", "button");
  confirm.addEventListener("click", async () => {
    const saved = await saveChoice(section, page, category, "refuse", true);
    if (saved !== "ok") return;
    const swept = await sweepAndReport(page, category);
    if (swept !== "stop") await refresh();
  });

  const cancel = makeElement("button", "cancel-refuse", "Cancel");
  cancel.setAttribute("type", "button");
  cancel.addEventListener("click", () => {
    warning.remove();
  });

  actions.appendChild(confirm);
  actions.appendChild(cancel);
  warning.appendChild(actions);
  section.appendChild(warning);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function sweepAndReport(
  page: PopupPage,
  category: Category
): Promise<SaveResult> {
  let reply: unknown = null;
  try {
    reply = await browser.runtime.sendMessage({
      type: "sweep",
      tabId: page.tabId,
      storeId: page.storeId,
      scheme: page.scheme,
      host: page.host,
      category,
    });
  } catch {
    // No answer: the checks below say so.
  }
  const { removed, failed, error, pageChanged } = ownFields(reply);
  if (pageChanged === true) {
    showPageChanged(PAGE_CHANGED_SWEEP_TEXT);
    return "stop";
  }
  if (!isCount(removed) || !isCount(failed) || (error && removed === 0)) {
    setStatus("Could not check the cookies. Try again.");
    return "ok";
  }
  if (error) setStatus(`Removed ${removed} cookie(s). Could not check the rest.`);
  else if (removed > 0) setStatus(`Removed ${removed} cookie(s).`);
  else if (failed > 0) setStatus(`Could not remove ${failed} cookie(s).`);
  else setStatus("Nothing to remove now.");
  return "ok";
}

async function onAllow(
  section: HTMLElement,
  page: PopupPage,
  category: Category
): Promise<void> {
  const saved = await saveChoice(section, page, category, "allow", false);
  if (saved !== "ok") return;
  setStatus("Allowed.");
  await refresh();
}

async function onRefuseClick(
  section: HTMLElement,
  page: PopupPage,
  category: Category
): Promise<void> {
  const saved = await saveChoice(section, page, category, "refuse", false);
  if (saved !== "ok") return;
  const swept = await sweepAndReport(page, category);
  if (swept !== "stop") await refresh();
}

async function refresh(): Promise<void> {
  $autoReject.disabled = true;
  updateSiteNote(null);
  let tab: Unchecked<chrome.tabs.Tab> | undefined;
  try {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  } catch {
    showHint("Could not check the cookies. Try again.");
    return;
  }
  if (!tab) {
    showHint("Could not check the cookies. Try again.");
    return;
  }
  if (tab.incognito !== false) {
    showHint("Cookie Cutter does not work in private windows yet.");
    return;
  }
  const page = pageOf(tab);
  if (!page) {
    showHint("Open a normal web page to inspect its cookies.");
    return;
  }
  let stores;
  try {
    stores = await browser.cookies.getAllCookieStores();
  } catch {
    showHint("Could not check the cookies. Try again.");
    return;
  }
  const storeId = storeOf(stores, page.tabId);
  if (storeId === null) {
    showHint("Could not check the cookies. Try again.");
    return;
  }
  const host = page.host;
  $site.textContent = host;
  let state;
  let cookies: SafeCookie[];
  try {
    state = await getState();
    savedAutoReject = Boolean(state.autoReject);
    $autoReject.checked = savedAutoReject;
    $autoReject.disabled = false;
    const all: SafeCookie[] = await browser.cookies.getAll({ storeId, partitionKey: {} });
    cookies = all.filter(
      (cookie) =>
        cookie &&
        cookie.storeId === storeId &&
        covers(host, cookie) &&
        (!isPartitioned(cookie) || isOwnPartition(page, cookie))
    );
  } catch {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    return;
  }
  const groups = await enrichUnknown(groupByCategory(cookies));
  render(host, storeId, state, groups, {
    tabId: page.tabId,
    storeId,
    scheme: page.scheme,
    host,
  });
}

refresh();
