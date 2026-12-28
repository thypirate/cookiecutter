import browser from "./browser.js";
import { CATEGORIES, classify } from "./cookie-db.js";
import { describeCookie } from "./ai.js";
import {
  getState,
  setSitePolicy,
  setNetworkBlocking,
  setAutoReject,
  decisionFor,
  baseDomain,
} from "./storage.js";

const $content = document.getElementById("content");
const $site = document.getElementById("site-label");
const $status = document.getElementById("status");
const $blockTrackers = document.getElementById("block-trackers");
const $autoReject = document.getElementById("auto-reject");
const $blockedCount = document.getElementById("blocked-count");

$blockTrackers.addEventListener("change", async () => {
  await setNetworkBlocking($blockTrackers.checked);
  setStatus($blockTrackers.checked ? "Tracker blocking on." : "Tracker blocking off.");
});

$autoReject.addEventListener("change", async () => {
  await setAutoReject($autoReject.checked);
  setStatus($autoReject.checked ? "Auto-reject on (reload pages)." : "Auto-reject off.");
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
  const groups = {};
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
    if (guess && CATEGORIES[guess.category]) {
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
    const decision = decisionFor(state, domain, cat);

    const section = document.createElement("section");
    section.className = "category";
    section.innerHTML = `
      <div class="category-head">
        <span class="category-title">${meta.label}
          <span class="count">(${items.length})</span></span>
        <span class="toggle">
          <button data-decision="allow" class="${decision === "allow" ? "on" : ""}">Allow</button>
          <button data-decision="refuse" class="${decision === "refuse" ? "on" : ""}">Refuse</button>
        </span>
      </div>
      <p class="category-blurb">${meta.blurb}</p>
    `;

    const list = document.createElement("div");
    for (const { cookie, info } of items) {
      const row = document.createElement("div");
      row.className = "cookie";
      row.innerHTML = `
        <div class="name">${cookie.name}</div>
        <div class="desc${info.ai ? " ai" : ""}">${info.desc}</div>
        ${info.owner ? `<div class="owner">🏢 ${info.owner}</div>` : ""}
      `;
      list.appendChild(row);
    }
    section.appendChild(list);

    section.querySelectorAll(".toggle button").forEach((btn) => {
      btn.addEventListener("click", () => onDecide(domain, cat, btn.dataset.decision));
    });

    $content.appendChild(section);
  }
}

async function onDecide(domain, category, decision) {
  await setSitePolicy(domain, category, decision);
  if (decision === "refuse") {
    const res = await browser.runtime.sendMessage({ type: "sweep", domain });
    setStatus(res?.removed ? `Removed ${res.removed} cookie(s).` : "Will block new ones.");
  } else {
    setStatus("Allowed.");
  }
  await refresh();
}

async function updateBlockedCount(tabId) {
  if (tabId == null) return;
  const res = await browser.runtime.sendMessage({ type: "getCount", tabId });
  const n = res?.count || 0;
  $blockedCount.textContent = n
    ? `🚫 ${n} tracker request${n === 1 ? "" : "s"} blocked here`
    : "No tracker requests blocked here yet";
}

async function refresh() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  let domain = null;
  try {
    domain = tab?.url ? baseDomain(new URL(tab.url).hostname) : null;
  } catch {
    domain = null;
  }
  if (!domain) {
    $content.innerHTML = `<p class="hint">Open a normal web page to inspect its cookies.</p>`;
    $site.textContent = "—";
    $blockedCount.textContent = "";
    return;
  }
  await updateBlockedCount(tab.id);
  const state = await getState();
  $blockTrackers.checked = state.networkBlocking;
  $autoReject.checked = state.autoReject;
  const cookies = (await browser.cookies.getAll({})).filter(
    (c) => baseDomain(c.domain) === domain
  );
  const groups = await enrichUnknown(groupByCategory(cookies));
  render(domain, state, groups);
}

refresh();
