# Cookie Guardian — Code Explained

A deep dive into how the extension is built: each file, the data model, and how
a cookie travels from "set by a site" to "explained, decided on, and enforced."

---

## 1. Big picture

Cookie Guardian protects you in **two layers**:

```
                ┌─────────────────────────────────────────────┐
                │              Your decisions                 │
                │  global policy  +  per-site overrides       │
                │        (chrome.storage.local)               │
                └───────────────┬─────────────────────────────┘
                                │ read by both
              ┌─────────────────┴──────────────────┐
              ▼                                     ▼
   LAYER 1: BLOCK (before load)          LAYER 2: CLEAN UP (after set)
   declarativeNetRequest rules           cookies.onChanged listener
   stop tracker *requests*               deletes refused *cookies*
              │                                     │
              ▼                                     ▼
   webRequest observer counts            popup shows what's present
   blocked requests → badge              + Allow/Refuse toggles
```

- **Layer 1 (block)** stops a tracker from loading at all.
- **Layer 2 (clean up)** deletes any cookie that still slips through in a
  refused category.

Everything is driven by one shared decision model so the popup, the network
rules, and the cookie cleanup never disagree.

---

## 2. File-by-file

### `manifest.json` — the wiring
Manifest V3. Declares:
- **Permissions:** `cookies` (read/delete), `storage` (save decisions),
  `tabs` (know the active site), `declarativeNetRequest` (block requests),
  `webRequest` (observe + count), and `<all_urls>` host access.
- **Background:** an ES-module service worker (`src/background.js`).
- **Action:** the toolbar popup (`src/popup.html`).
- **`browser_specific_settings.gecko`:** lets the same build load in Firefox.

### `src/browser.js` — cross-browser shim
```js
const api = globalThis.browser ?? globalThis.chrome;
export default api;
```
Firefox exposes the promise-based `browser.*` API; Chrome/Edge/Brave expose
`chrome.*`, which also returns promises in MV3 when you omit the callback. So
every other file imports `browser` and the same code runs on both — no polyfill
dependency.

### `src/cookie-db.js` — the brain (classification)
Turns a raw cookie into a human explanation. It exports:

- **`CATEGORIES`** — the six buckets, each with a `label`, a plain-language
  `blurb`, and an `intrusive` flag:

  | Category | Intrusive? | Default |
  |----------|-----------|---------|
  | `necessary` | no | allow |
  | `functional` | no | allow |
  | `analytics` | yes | refuse |
  | `advertising` | yes | refuse |
  | `social` | yes | refuse |
  | `unknown` | yes | refuse |

- **`classify(cookie)`** — the core function. It tries, in order:
  1. **`KNOWN`** — an exact cookie-name table (e.g. `_ga` → Google Analytics,
     `OptanonConsent` → OneTrust consent). Returns category + owner + description.
  2. **`PATTERNS`** — name regexes for families (`_ga_*`, `_hj*`, `_iub*`,
     LinkedIn `li_*`, generic `session`/`csrf`/`lang`…).
  3. **`DOMAINS`** — if the name is unrecognized, the *setting domain* usually
     reveals who it is (anything on `.doubleclick.net` → Google, advertising).
     This also assigns a category.
  4. Fallback → `unknown`.

  Every result carries an **`owner`** (the organization), resolved from the name
  or, failing that, from the domain via `ownerForDomain()`.

  > **Design choice:** consent-platform cookies (OneTrust, Cookiebot,
  > Usercentrics, Didomi, TrustArc, CookieYes, Quantcast, Osano, Sourcepoint,
  > Termly, iubenda, Cookie Information, Piwik PRO, Crownpeak, Consent Pro) are
  > all **`necessary`** — refusing the cookie that *remembers your refusal*
  > would be counterproductive.

### `src/trackers.js` — the network blocklist
A list of dedicated tracker **request hosts** (not cookie names), each tagged
with `category` + `owner`. Used only by the blocking layer. Exports:
- **`TRACKERS`** — the array.
- **`BLOCKABLE`** — which categories can be network-blocked (`analytics`,
  `advertising`, `social`).
- **`domainsForCategory(cat)`** — hosts to put in a block rule.
- **`trackerCategory(host)`** — which category a request host belongs to (or
  null); matches subdomains too.
- **`trackerUrlPatterns()`** — match patterns to scope the counting listener.

> Hosts are scoped to avoid breakage: we block `facebook.net` (the Pixel) but
> not `facebook.com` (login); `bat.bing.com` but not `www.bing.com`; and we
> deliberately leave YouTube/Vimeo out so embeds keep working.

### `src/storage.js` — the decision model
The single source of truth, persisted in `chrome.storage.local`.

- **`DEFAULT_POLICY`** — the global default decision per category.
- **`getState()`** → `{ policy, sites, networkBlocking }`.
  - `policy` — global decision per category.
  - `sites` — per-domain overrides, e.g. `{ "example.com": { analytics: "allow" } }`.
  - `networkBlocking` — the master on/off switch (default `true`).
- **`setGlobalPolicy / setSitePolicy / clearSitePolicy / setNetworkBlocking`** —
  mutators.
- **`decisionFor(state, domain, category)`** — resolves the effective decision:
  **a per-site override wins over the global policy.** This one function is
  consulted by all three subsystems.
- **`baseDomain(host)`** — reduces `.foo.example.co.uk` to its registrable base
  (`example.co.uk`) so cookies and rules group per real site. (Simplified
  public-suffix handling — good enough for normal sites.)

### `src/background.js` — the engine (service worker)
Does three jobs:

**(a) Clean up refused cookies.**
```js
browser.cookies.onChanged.addListener(({ cookie, removed, cause }) => { ... });
```
When a cookie is freshly set, it `classify()`s it, looks up `decisionFor()`, and
if the decision is `refuse`, calls `cookies.remove()`. The `sweep(domain)`
function does the same across all existing cookies for a site (triggered by the
popup when you change a setting, so choices apply retroactively).

**(b) Block tracker requests.**
`buildRules(state)` converts your decisions into `declarativeNetRequest` rules:
- Category **refused globally** → a `block` rule for its tracker hosts
  everywhere, plus `allow` exceptions (priority 2) for sites you explicitly
  allowed.
- Category **allowed globally** → a `block` rule scoped (via `initiatorDomains`)
  only to sites that refuse it.

`rebuildBlockRules()` swaps the dynamic rule set whenever storage changes, on
install, and on startup. It feature-detects `declarativeNetRequest` so it
no-ops gracefully where unsupported.

**(c) Count blocks for the badge (Privacy Badger style).**
declarativeNetRequest blocks silently, so to *show* a number we **observe** the
same requests with a non-blocking `webRequest.onBeforeRequest` listener
(filtered to `trackerUrlPatterns()`):
```
request to tracker host
   → trackerCategory(host)
   → decisionFor(cachedState, initiatorSite, category) === "refuse"?
       → tabCounts[tabId]++  →  action.setBadgeText({ tabId, ... })
```
- `cachedState` is an in-memory copy of the policy, refreshed on every storage
  change, so the synchronous listener stays fast.
- `initiatorSite(details)` finds the document that made the request across
  browsers (`initiator` on Chrome, `originUrl`/`documentUrl` on Firefox).
- Counts reset on navigation (`tabs.onUpdated` with a new URL) and clear on tab
  close. A `getCount` message lets the popup read the live number.

### `src/content.js` — auto-reject cookie banners
A content script injected into every page/frame (`all_frames: true`). When the
`autoReject` setting is on (default), it dismisses the website's own consent
popup:
1. **Click a known CMP reject button** (OneTrust, Cookiebot, Usercentrics,
   Didomi, Quantcast, CookieYes, Osano, Termly, Sourcepoint, Complianz…).
2. **Text fallback** — click any visible button whose text means "reject"
   (and never one that says accept/agree).
3. **Hide fallback** — after ~8s, hide known banner containers and restore page
   scroll if nothing was clickable.

It uses a `MutationObserver` + short poll (banners load late) and a recursive
root walker that pierces **shadow DOM**. Reads `autoReject` from storage; toggle
lives in the popup.

### `src/ai.js` — optional AI assist (placeholder)
For cookies that land in `unknown`, this *would* ask a model to guess a category
and write a one-line description. Today it's a **stub**: `callModel()` returns
`null`, so the extension is fully offline and the UI keeps the cautious
"Unidentified" treatment.
- `describeCookie({ name, domain })` — entry point, with an in-memory cache.
- `buildPrompt()` — a ready, category-constrained prompt that sends **only the
  cookie name + domain, never its value** (important for a privacy tool).
- To enable: implement `callModel()` to return `{ category, desc, owner }`.

### `src/popup.{html,css,js}` — the UI
What you see when you click the toolbar icon.

`popup.js` flow on open (`refresh()`):
1. Find the active tab and its `baseDomain`.
2. Read the blocked-tracker count (`getCount` message) → header line.
3. Load `getState()`, set the "Block tracker requests" checkbox.
4. `cookies.getAll()`, keep those whose `baseDomain` matches the site,
   `groupByCategory()` via `classify()`.
5. `enrichUnknown()` — hand any `unknown` cookies to the AI placeholder (no-op
   today).
6. `render()` — one section per category with a count, blurb, **Allow/Refuse**
   toggle, and each cookie's name, description, and `🏢 owner`.

When you click a toggle, `onDecide()` saves a per-site policy via
`setSitePolicy()`; refusing also sends a `sweep` message to delete matching
cookies now. Changing the master checkbox calls `setNetworkBlocking()`. Either
write triggers `storage.onChanged` in the worker, which rebuilds the block rules.

---

## 3. End-to-end example

You visit `news.example.com`, which loads Google Analytics and a Meta Pixel.

1. **Block layer:** `analytics` and `advertising` are refused by default, so DNR
   rules already block requests to `google-analytics.com` and `facebook.net`.
   They never load.
2. **Counter:** the `webRequest` observer sees those two blocked requests,
   increments the tab counter, and the toolbar badge shows **2**.
3. **Cleanup layer:** if some first-party analytics cookie still gets set,
   `cookies.onChanged` classifies it as `analytics`, sees `refuse`, and deletes
   it.
4. **Popup:** you open it and see the cookies grouped by category, each with a
   plain-language description and the owning organization, plus
   "🚫 2 tracker requests blocked here." You flip **Analytics → Allow** for this
   site; the override is saved, GA is allowed here from now on, and existing
   refused cookies are swept.

---

## 4. Companion: AI policy explainer (MCP server)

Consent banners almost always link to a dense privacy / cookie policy that
nobody reads. The separate **`policy-explainer-mcp`** project (a sibling folder,
`workspace/policy-explainer-mcp/`) turns those pages into a short, honest
summary using AI.

It's a standalone **MCP server** (Model Context Protocol) so it can be used
immediately from an AI client like Claude Desktop or Claude Code. It exposes
three tools:

| Tool | Role |
|------|------|
| `extract_consent_links` | Find privacy/cookie/terms links on a page (URL or raw HTML). |
| `fetch_policy` | Fetch a policy page → clean, readable text. |
| `explain_policy` | Summarize a policy into four sections: **what data is collected**, **what the cookies do**, **what you're asked to consent to**, and **red flags**. |

Internals: `src/policy.js` fetches + strips HTML and extracts links;
`src/explain.js` calls the **OpenAI** API with a strict JSON prompt
(`OPENAI_MODEL`, default `gpt-4o-mini`) and renders Markdown; `src/index.js`
registers the tools over stdio. Link extraction and fetching work without a key;
only `explain_policy` needs `OPENAI_API_KEY`.

**Why MCP and not inside the extension:** a browser extension can't speak MCP
(stdio/SSE) directly. The core logic in `policy.js` / `explain.js` is
transport-agnostic, so the planned bridge is a tiny HTTP endpoint
(`POST /explain { url }`) wrapping the same functions, which the extension's
popup would call to show the explanation alongside a site's cookies. This is
distinct from the in-extension [`src/ai.js`](src/ai.js) placeholder, which only
labels individual unidentified *cookies*.

---

## 5. Where to extend

| Want to… | Touch |
|----------|-------|
| Recognize more cookies / services | `KNOWN`, `PATTERNS`, `DOMAINS` in `cookie-db.js` |
| Block more tracker endpoints | `TRACKERS` in `trackers.js` |
| Dismiss more cookie banners | `REJECT_SELECTORS` / `HIDE_SELECTORS` in `content.js` |
| Change default allow/refuse | `DEFAULT_POLICY` in `storage.js` |
| Label unidentified cookies with AI | implement `callModel()` in `ai.js` |
| Explain policy pages with AI | the `policy-explainer-mcp` companion server |
| Add a lifetime "trackers blocked" total | persist a counter in `storage.js`, update in `background.js` |
