import browser from "./browser.js";
import { CATEGORIES, classify } from "./cookie-db.js";
import { describeCookie } from "./ai.js";
import {
  getState,
  setSitePolicy,
  setAutoReject,
  decisionFor,
  decide,
  baseDomain,
} from "./storage.js";

const $content = document.getElementById("content");
const $site = document.getElementById("site-label");
const $status = document.getElementById("status");
const $autoReject = document.getElementById("auto-reject");

let savedAutoReject = true;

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

function render(domain, state, groups) {
  $site.textContent = domain;
  $content.innerHTML = "";

  const present = CATEGORY_ORDER.filter((c) => groups[c]?.length);
  if (!present.length) {
    $content.innerHTML = `<p class="hint">No cookies found for this site. 🎉</p>`;
    return;
  }

  for (const cat of present) {
    const meta = CATEGORIES[cat];
    const items = groups[cat];
    const effective = decisionFor(state, domain, cat);
    const isNecessary = cat === "necessary";

    const section = makeElement("section", "category");
    const head = makeElement("div", "category-head");
    const title = makeElement("span", "category-title", meta.label);
    title.appendChild(makeElement("span", "count", ` (${items.length})`));
    head.appendChild(title);

    if (isNecessary) {
      head.appendChild(makeElement("span", "always-kept", "Always kept"));
    } else {
      const toggle = makeElement("span", "toggle");
      for (const choice of ["allow", "refuse"]) {
        const btn = makeElement(
          "button",
          effective === choice ? "on" : "",
          choice === "allow" ? "Allow" : "Refuse"
        );
        btn.setAttribute("data-decision", choice);
        btn.addEventListener("click", () => {
          if (choice === "allow") onAllow(domain, cat);
          else onRefuseClick(section, domain, cat);
        });
        toggle.appendChild(btn);
      }
      head.appendChild(toggle);
    }
    section.appendChild(head);
    section.appendChild(makeElement("p", "category-blurb", meta.blurb));

    const decisions = items.map((entry) => ({
      ...entry,
      decision: decide(state, domain, entry.info),
    }));

    if (effective === "refuse" && !isNecessary) {
      const counts = new Map();
      for (const { decision } of decisions) {
        if (decision.action !== "keep") continue;
        counts.set(decision.reason, (counts.get(decision.reason) || 0) + 1);
      }
      for (const [reason, count] of counts) {
        section.appendChild(
          makeElement("p", "kept-note", keptNoteText(reason, count))
        );
      }
    }

    const list = document.createElement("div");
    for (const { cookie, info } of decisions) {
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

function showWarning(section, domain, category) {
  if (section.querySelector(".warning")) return;
  const warning = makeElement("div", "warning");
  warning.appendChild(makeElement("p", "warning-text", warningText(category)));
  const actions = makeElement("div", "warning-actions");

  const confirm = makeElement("button", "confirm-refuse", "Refuse anyway");
  confirm.setAttribute("type", "button");
  confirm.addEventListener("click", async () => {
    let res;
    try {
      res = await setSitePolicy(domain, category, "refuse", {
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
    await sweepAndReport(domain, category);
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

async function sweepAndReport(domain, category) {
  let res;
  try {
    res = await browser.runtime.sendMessage({
      type: "sweep",
      domain,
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

async function onAllow(domain, category) {
  let res;
  try {
    res = await setSitePolicy(domain, category, "allow");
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

async function onRefuseClick(section, domain, category) {
  let res;
  try {
    res = await setSitePolicy(domain, category, "refuse");
  } catch {
    setStatus("Could not save your choice. Try again.");
    return;
  }
  if (res?.needsWarning) {
    showWarning(section, domain, category);
    return;
  }
  if (!res?.ok) {
    setStatus("Could not save your choice. Try again.");
    return;
  }
  await sweepAndReport(domain, category);
  await refresh();
}

async function refresh() {
  $autoReject.disabled = true;
  let tabRead = false;
  let rawUrl = "";
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    tabRead = true;
    rawUrl = typeof tab?.url === "string" ? tab.url : "";
  } catch {
    tabRead = false;
  }
  if (!tabRead) {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    $site.textContent = "—";
    return;
  }
  let domain = null;
  if (rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (url.protocol === "http:" || url.protocol === "https:") {
        domain = baseDomain(url.hostname);
      }
    } catch {
      domain = null;
    }
  }
  if (!domain) {
    $content.innerHTML = `<p class="hint">Open a normal web page to inspect its cookies.</p>`;
    $site.textContent = "—";
    return;
  }
  let state;
  let cookies;
  try {
    state = await getState();
    savedAutoReject = Boolean(state.autoReject);
    $autoReject.checked = savedAutoReject;
    $autoReject.disabled = false;
    cookies = (await browser.cookies.getAll({})).filter(
      (c) => baseDomain(c.domain) === domain
    );
  } catch {
    $content.innerHTML = `<p class="hint">Could not check the cookies. Try again.</p>`;
    return;
  }
  const groups = await enrichUnknown(groupByCategory(cookies));
  render(domain, state, groups);
}

refresh();
