import browser from "./browser.js";
import { CATEGORIES, classify } from "./cookie-db.js";
import { explainCookie } from "./explain-cookie.js";
import {
  addressToFollow,
  deleteEverything,
  findFollowed,
  follow,
  type Followed,
  getFollowed,
  getVersions,
  onFollowedChange,
  type SavedVersion,
  saveVersion,
  unfollow,
} from "./follow.js";
import { comparePolicies, compareTopics, type TopicChange } from "./policy-changes.js";
import { findCookieNames, type CookieMatch } from "./policy-cookies.js";
import { explainPolicy, type PolicyPart, type PolicyTopic, type Verdict } from "./policy-rules.js";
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
  info: Classification;
};

type CookieGroups = Partial<Record<Category, CookieEntry[]>>;
type PopupPage = Page & { storeId: string };
type SaveResult = "ok" | "stop";

const $content = document.getElementById("content") as HTMLElement;
const $site = document.getElementById("site-label") as HTMLElement;
const $status = document.getElementById("status") as HTMLElement;
const $autoReject = document.getElementById("auto-reject") as HTMLInputElement;
const $bannerResult = document.getElementById("banner-result") as HTMLParagraphElement;
const $readPage = document.getElementById("read-page") as HTMLButtonElement;
const $findPages = document.getElementById("find-pages") as HTMLButtonElement;
const $unblock = document.getElementById("unblock") as HTMLButtonElement;
const $reading = document.getElementById("reading") as HTMLElement;
const $showSaved = document.getElementById("show-saved") as HTMLButtonElement;
const $saved = document.getElementById("saved") as HTMLElement;

const SITE_NOTE_TEXT =
  "Your choice also covers cookies this site shares with related addresses. The last choice wins.";
const BANNER_REJECTED_TEXT =
  "Since this page loaded, we pressed the reject button of a cookie banner.";
const BANNER_HIDDEN_TEXT =
  "Since this page loaded, we hid something that looked like a cookie banner. We pressed no button in it.";

let savedAutoReject = true;
let autoRejectKnown = false;
let actionBusy = false;
let shownPage: Page | null = null;
let shownUrl = "";
// The names of the cookies in the list below. Never their values.
let shownNames: string[] = [];
// Goes up when the open page loads again or changes its address.
let pageVersion = 0;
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

$autoReject.addEventListener("change", () => {
  const next = $autoReject.checked;
  return runAction($autoReject, async () => {
    try {
      await setAutoReject(next);
      savedAutoReject = next;
      setStatus(next ? "Auto-reject on (reload pages)." : "Auto-reject off.");
    } catch {
      setStatus("Could not save your choice. Try again.");
    }
    $autoReject.checked = savedAutoReject;
  });
});

const CATEGORY_ORDER: Category[] = [
  "necessary",
  "functional",
  "analytics",
  "advertising",
  "social",
  "unknown",
];
const POPUP_DECISIONS: Decision[] = ["allow", "refuse"];

function groupByCategory(cookies: SafeCookie[]): CookieGroups {
  const groups: CookieGroups = Object.create(null);
  for (const cookie of cookies) {
    const info = classify(cookie);
    (groups[info.category] ??= []).push({ cookie, info });
  }
  return groups;
}

function setStatus(text: string): void {
  $status.textContent = text;
}

function lockControls(locked: boolean): void {
  for (const button of $content.querySelectorAll("button")) {
    button.disabled = locked;
  }
  $autoReject.disabled = locked || !autoRejectKnown;
  $autoReject.indeterminate = !autoRejectKnown;
  $readPage.disabled = locked || !shownPage;
  $findPages.disabled = locked || !shownPage;
  $unblock.disabled = locked || !shownPage;
  $showSaved.disabled = locked;
  for (const button of [...$reading.querySelectorAll("button"), ...$saved.querySelectorAll("button")]) {
    button.disabled = locked;
  }
}

async function runAction(
  control: HTMLButtonElement | HTMLInputElement,
  action: () => Promise<void>
): Promise<void> {
  if (actionBusy || control.disabled || !control.isConnected) return;
  actionBusy = true;
  setStatus("");
  lockControls(true);
  try {
    await action();
  } finally {
    actionBusy = false;
    lockControls(false);
  }
  if (followedChanged) await showFollowedChange();
}

function onSingleClick(
  button: HTMLButtonElement,
  action: () => Promise<void>
): void {
  button.addEventListener("click", (event) => {
    if (event.detail > 1) return;
    return runAction(button, action);
  });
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
    ? "If you refuse, we may delete cookies we don’t know, now and later. That could log you out of this site."
    : "If you refuse, we may delete cookies we only guess about from their name, now and later. A wrong guess could break part of this site.";
}

function keptNoteText(
  reason: DecisionOutcome["reason"],
  count: number
): string {
  const stays = count === 1 ? "stays" : "stay";
  if (reason === "name-guess") {
    return `${count} ${stays}: we are only guessing from the cookie’s name.`;
  }
  if (reason === "domain-guess") {
    return `${count} ${stays}: we only guessed from the company’s domain.`;
  }
  return `${count} ${stays}: we are not sure what ${
    count === 1 ? "it is" : "they are"
  }.`;
}

function scopeText(cookie: SafeCookie): string {
  const domain = cookie.domain.replace(/^\./, "");
  let text = cookie.hostOnly
    ? `Only on ${domain}`
    : `Shared across ${domain}`;
  if (cookie.path !== "/") text += `, only under ${cookie.path}`;
  if (isPartitioned(cookie)) {
    text += " · kept separately by the browser";
  }
  return text;
}

function makeCategorySection(
  page: PopupPage,
  category: Category,
  count: number,
  choices: Array<Decision | undefined>
): HTMLElement {
  const decisions = new Set<Decision | "none">(
    choices.map((choice) => choice ?? "none")
  );
  const mixed = decisions.size > 1;
  const effective = mixed ? null : [...decisions][0];
  const section = makeElement("section", "category");
  const head = makeElement("div", "category-head");
  const title = makeElement(
    "span",
    "category-title",
    CATEGORIES[category].label
  );
  title.appendChild(makeElement("span", "count", ` (${count})`));
  head.appendChild(title);

  if (category === "necessary") {
    head.appendChild(makeElement("span", "always-kept", "Always kept"));
  } else {
    if (mixed) head.appendChild(makeElement("span", "mixed", "Mixed"));
    const toggle = makeElement("span", "toggle");
    for (const choice of POPUP_DECISIONS) {
      const btn = makeElement(
        "button",
        effective === choice ? "on" : "",
        choice === "allow" ? "Allow" : "Refuse"
      );
      btn.setAttribute("type", "button");
      btn.setAttribute("data-decision", choice);
      onSingleClick(btn, () =>
        choice === "allow"
          ? onAllow(section, page, category)
          : onRefuseClick(section, page, category)
      );
      toggle.appendChild(btn);
    }
    head.appendChild(toggle);
  }
  section.appendChild(head);
  return section;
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
  $content.replaceChildren();

  const present = CATEGORY_ORDER.filter((c) => groups[c]?.length);
  if (!present.length) {
    $content.replaceChildren(
      makeElement("p", "hint", "No cookies found for this site. 🎉")
    );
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
    const isNecessary = cat === "necessary";
    const section = makeCategorySection(
      page,
      cat,
      rows.length,
      rows.map((row) => row.choice.decision)
    );
    section.appendChild(makeElement("p", "category-blurb", `${meta.blurb} ${meta.ifRefused}`));

    if (!isNecessary) {
      const counts = new Map<DecisionOutcome["reason"], number>();
      for (const row of rows) {
        if (row.choice.decision !== "refuse") continue;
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
      row.appendChild(makeElement("div", "scope", scopeText(cookie)));
      const { does, from, stays } = explainCookie(cookie, info, Date.now());
      row.appendChild(makeElement("div", "desc", does));
      if (from) row.appendChild(makeElement("div", "owner", `🏢 ${from}`));
      row.appendChild(makeElement("div", "stays", stays));
      list.appendChild(row);
    }
    section.appendChild(list);
    $content.appendChild(section);
  }

  const presentSet = new Set<Category>(present);
  const empty = CATEGORY_ORDER.filter(
    (category) => category !== "necessary" && !presentSet.has(category)
  );
  if (empty.length) {
    $content.appendChild(
      makeElement(
        "p",
        "empty-note",
        "No cookies in these categories now. You can still choose:"
      )
    );
  }
  for (const category of empty) {
    const section = makeCategorySection(
      page,
      category,
      0,
      siteKeys(host).map(
        (key) => choiceFor(state, { storeId, key }, category).decision
      )
    );
    $content.appendChild(section);
  }
}

const SAVE_ERROR_TEXT = "Could not save your choice. Try again.";
const CHECK_SAVED_TEXT =
  "Could not check if your choice was saved. Open The Platter again.";
const PAGE_CHANGED_SAVE_TEXT = "The page changed. Open The Platter again.";
const PAGE_CHANGED_SWEEP_TEXT =
  "Your choice is saved. The page changed, so the cookies already there were not cleaned up. Open The Platter again.";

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
  shownPage = null;
  $bannerResult.textContent = "";
  $reading.replaceChildren();
  $content.replaceChildren(makeElement("p", "hint", text));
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
  onSingleClick(confirm, async () => {
    const saved = await saveChoice(section, page, category, "refuse", true);
    if (saved !== "ok") return;
    const swept = await sweepAndReport(page, category);
    if (swept !== "stop") await refresh(page);
  });

  const cancel = makeElement("button", "cancel-refuse", "Cancel");
  cancel.setAttribute("type", "button");
  cancel.addEventListener("click", () => {
    if (cancel.disabled || !cancel.isConnected) return;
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
  const { removed, kept, failed, blocked, error, pageChanged } = ownFields(reply);
  if (pageChanged === true) {
    showPageChanged(PAGE_CHANGED_SWEEP_TEXT);
    return "stop";
  }
  if (
    !isCount(removed) ||
    !isCount(kept) ||
    !isCount(failed) ||
    (error && removed === 0)
  ) {
    setStatus("Could not check the cookies. Try again.");
    return "ok";
  }
  const parts: string[] = [];
  if (removed > 0) parts.push(`Removed ${removed} cookie(s).`);
  if (failed > 0) parts.push(`Could not remove ${failed} cookie(s).`);
  if (isCount(blocked) && blocked > 0) {
    parts.push(
      blocked === 1
        ? "1 stays: deleting it would also delete another cookie with the same name."
        : `${blocked} stay: deleting them would also delete other cookies with the same name.`
    );
  }
  if (error) parts.push("Could not check the rest.");
  setStatus(parts.join(" ") || "Nothing to remove now.");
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
  await refresh(page);
}

async function onRefuseClick(
  section: HTMLElement,
  page: PopupPage,
  category: Category
): Promise<void> {
  const saved = await saveChoice(section, page, category, "refuse", false);
  if (saved !== "ok") return;
  const swept = await sweepAndReport(page, category);
  if (swept !== "stop") await refresh(page);
}

async function refresh(shown: PopupPage | null = null): Promise<void> {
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
    autoRejectKnown = false;
    showHint("The Platter does not work in private windows yet.");
    return;
  }
  const page = pageOf(tab);
  if (!page) {
    autoRejectKnown = false;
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
  const refreshed = { ...page, storeId };
  if (
    shown &&
    (refreshed.tabId !== shown.tabId ||
      refreshed.storeId !== shown.storeId ||
      refreshed.scheme !== shown.scheme ||
      refreshed.host !== shown.host)
  ) {
    showPageChanged(PAGE_CHANGED_SAVE_TEXT);
    return;
  }
  const host = page.host;
  let state;
  let cookies: SafeCookie[];
  try {
    state = await getState();
    autoRejectKnown = true;
    savedAutoReject = Boolean(state.autoReject);
    $autoReject.checked = savedAutoReject;
    const all: SafeCookie[] = await browser.cookies.getAll({ storeId, partitionKey: {} });
    cookies = all.filter(
      (cookie) =>
        cookie &&
        cookie.storeId === storeId &&
        covers(host, cookie) &&
        (!isPartitioned(cookie) || isOwnPartition(page, cookie))
    );
  } catch {
    showHint("Could not check the cookies. Try again.");
    return;
  }
  $site.textContent = host;
  shownPage = page;
  shownUrl = String(tab.url);
  const names = cookies.map(({ name }) => name);
  const changed = names.length !== shownNames.length || names.some((name, index) => name !== shownNames[index]);
  shownNames = names;
  // The comparison was made for other cookies. We do not read the page again.
  if (changed) $reading.querySelector(".site-cookies")?.replaceChildren(makeElement("p", "", OLD_COOKIES_TEXT));
  render(host, storeId, state, groupByCategory(cookies), refreshed);
}

const READ_ERROR_TEXT = "Could not read this page. Reload it and try again.";
const HIDDEN_TEXT =
  "Some text on this page is hidden, so we did not read it. If parts of the page are closed, open them and try again.";
const READ_REASONS = {
  empty: "We found almost no text on this page.",
  hidden: HIDDEN_TEXT,
  "too-long": "This page is too long for us to read.",
};
const GAPS_TEXT = "“[…]” marks something that we did not read, such as a form field or a picture. Look at the page for the full sentence.";
const ABOUT_TEXT =
  "Simple rules sorted the sentences of this page. “Sounds like” is a guess about a sentence, not a fact about the company. “Not clear” means that the rules found no simple answer; it is not a warning. Open a topic to read the sentences. Explaining a page saves and sends nothing.";
const NOT_FOUND_TEXT =
  "We could not find a sentence about these. The page may still say something, in other words or in a menu, pop-up or picture.";
const LINKS_TEXT =
  "These links look like privacy or cookie pages. Open one, then press “Explain this page” there. Opening it is like clicking the link.";
const MORE_LINKS_TEXT = "There may be more such links on this page.";
const NO_LINKS_TEXT =
  "We could not find a link to another privacy or cookie page here. We only know English link names for now. Look at the bottom of the page or in its menu.";
const PART_SEARCHED_TEXT = "This page is so big that we only searched a part of it.";
const OLD_COOKIES_TEXT =
  "The cookies changed. Press “Explain this page” again to see what the page says about them.";
const NO_COOKIES_TEXT = "We see no cookies of this site now, so there is nothing to compare.";
const NAMES_TEXT =
  "We looked for the names of the cookies listed below in this text. Cookies that are already deleted are not compared. A site can describe its own cookies wrongly, so this changes nothing in the list.";
const MATCHES: Record<CookieMatch["found"], { title: string; about: string }> = {
  name: { title: "Named here", about: "This is the part of the page that has the name." },
  pattern: {
    title: "Maybe meant here",
    about: "We did not find the full name in the text that we read, but a form with a placeholder, such as “*”, that seems to fit.",
  },
  word: {
    title: "We cannot tell",
    about: "These letters are on this page, but they could be an ordinary word or a part of another name there. Read the text to see if it means the cookie.",
  },
  none: {
    title: "Name not found",
    about: "We did not find these names in the text that we read. They may be described on another page or in other words.",
  },
};
const LEGAL_TEXT = "The rules can miss or misread things. This is not legal advice.";
const EXPLAIN_REASONS = {
  language: "We can only explain policies in English for now.",
  "not-a-policy": "This does not look like a privacy or cookie policy.",
};

// The open tab, if it still shows the page that this popup is about.
async function openTab(): Promise<{ tabId: number; url: string; host: string } | null> {
  let tab: Unchecked<chrome.tabs.Tab> | undefined;
  try {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  } catch {
    return null;
  }
  const page = pageOf(tab);
  if (!tab || !page || !shownPage || tab.incognito !== false) return null;
  if (
    page.tabId !== shownPage.tabId ||
    page.scheme !== shownPage.scheme ||
    page.host !== shownPage.host ||
    tab.url !== shownUrl
  ) {
    return null;
  }
  return { tabId: page.tabId, url: shownUrl, host: page.host };
}

const SOUNDS: Record<Verdict, string> = {
  yes: "sounds like yes",
  maybe: "sounds like maybe",
  limited: "sounds like no, but with a limit",
  no: "sounds like no",
  partly: "partly sounds like no, the rest is not clear",
  unclear: "not clear",
};

function showTopic(topic: PolicyTopic): HTMLElement {
  const details = makeElement("details");
  const count = topic.sentences.length + topic.more;
  const note = topic.verdict ? SOUNDS[topic.verdict] : `${count} ${count === 1 ? "sentence" : "sentences"}`;
  details.appendChild(makeElement("summary", "", `${topic.title}: ${note}`));
  details.appendChild(makeElement("p", "", topic.about));
  for (const { sound, excerpts } of topic.sentences) {
    if (sound) {
      const text = sound === "unclear" ? "We cannot tell what this one means:" : `This one ${SOUNDS[sound]}:`;
      details.appendChild(makeElement("p", "", text));
    }
    details.appendChild(showQuote(excerpts));
  }
  if (topic.more) details.appendChild(makeElement("p", "", `And ${topic.more} more on the page.`));
  return details;
}

function showShort(parts: PolicyPart[]): HTMLElement {
  const list = makeElement("ul");
  const topics = parts.flatMap((part) => part.topics);
  for (const sound of ["yes", "maybe", "no", "partly", "unclear"] as const) {
    const titles = topics.filter(({ verdict }) => verdict === sound).map(({ title }) => title.toLowerCase());
    const head = SOUNDS[sound];
    if (titles.length) {
      const text = `${head.slice(0, 1).toUpperCase()}${head.slice(1)}: ${titles.join(", ")}.`;
      list.appendChild(makeElement("li", "", text.split("training ai").join("training AI")));
    }
  }
  return list;
}

function showQuote(pieces: string[]): HTMLElement {
  // Two pieces can have other text between them on the page.
  const quote = makeElement("blockquote");
  quote.replaceChildren(...pieces.map((piece, index) => makeElement("p", "", index ? `… ${piece}` : piece)));
  return quote;
}

// The cookies of this site beside what the page says about them.
function showCookies(blocks: TextBlock[]): HTMLElement {
  const part = makeElement("div", "site-cookies");
  part.replaceChildren(...compareCookies(blocks));
  return part;
}

function compareCookies(blocks: TextBlock[]): HTMLElement[] {
  const head = makeElement("h2", "", "This site’s cookies");
  const matches = findCookieNames(shownNames, blocks);
  if (!matches.length) return [head, makeElement("p", "", NO_COOKIES_TEXT)];
  const parts: HTMLElement[] = [head, makeElement("p", "", NAMES_TEXT)];
  for (const found of ["name", "pattern", "word", "none"] as const) {
    const group = matches.filter((match) => match.found === found);
    if (!group.length) continue;
    const { title, about } = MATCHES[found];
    const details = makeElement("details");
    details.appendChild(makeElement("summary", "", `${title}: ${group.length}`));
    details.appendChild(makeElement("p", "", about));
    for (const { name, quote } of group) {
      details.appendChild(makeElement("p", "cookie-name", name));
      if (quote.length) details.appendChild(showQuote(quote));
    }
    parts.push(details);
  }
  return parts;
}

const FOLLOW_TEXT =
  "Follow this policy to keep a copy of its text on this device. When you explain it again later, you see what changed. If the page or its address shows your name or other personal details, they are saved too.";
const NO_FOLLOW_TEXT =
  "You cannot follow this page. Its address has extra parts that could be about you or that change what the page shows.";
const FOLLOWED_TEXT = "You follow this policy.";
const SAVED_ERROR_TEXT = "Could not read what is saved. Try again.";
const SAVE_FOLLOW_ERROR_TEXT = "Could not save this policy. Nothing was changed.";
const FOLLOW_ERRORS: Record<string, string> = {
  "too-big": "This page is too long to save. Nothing was changed.",
  full: "There is no room for another policy. Unfollow one first.",
  already: "You already follow this policy. The saved copy stays.",
  "other-version": "The saved copy changed in the meantime. Press “Explain this page” again.",
};

const DAMAGED_TEXT = "The saved copy is damaged, so we cannot compare. Unfollow this policy and follow it again.";
const NO_CHANGE_TEXT = "We found no change in the text since then.";
const MOVED_TEXT = "The sentences are the same, but some are in another place now. There they can mean something else.";
const COMPARED_TEXT =
  "We compare only the sentences that we could read. A sentence that only moved is not shown, but in a new place it can mean something else.";
const OTHER_TEXT =
  "Most of the text is different. The site may also show another version of this page now, for example for another country.";
const SAVE_VERSION_TEXT = "“Save this version” keeps this text and the one before it. Next time we compare with this one.";
const MAX_CHANGES = 50;

function dayOf(at: number): string {
  return new Date(at).toLocaleDateString("en-GB", { dateStyle: "long" });
}

function savedOn(at: number | null): string {
  return at === null ? "We do not know when it was saved." : `Saved on ${dayOf(at)}.`;
}

function showTopicChange({ title, before, after }: TopicChange): HTMLElement {
  const sound = (verdict: Verdict | "none" | null) => (verdict && verdict !== "none" ? SOUNDS[verdict] : "");
  let text = `${title}: before “${sound(before)}”, now “${sound(after)}”.`;
  if (before === "none") text = `${title}: only the new text has a sentence about this.`;
  if (after === "none") text = `${title}: only the old text has a sentence about this.`;
  return makeElement("li", "", text);
}

function showGroup(title: string, rows: HTMLElement[][]): HTMLElement[] {
  if (!rows.length) return [];
  const details = makeElement("details");
  const more = rows.length - MAX_CHANGES;
  details.replaceChildren(
    makeElement("summary", "", `${title}: ${rows.length}`),
    ...rows.slice(0, MAX_CHANGES).flat(),
    ...(more > 0 ? [makeElement("p", "", `And ${more} more.`)] : [])
  );
  return [details];
}

// What differs between two texts of one policy. Empty: nothing that we could see.
function showChanges(head: string, before: TextBlock[], after: TextBlock[], host: string): HTMLElement[] {
  const { changed, added, removed, same } = comparePolicies(before, after);
  const count = changed.length + added.length + removed.length;
  if (!count) return [];
  const parts: HTMLElement[] = [makeElement("h2", "", head)];
  if (count > same) parts.push(makeElement("p", "", OTHER_TEXT));
  const [old, now] = [explainPolicy(before, host), explainPolicy(after, host)];
  const topics = old.ok && now.ok ? compareTopics(old.parts, now.parts) : [];
  if (topics.length) {
    const list = makeElement("ul");
    list.replaceChildren(...topics.map(showTopicChange));
    parts.push(list);
  }
  const say = (text: string) => makeElement("p", "", text);
  parts.push(
    ...showGroup("Changed", changed.map((one) => [say("Before:"), showQuote([one.before]), say("Now:"), showQuote([one.after])])),
    ...showGroup("New", added.map((text) => [showQuote([text])])),
    ...showGroup("No longer there", removed.map((text) => [showQuote([text])])),
    say(COMPARED_TEXT)
  );
  return parts;
}

// The page beside the saved copy. When nothing changed, the change before that.
function compareSaved(address: string, versions: SavedVersion[], reading: PageReading & { ok: true }): HTMLElement[] {
  const last = versions.at(-1);
  if (!last) return [makeElement("p", "", DAMAGED_TEXT)];
  const host = new URL(address).hostname;
  const changes = showChanges(`What changed since ${dayOf(last.at)}`, last.blocks, reading.blocks, host);
  if (changes.length) {
    return [
      ...changes,
      makeElement("p", "", SAVE_VERSION_TEXT),
      actionButton("Save this version", "", () => saveAgain(address, reading, last.at)),
    ];
  }
  const first = versions.length > 1 ? versions[0] : undefined;
  return [
    makeElement("p", "", comparePolicies(last.blocks, reading.blocks).moved ? MOVED_TEXT : NO_CHANGE_TEXT),
    ...(first ? showChanges(`What changed between ${dayOf(first.at)} and ${dayOf(last.at)}`, first.blocks, last.blocks, host) : []),
  ];
}

function actionButton(text: string, about: string, action: () => Promise<void>): HTMLButtonElement {
  const button = makeElement("button", "", text);
  button.type = "button";
  if (about) button.setAttribute("aria-label", `${text} ${about}`);
  onSingleClick(button, action);
  return button;
}

// Draws the Follow part of the page that is explained now.
let drawFollow: (() => Promise<void>) | null = null;

async function showFollow(part: HTMLElement, reading: PageReading & { ok: true }): Promise<void> {
  const address = addressToFollow(reading.url);
  const head = makeElement("h2", "", "Follow");
  if (!address) {
    part.replaceChildren(head, makeElement("p", "", NO_FOLLOW_TEXT));
    return;
  }
  let followed: Followed | null;
  let versions: SavedVersion[];
  try {
    followed = await findFollowed(address);
    versions = await getVersions(address);
  } catch {
    part.replaceChildren(head, makeElement("p", "", SAVED_ERROR_TEXT));
    return;
  }
  part.replaceChildren(
    head,
    makeElement("p", "", followed ? `${FOLLOWED_TEXT} ${savedOn(followed.at)}` : FOLLOW_TEXT),
    makeElement("p", "", address),
    ...(followed ? compareSaved(address, versions, reading) : []),
    followed
      ? actionButton("Unfollow", "", () => stopFollowing(address))
      : actionButton("Follow", "", () => startFollowing(address, reading))
  );
}

async function redrawSaved(): Promise<void> {
  await drawFollow?.();
  if ($saved.querySelector("p")) await showSaved();
}

// A followed policy was saved or deleted, here or in another popup. What we show
// must stay true. During an action this waits until the action is done.
let followedChanged = false;

async function showFollowedChange(): Promise<void> {
  followedChanged = false;
  const shown = () =>
    [$reading, $saved]
      .flatMap((part) => [...part.querySelectorAll("p"), ...part.querySelectorAll("button")])
      .map((node) => node.textContent)
      .join("\n");
  const before = shown();
  await redrawSaved();
  if (shown() !== before) setStatus("");
}

onFollowedChange(() => {
  followedChanged = true;
  if (!actionBusy) void showFollowedChange();
});

async function startFollowing(address: string, reading: PageReading & { ok: true }): Promise<void> {
  try {
    const saved = await follow(address, reading, Date.now());
    setStatus(saved.ok ? "Saved. You follow this policy now." : FOLLOW_ERRORS[saved.error] ?? SAVE_FOLLOW_ERROR_TEXT);
  } catch {
    setStatus(SAVE_FOLLOW_ERROR_TEXT);
  }
  await redrawSaved();
}

async function saveAgain(address: string, reading: PageReading & { ok: true }, last: number): Promise<void> {
  try {
    const saved = await saveVersion(address, reading, Date.now(), last);
    setStatus(saved.ok ? "Saved. Next time we compare with this version." : FOLLOW_ERRORS[saved.error] ?? SAVE_FOLLOW_ERROR_TEXT);
  } catch {
    setStatus(SAVE_FOLLOW_ERROR_TEXT);
  }
  await redrawSaved();
}

async function stopFollowing(address: string): Promise<void> {
  try {
    const done = await unfollow(address);
    setStatus(done.ok ? "The saved copy is deleted." : "Could not delete the saved copy. Try again.");
  } catch {
    setStatus("Could not delete the saved copy. Try again.");
  }
  await redrawSaved();
}

const SAVED_TEXT =
  "Your Allow and Refuse answers, your settings and the policies you follow are saved on this device only. To see what changed, open a policy and press “Explain this page” there.";
const DELETE_TEXT =
  "This deletes your answers, your settings and every policy you follow. It does not delete cookies now. After that the standard answers count again: auto-reject is on, and cookies for statistics, advertising and social media can be deleted.";

async function showSaved(): Promise<void> {
  let all: Followed[];
  try {
    all = await getFollowed();
  } catch {
    // Deleting must stay possible when reading fails.
    $saved.replaceChildren(makeElement("p", "", SAVED_ERROR_TEXT), deletePart());
    return;
  }
  const parts: HTMLElement[] = [makeElement("p", "", SAVED_TEXT)];
  if (!all.length) parts.push(makeElement("p", "", "You do not follow any policy."));
  for (const { address, title, at } of all) {
    parts.push(
      makeElement("p", "page-link", title),
      makeElement("p", "", address),
      makeElement("p", "", savedOn(at)),
      // A damaged address is shown, but never opened.
      ...(addressToFollow(address) === address ? [actionButton("Open", title, () => openAddress(address))] : []),
      actionButton("Unfollow", title, () => stopFollowing(address))
    );
  }
  $saved.replaceChildren(...parts, deletePart());
}

function deletePart(): HTMLElement {
  const part = makeElement("div", "delete-all");
  const ask = async () => {
    const warning = makeElement("div", "warning");
    const actions = makeElement("div", "warning-actions");
    const confirm = actionButton("Delete everything now", "", deleteAll);
    confirm.className = "confirm-refuse";
    actions.replaceChildren(confirm, actionButton("Cancel", "", async () => $saved.replaceChildren()));
    warning.replaceChildren(makeElement("p", "warning-text", DELETE_TEXT), actions);
    part.replaceChildren(warning);
  };
  part.appendChild(actionButton("Delete everything", "", ask));
  return part;
}

async function deleteAll(): Promise<void> {
  let done = false;
  try {
    done = (await deleteEverything()).ok;
  } catch {
    // Said below.
  }
  if (!done) {
    setStatus("Could not delete what is saved. Try again.");
    return;
  }
  $saved.replaceChildren();
  $reading.replaceChildren();
  await refresh();
  setStatus("Everything that was saved is deleted.");
}

async function showReading(reading: PageReading & { ok: true }, host: string): Promise<void> {
  const parts: HTMLElement[] = [makeElement("p", "reading-title", reading.title || "This page has no title.")];
  const explained = explainPolicy(reading.blocks, host);
  if (!explained.ok) {
    parts.push(makeElement("p", "", EXPLAIN_REASONS[explained.reason]));
    $reading.replaceChildren(...parts);
    return;
  }
  parts.push(makeElement("p", "", ABOUT_TEXT));
  if (reading.hiddenText) parts.push(makeElement("p", "", HIDDEN_TEXT));
  if (reading.gaps) parts.push(makeElement("p", "", GAPS_TEXT));
  const short = showShort(explained.parts);
  if (short.children.length) parts.push(makeElement("h2", "", "In short"), short);
  for (const { title, topics } of explained.parts) {
    if (topics.length) parts.push(makeElement("h2", "", title), ...topics.map(showTopic));
  }
  if (explained.notFound.length) {
    parts.push(
      makeElement("h2", "", "Not found"),
      makeElement("p", "", `${explained.notFound.join(", ")}. ${NOT_FOUND_TEXT}`)
    );
  }
  const followPart = makeElement("div", "follow");
  parts.push(showCookies(reading.blocks), followPart, makeElement("p", "", LEGAL_TEXT));
  $reading.replaceChildren(...parts);
  drawFollow = () => showFollow(followPart, reading);
  await drawFollow();
}

function sayReading(text: string): void {
  $reading.replaceChildren(makeElement("p", "", text));
}

// A result belongs to one page. Take it away when that page goes.
browser.tabs.onUpdated.addListener((tabId, info) => {
  if (!shownPage || tabId !== shownPage.tabId) return;
  if (info.status !== "loading" && info.url === undefined) return;
  pageVersion++;
  $bannerResult.textContent = "";
  if ($reading.querySelector("p")) sayReading(PAGE_CHANGED_SAVE_TEXT);
});

async function showBannerResult(): Promise<void> {
  const version = pageVersion;
  if (!shownPage) return;
  const target = { tabId: shownPage.tabId, url: shownUrl };
  let reply: unknown;
  try {
    reply = await browser.tabs.sendMessage(target.tabId, { type: "banner-result" });
  } catch {
    return;
  }
  const fields = ownFields(reply);
  if (Object.keys(fields).length !== 1) return;
  const text =
    fields.banner === "rejected"
      ? BANNER_REJECTED_TEXT
      : fields.banner === "hidden"
        ? BANNER_HIDDEN_TEXT
        : null;
  if (!text) return;
  const after = await openTab();
  if (!after || version !== pageVersion) return;
  $bannerResult.textContent = text;
}

// Asks the open page once and shows the answer, if it is still the same page.
async function askPage<Reply>(
  type: "read-page" | "find-privacy-pages" | "unblock",
  show: (reply: Reply, target: { url: string; host: string }) => void | Promise<void>
): Promise<void> {
  const version = pageVersion;
  $reading.replaceChildren();
  drawFollow = null;
  const target = await openTab();
  if (!target) {
    sayReading(PAGE_CHANGED_SAVE_TEXT);
    return;
  }
  let reply: Reply | null | undefined;
  try {
    reply = await browser.tabs.sendMessage(target.tabId, { type, url: target.url }, { frameId: 0 });
  } catch {
    // No answer: said below.
  }
  const after = await openTab();
  if (!after || version !== pageVersion) {
    sayReading(PAGE_CHANGED_SAVE_TEXT);
    return;
  }
  if (reply) await show(reply, target);
  else sayReading(READ_ERROR_TEXT);
}

function readPage(): Promise<void> {
  return askPage<PageReading>("read-page", (reply, target) => {
    if (!reply.ok) sayReading(READ_REASONS[reply.reason] ?? READ_ERROR_TEXT);
    else if (reply.url !== target.url) sayReading(PAGE_CHANGED_SAVE_TEXT);
    else return showReading(reply, target.host);
  });
}

function findPages(): Promise<void> {
  return askPage<PrivacyLinks>("find-privacy-pages", (reply, target) => {
    if (reply.url !== target.url) sayReading(PAGE_CHANGED_SAVE_TEXT);
    else showLinks(reply);
  });
}

const UNBLOCKED_TEXT =
  "We hid what covered the page. Reload the page to bring it back. If it asked about cookies, it has no answer from this button.";
const SCROLL_TEXT = "The page can scroll again. Reload the page to undo this.";
const NOT_BLOCKED_TEXT = "We found nothing that we can safely hide.";

function unblockPage(): Promise<void> {
  return askPage<Unblocked>("unblock", (reply, target) => {
    if (reply.url !== target.url) sayReading(PAGE_CHANGED_SAVE_TEXT);
    else if (reply.hidden) sayReading(UNBLOCKED_TEXT);
    else sayReading(reply.scroll ? SCROLL_TEXT : NOT_BLOCKED_TEXT);
  });
}

function showLinks({ links, more }: PrivacyLinks): void {
  const web = links.filter(({ address }) => /^https?:\/\//.test(address));
  if (!web.length) {
    sayReading(more ? `${NO_LINKS_TEXT} ${PART_SEARCHED_TEXT}` : NO_LINKS_TEXT);
    return;
  }
  const parts: HTMLElement[] = [makeElement("p", "", LINKS_TEXT)];
  for (const { label, address } of web) {
    const button = makeElement("button", "", "Open");
    button.type = "button";
    button.setAttribute("aria-label", `Open ${label}`);
    onSingleClick(button, () => openLink(address));
    parts.push(makeElement("p", "page-link", label), makeElement("p", "", address), button);
  }
  if (more) parts.push(makeElement("p", "", MORE_LINKS_TEXT));
  $reading.replaceChildren(...parts);
}

// A link of the page opens only while that page is still open.
async function openLink(address: string): Promise<void> {
  const version = pageVersion;
  if (!(await openTab()) || version !== pageVersion) {
    sayReading(PAGE_CHANGED_SAVE_TEXT);
    return;
  }
  await openAddress(address);
}

// The only place that opens a page: an address that the popup shows.
async function openAddress(address: string): Promise<void> {
  try {
    await browser.tabs.create({ url: address });
  } catch {
    setStatus("Could not open this page.");
  }
}

onSingleClick($readPage, readPage);
onSingleClick($findPages, findPages);
onSingleClick($unblock, unblockPage);
onSingleClick($showSaved, showSaved);

async function start(): Promise<void> {
  actionBusy = true;
  try {
    await refresh();
    void showBannerResult();
  } finally {
    actionBusy = false;
    lockControls(false);
  }
}

start();
