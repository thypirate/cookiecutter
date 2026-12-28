# Cookie Guardian — Code Explained

A deep dive into how the extension is built: each file, the data model, and how
a cookie travels from "set by a site" to "explained, decided on, and enforced."

---

## 1. Big picture

Cookie Guardian is scoped to **cookies, cookie banners, and privacy
notices** — nothing else (no network-level blocking):

```
                ┌─────────────────────────────────────────────┐
                │              Your decisions                 │
                │  global policy  +  per-site overrides       │
                │        (chrome.storage.local)               │
                └───────────────┬─────────────────────────────┘
                                │
              ┌─────────────────┴──────────────────┐
              ▼                                     ▼
   BANNERS (in the page)                 COOKIES (in the jar)
   content script auto-clicks            cookies.onChanged listener
   "Reject all" / hides notices          deletes refused cookies
   (EasyList Cookie List selectors)                 │
                                                    ▼
                                         popup shows what's present
                                         + Allow/Refuse toggles
```

- **Banner layer** answers the site's consent popup for you (reject) or hides
  the privacy notice.
- **Cookie layer** deletes any cookie that gets set in a refused category.

Both are driven by one shared decision model so the popup and the cleanup
never disagree.

---

## 2. File-by-file

### `manifest.json` — the wiring
Manifest V3. Declares:
- **Permissions:** `cookies` (read/delete), `storage` (save decisions), and
  `<all_urls>` host access (also exposes the active tab URL without `tabs`).
- **Background:** an ES-module service worker (`src/background.js`).
- **Action:** the toolbar popup (`src/popup.html`).
- **CSP:** `content_security_policy.extension_pages` only allows self-hosted
  scripts, styles and images, and blocks connections and form submissions.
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
  | `unknown` | no | allow |

  Unknown cookies stay unless the user explicitly refuses them.

- **`classify(cookie)`** — the core function. It tries, in order:
  1. **Scoped exact names** — names such as `IDE`, `test_cookie`, `li_at`,
     `li_sugr`, `bscookie`, `bcookie`, `lidc`, `YSC`, `c_user`, `xs` and `ct0`
     only count on their documented hosts (exact host or a dot-boundary
     subdomain). On any other host the result is unknown at once and later
     rules are not tried.
  2. **`KNOWN`** — exact cookie-name table (e.g. `_ga` → Google Analytics,
     `OptanonConsent` → OneTrust consent), using own properties only. Returns
     category + owner + description.
  3. **Protected name rules** — consent tools, security prefixes, session,
     login and CSRF names, kept as necessary before vendor or loose guesses.
  4. **Vendor rules** — confirmed case-sensitive whole-name patterns with
     narrow limits (Google Analytics/Ads, Hotjar, Microsoft, Matomo, Mixpanel,
     Amplitude, Pinterest, LinkedIn `li_sugr`, WordPress logged-in names).
  5. **Loose name rules** — name regex guesses such as `criteo`, `segment`,
     `heap`, `twitter`/`guest_id` and preference names.
  6. **`DOMAINS`** — if the name is unrecognized, the *setting domain* usually
     reveals who it is (anything on `.doubleclick.net` → Google, advertising).
  7. Fallback → `unknown`.

  Every result carries an **`owner`** (the organization), resolved from the name
  or, failing that, from the domain via `ownerForDomain()`, plus a **`source`**
  (`exact`, `vendor`, `pattern`, `domain` or `unknown`) and an **`inferred`**
  flag. Only `pattern` and `domain` results are inferred, so the worker skips
  guesses by default.

  > **Design choice:** consent-platform cookies (OneTrust, Cookiebot,
  > Usercentrics, Didomi, TrustArc, CookieYes, Quantcast, Osano, Sourcepoint,
  > Termly, iubenda, Cookie Information, Piwik PRO, Crownpeak, Consent Pro) are
  > all **`necessary`** — refusing the cookie that *remembers your refusal*
  > would be counterproductive.

### `src/banner-db.js` — the banner list (EasyList Cookie List)
A generated, plain content script that defines `globalThis.__CG_EASYLIST_HIDE`:
~7,700 cookie-banner / privacy-notice **hide selectors** derived from
`easylist_cookie_general_hide.txt` in the EasyList repository, filtered to
simple banner-container id/class rules. Loaded before `content.js` (see
`manifest.json`), which uses it in its hide fallback. Regenerate it from a
fresh copy of the EasyList file to update.

### `src/storage.js` — the decision model
The single source of truth, persisted in `chrome.storage.local`.

- **`DEFAULT_POLICY`** — the global default decision per category.
- **`getState()`** → `{ policy, sites, autoReject }`.
  - `policy` — global decision per category.
  - `sites` — per-domain overrides, e.g. `{ "example.com": { analytics: "allow" } }`.
  - `autoReject` — the banner auto-reject switch (default `true`).
- **`setGlobalPolicy / setSitePolicy / clearSitePolicy / setAutoReject`** —
  mutators.
- **`decisionFor(state, domain, category)`** — resolves the effective decision:
  **a per-site override wins over the global policy.** This one function is
  consulted by both the popup and the cleanup worker.
- **`baseDomain(host)`** — reduces `.foo.example.co.uk` to its registrable base
  (`example.co.uk`) so cookies and rules group per real site. (Simplified
  public-suffix handling — good enough for normal sites.)

### `src/background.js` — the engine (service worker)
One job: **clean up refused cookies.**
```js
browser.cookies.onChanged.addListener(({ cookie, removed, cause }) => { ... });
```
When a cookie is freshly set, it `classify()`s it, looks up `decisionFor()`, and
if the decision is `refuse`, calls `cookies.remove()`. The `sweep(domain)`
function does the same across all existing cookies for a site (triggered by the
popup when you change a setting, so choices apply retroactively).


### `src/content.js` — auto-reject cookie banners
A content script injected into every page/frame (`all_frames: true`). When the
`autoReject` setting is on (default), it dismisses the website's own consent
popup using two paths that share one safety check:
1. **Vendor path** — for a button that matches a paired vendor selector, walk
   up (across open shadow hosts, through dialogs and panels) to that vendor's
   own container. The whole label must be a known reject label in the vendor
   table; accept labels are vetoed. A listed vendor selector that fails its
   container or label check never falls back to the strict path.
2. **Strict path** — for unpaired selectors and ordinary controls, require the
   whole visible label to be an allowed English reject label and require banner
   evidence inside the nearest dialog, fixed panel or curated HIDE container.
   Generic dialogs and fixed panels also need a visible Accept all / Accept all
   cookies choice in the same panel. Labels with conflicting title/ARIA or
   unresolved label references are skipped.
3. **Safety checks** — both paths collect and deduplicate candidates across
   open roots and click only when exactly one is eligible. Controls must be
   native buttons or `input[type=button]` without a form owner (only a paired
   vendor control may be a link, with no href or a same-page `#`), visible,
   enabled, not inert, on-screen and not nested interactive. Accept labels are
   never clicked.
4. **Hide fallback** — after 8 seconds of visible time, hide known banner
   containers — the curated CMP list plus the ~7,700 EasyList Cookie List
   selectors from `banner-db.js` — if nothing was clicked. It skips protected
   privacy notices and everything around or inside them, plus main content
   wrappers, across open shadow roots. It never changes page scroll, so a site
   that locked scrolling for its banner may stay locked after hiding.

It uses a `MutationObserver` + short poll only while `document.visibilityState`
is `visible` and a recursive root walker that pierces **shadow DOM**. The 8 s
timer counts visible time only; it pauses while hidden and resumes with the
time left.
It listens to `storage.onChanged` before the first promise read of `autoReject`
(a missing value means on, a failed read does nothing), and turning the switch
off stops all clicking, hiding, timers, observers and listeners at once.
Toggling it on needs a page reload. It clicks at most once per document and
never hides after a click. Toggle lives in the popup.

### `src/ai.js` — disabled AI assist stub
For cookies that land in `unknown`, this is a **stub**: `callModel()` returns
`null`, so the extension works offline and the UI keeps the cautious
"Unidentified" treatment.
- `describeCookie({ name, domain })` — entry point, with an in-memory cache.
- `buildPrompt()` — currently unused. It only formats the cookie name and
  domain, never the cookie value.
- No network call is present or configured.

### `src/popup.{html,css,js}` — the UI
What you see when you click the toolbar icon.

`popup.js` flow on open (`refresh()`):
1. Find the active tab and its `baseDomain`.
2. Load `getState()`, set the "Auto-reject website cookie banners" checkbox.
3. `cookies.getAll()`, keep those whose `baseDomain` matches the site,
   `groupByCategory()` via `classify()`.
4. `enrichUnknown()` — hand any `unknown` cookies to the AI placeholder (no-op
   today).
5. `render()` — one section per category with a count, blurb, **Allow/Refuse**
   toggle, and each cookie's name, description, and `🏢 owner`.

When you click a toggle, `onDecide()` saves a per-site policy via
`setSitePolicy()`; refusing also sends a `sweep` message to delete matching
cookies now. The checkbox calls `setAutoReject()`, read by the content script
on the next page load.

---

## 3. End-to-end example

You visit `news.example.com`, which shows a OneTrust consent banner and sets
an analytics cookie.

1. **Banner layer:** the content script finds the paired OneTrust reject
   button inside `#onetrust-consent-sdk`, checks its whole label is a known
   reject label, clicks it, and the banner is gone — consent answered as
   "reject". (If no safe reject button existed, the banner would be hidden
   after 8 seconds of visible time via the EasyList Cookie List selectors.)
2. **Cleanup layer:** a first-party `_ga` cookie still gets set;
   `cookies.onChanged` classifies it as `analytics`, sees `refuse`, and deletes
   it.
3. **Popup:** you open it and see the cookies grouped by category, each with a
   plain-language description and the owning organization. You flip
   **Analytics → Allow** for this site; the override is saved and applies from
   now on.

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

This companion is separate from the extension, which has no network calls.

---

## 5. Where to extend

| Want to… | Touch |
|----------|-------|
| Recognize more cookies / services | `KNOWN`, `PATTERNS`, `DOMAINS` in `cookie-db.js` |
| Dismiss more cookie banners | `VENDOR_RULES` / `UNPAIRED_SELECTORS` / `HIDE_SELECTORS` in `content.js`, or regenerate `banner-db.js` from the EasyList Cookie List |
| Change default allow/refuse | `DEFAULT_POLICY` in `storage.js` |
| Add a lifetime "trackers blocked" total | persist a counter in `storage.js`, update in `background.js` |
