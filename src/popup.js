import browser from "./browser.js";
import { CATEGORIES, classify } from "./cookie-db.js";
import { describeCookie } from "./ai.js";
import {
  getState,
  setSitePolicy,
  setAutoReject,
  decide,
  choiceFor,
  cookieKey,
  covers,
  siteKeys,
} from "./storage.js";

const $content = document.getElementById("content");
const $site = document.getElementById("site-label");
const $status = document.getElementById("status");
const $autoReject = document.getElementById("auto-reject");

const SITE_NOTE_TEXT =
  "Your choice also covers cookies this site shares with related addresses. The last choice wins.";

let savedAutoReject = true;
let siteNote = null;

function updateSiteNote(host) {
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

const CATEGORY_ORDER = [
  "necessary",
  "functional",
  "analytics",
  "advertising",
  "social",
  "unknown",
];

function groupByCategory(cookies) {
  const groups = Object.create(null);
  for (const cookie of cookies) {
    const info = classify(cookie);
    (groups[info.category] ??= []).push({ cookie, info });
  }
  return groups;
}

// Ask the AI placeholder to identify anything the static DB couldn't.
// Returns null today; when enabled it moves cookies out of "unknown".
async function enrichUnknown(groups) {
  const unknowns = groups.unknown ?? [];
  if (!unknowns.length) return groups;

  const results = await Promise.all(
    unknowns.map(({ cookie }) =>
      describeCookie({ name: cookie.name, domain: cookie.domain })
    )
  );

  const stillUnknown = [];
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

function setStatus(text) {
  $status.textContent = text;
  if (text) setTimeout(() => (($status.textContent = "")), 2500);
}

function makeElement(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function warningText(category) {
  return category === "unknown"
    ? "We don’t know what these cookies do. Deleting them could log you out of this site."
    : "Some of these are only a guess from the cookie’s name. Deleting a wrong guess could break part of this site.";
}

function keptNoteText(reason, count) {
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

function render(host, storeId, state, groups) {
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
    const rows = groups[cat].map((entry) => {
      const place = { storeId, key: cookieKey(entry.cookie) };
      return {
        ...entry,
        place,
        choice: choiceFor(state, place, cat),
        decision: decide(state, place, entry.info),
      };
    });
    const decisions = new Set(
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
      for (const choice of ["allow", "refuse"]) {
        const btn = makeElement(
          "button",
          effective === choice ? "on" : "",
          choice === "allow" ? "Allow" : "Refuse"
        );
        btn.setAttribute("data-decision", choice);
        btn.addEventListener("click", () => {
          if (choice === "allow") onAllow(hostPlace, cat);
          else onRefuseClick(section, hostPlace, cat);
        });
        toggle.appendChild(btn);
      }
      head.appendChild(toggle);
    }
    section.appendChild(head);
    section.appendChild(makeElement("p", "category-blurb", meta.blurb));

    if (!isNecessary) {
      const counts = new Map();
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

function showWarning(section, place, category) {
  if (section.querySelector(".warning")) return;
  const warning = makeElement("div", "warning");
  warning.appendChild(makeElement("p", "warning-text", warningText(category)));
  const actions = makeElement("div", "warning-actions");

  const confirm = makeElement("button", "confirm-refuse", "Refuse anyway");
  confirm.setAttribute("type", "button");
  confirm.addEventListener("click", async () => {
    let res;
    try {
      res = await setSitePolicy(place, category, "refuse", {
        acknowledge: true,
      });
    } catch {
      setStatus("Could not save your choice. Try again.");
      return;
    }
    if (!res?.ok) {
      setStatus("Could not save your choice. Try again.");
      return;
    }
    await sweepAndReport(place, category);
    await refresh();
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

async function sweepAndReport(place, category) {
  let res;
  try {
    res = await browser.runtime.sendMessage({
      type: "sweep",
      storeId: place.storeId,
      host: place.host,
      category,
    });
  } catch {
    res = null;
  }
  if (res?.error) {
    if (res.removed > 0) {
      setStatus(`Removed ${res.removed} cookie(s). Could not check the rest.`);
    } else {
      setStatus("Could not check the cookies. Try again.");
    }
    return;
  }
  if (!res) {
    setStatus("Could not check the cookies. Try again.");
    return;
  }
  if (res.removed) setStatus(`Removed ${res.removed} cookie(s).`);
  else if (res.failed) setStatus(`Could not remove ${res.failed} cookie(s).`);
  else setStatus("Nothing to remove now.");
}

async function onAllow(place, category) {
  let res;
  try {
    res = await setSitePolicy(place, category, "allow");
  } catch {
    setStatus("Could not save your choice. Try again.");
    return;
  }
  if (!res?.ok) {
    setStatus("Could not save your choice. Try again.");
    return;
  }
  setStatus("Allowed.");
  await refresh();
}

async function onRefuseClick(section, place, category) {
  let res;
  try {
    res = await setSitePolicy(place, category, "refuse");
  } catch {
    setStatus("Could not save your choice. Try again.");
    return;
  }
  if (res?.needsWarning) {
    showWarning(section, place, category);
    return;
  }
  if (!res?.ok) {
    setStatus("Could not save your choice. Try again.");
    return;
  }
  await sweepAndReport(place, category);
  await refresh();
}

async function refresh() {
  $autoReject.disabled = true;
  updateSiteNote(null);
  let tab;
  try {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  } catch {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    $site.textContent = "—";
    return;
  }
  if (!tab) {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    $site.textContent = "—";
    return;
  }
  if (tab.incognito !== false) {
    $content.innerHTML = `<p class="hint">Cookie Cutter does not work in private windows yet.</p>`;
    $site.textContent = "—";
    return;
  }
  let host = null;
  const rawUrl = typeof tab.url === "string" ? tab.url : "";
  if (rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (url.protocol === "http:" || url.protocol === "https:") {
        host = url.hostname;
      }
    } catch {
      host = null;
    }
  }
  if (!host) {
    $content.innerHTML = `<p class="hint">Open a normal web page to inspect its cookies.</p>`;
    $site.textContent = "—";
    return;
  }
  let stores;
  try {
    stores = await browser.cookies.getAllCookieStores();
  } catch {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    $site.textContent = "—";
    return;
  }
  const matching = Array.isArray(stores)
    ? stores.filter(
        (store) =>
          store && Array.isArray(store.tabIds) && store.tabIds.includes(tab.id)
      )
    : [];
  if (
    matching.length !== 1 ||
    typeof matching[0].id !== "string" ||
    !matching[0].id
  ) {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    $site.textContent = "—";
    return;
  }
  const storeId = matching[0].id;
  $site.textContent = host;
  let state;
  let cookies;
  try {
    state = await getState();
    savedAutoReject = Boolean(state.autoReject);
    $autoReject.checked = savedAutoReject;
    $autoReject.disabled = false;
    const all = await browser.cookies.getAll({ storeId });
    cookies = all.filter(
      (cookie) =>
        cookie &&
        cookie.storeId === storeId &&
        covers(host, cookie)
    );
  } catch {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    return;
  }
  const groups = await enrichUnknown(groupByCategory(cookies));
  render(host, storeId, state, groups);
}

refresh();
