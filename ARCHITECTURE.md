# The Platter — Code Explained

A deep dive into how the extension is built: each file, the data model, and how
a cookie travels from "set by a site" to "explained, decided on, and enforced."

---

## 1. Big picture

The Platter is scoped to **cookies, cookie banners, and privacy
notices** — nothing else. Network-level tracker blocking was removed in
0.2.0 to keep it focused on cookies and consent UI. Use a content blocker as
well if you want request blocking:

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
   "Reject all" / hides notices          deletes only recognised or confirmed
   (EasyList Cookie List selectors)      refused cookies; Necessary stays
                                                    │
                                                    ▼
                                         popup shows what's present
                                         + Allow/Refuse toggles
```

- **Banner layer** answers the site's consent popup for you (reject) or hides
  the privacy notice.
- **Reader** reads the visible text of the open page only when you press
  **Explain this page**. The popup explains an English privacy or cookie
  policy from that text. It changes nothing and takes no decision.
- **Cookie layer** deletes a refused cookie only when it is recognised (exact
  or vendor) or when the user confirmed the warning for a name guess or unknown
  cookie. Necessary cookies always stay.

The popup and the cookie cleanup share one decision model, so they never
disagree.

---

## 2. File-by-file

Run `npm run build` before loading or testing the extension. TypeScript writes
the source modules to `dist/src/` and the build script copies the manifest,
icons, HTML, CSS, licences and generated banner list. Load `dist/` in the
browser. Shared declarations live in `src/types.d.ts` and
`src/globals.d.ts`; declaration files do not produce JavaScript.

### `manifest.json` — the wiring
Manifest V3. Declares:
- **Permissions:** `cookies` (read/delete), `storage` (save decisions and
  followed policies), and
  `<all_urls>` host access (also exposes the active tab URL without `tabs`).
- **Background:** the built ES-module service worker (`src/background.js`),
  emitted from `src/background.ts`.
- **Action:** the toolbar popup (`src/popup.html`).
- **Content scripts:** the banner list and banner handler run on every page and
  frame, while `src/reader.js` and `src/unblock.js` are separate plain scripts in the
  top frame only.
- **CSP:** `content_security_policy.extension_pages` only allows self-hosted
  scripts, styles and images, and blocks connections and form submissions.
- **`minimum_chrome_version`:** `"130"`, because older versions do not report
  `hasCrossSiteAncestor` on partitioned cookies.
- **Firefox:** it has no extension service worker, so it starts the same file
  through `background.scripts`. Chrome ignores that entry. `strict_min_version` is
  `162.0`, the only version that was tested. `data_collection_permissions` says
  that nothing is collected.

### `browser-test/` — tests in a real browser
`npm run test:browser` loads `dist/` in a new, throwaway Chromium with Playwright
(`playwright-core`, for development only; it is not part of the extension). Every
`.test` address leads to a small server on this computer, and no other site can
be reached. Each test starts the extension anew and fails if it did not load. The
popup opens in a window of its own, so the toolbar itself and private windows are
not tested.

### `firefox-test/` — tests in a real Firefox
`npm run test:firefox` loads `dist/` in a new, throwaway profile of the Firefox on
this computer (set `FIREFOX` to use another path). It needs no package: Node talks
to Firefox's own remote control (WebDriver BiDi). It presses buttons in the real
toolbar popup. Firefox may only reach this computer: a closed proxy without a way
around it blocks the rest, and each test fails if a connection to another computer
was seen. Private windows and a restart are not tested.

`.github/workflows/test.yml` runs the other tests on GitHub after a push and for a pull
request. It can only read the code, has no secrets and uploads nothing.

### `src/browser.ts` — cross-browser shim
```js
const api = globalThis.browser ?? globalThis.chrome;
export default api;
```
Firefox exposes the promise-based `browser.*` API; Chrome/Edge/Brave expose
`chrome.*`, which also returns promises in MV3 when you omit the callback. So
every other file imports `browser` and the same code runs on both — no polyfill
dependency.

### `src/cookie-db.ts` — the brain (classification)
Turns a raw cookie into a human explanation. It exports:

- **`CATEGORIES`** — the six buckets, each with a `label`, a plain-language
  `blurb`, what refusing does (`ifRefused`) and an `intrusive` flag:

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
     category + owner + description. Google, Microsoft and GitHub sign-in names
     keep Necessary but lose that company owner and description on another
     site's host. Google's country domains (such as `google.pt`) count as
     another host here, because a pattern for them would also match strangers.
  3. **Protected name rules** — consent tools, security prefixes, session
     and login names (including camel-case login/session/token names, the
     `.`, `:`, `-` and `_` separator rule, and framework cookies such as
     `.ASPXAUTH`, `.AspNetCore.*`, Drupal `SESS…`, Laravel `remember_…`,
     WordPress, Keycloak, OpenCart, PrestaShop, ColdFusion/Lucee, AWS load
     balancer, Cognito and Auth0), Cloudflare `__cf…` and CSRF names, kept as necessary before
     vendor or loose guesses.
  4. **Vendor rules** — confirmed case-sensitive whole-name patterns with
     narrow limits (Google Analytics/Ads including `__gads`, `__gpi`,
     `__utmb`, `__utmc`, `__utmt`, `__utmv`, `__utmz` and the
     `_gat_UA-…`, `_gat_gtag_UA_…`, `_dc_gtm_UA-…` forms, Hotjar, Microsoft,
     Matomo, Mixpanel, Amplitude, HubSpot, Pinterest including `_epik`/
     `_derived_epik`, Segment, Snap `_scid`, X `_twclid`, LinkedIn `li_sugr`,
     WordPress logged-in names).
  5. **Loose name rules** — name regex guesses such as `criteo`, `segment`,
     `heap`, `twitter`/`guest_id` and preference names. The popup marks these
     as guesses and shows a possible owner with “Maybe”.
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
simple banner-container id/class rules. Loaded before the built `content.js` (see
`manifest.json`), which uses it in its hide fallback. Regenerate it from a
fresh copy of the EasyList file to update.

### `src/storage.ts` — the decision model
The single source of truth, persisted in `chrome.storage.local`.
`src/follow.ts` keeps its own `followed:<address>` keys in the same
`storage.local` and uses the same lock. `getState()` does not read them.

- **`DEFAULT_POLICY`** — the global default decision per category.
- **`getState()`** → `{ policy, storedPolicy, siteChoices, siteChoiceAcks, policyAcks, autoReject }`.
  - `policy` — merged defaults for display only.
  - `storedPolicy` — explicit global choices exactly as stored, never defaults.
  - `siteChoices` — per-store, per-key overrides, e.g.
    `{ "0": { "www.example.com": { analytics: "allow" }, ".example.com": { analytics: "allow" } } }`.
  - `siteChoiceAcks` — saved warning acknowledgements with the same nested shape.
  - `policyAcks` — saved global warning acknowledgements per category.
  - `autoReject` — the banner auto-reject switch (default `true`).
  - The old `sites` and `siteAcks` are never read.
- **`setGlobalPolicy / setSitePolicy / clearSitePolicy / setAutoReject`** —
  mutators. `setSitePolicy` takes a place `{ storeId, host }` and changes one
  category under every key of that host in one locked write; all other keys,
  stores and categories stay. An empty store ID or unusable host returns
  `{ ok: false, error: "invalid-site" }` and writes nothing. A Refuse needs
  `{ acknowledge: true }` unless every key of the host already has a saved
  Refuse for that category and its own acknowledgement exactly `true`; a
  leftover flag alone does not skip the warning. Without it nothing is written
  and the call returns `{ ok: false, needsWarning: true }`. Necessary cannot be
  refused. A confirmed Refuse saves the choice and acknowledgement in one write
  for every key; Allow removes the acknowledgement from every key. Reset clears
  the same keys in that store only.
- **`siteKeys(host)`** — returns the keys a choice saves under, in order: the
  host, its dot key and each parent at a dot, for example `www.example.com`,
  `.www.example.com`, `.example.com`. IPs and single names such as `localhost`
  use only themselves. A final dot makes another site and stays on every key:
  `www.example.com.` gives `www.example.com.`, `.www.example.com.`, `.example.com.`.
  Unusable hosts (empty, upper case, invalid labels, ports) return `[]`.
- **`cookieKey(cookie)`** — one key: the host for a host-only cookie, a leading
  dot for a shared cookie. If `hostOnly` is missing, a leading dot in `domain`
  means shared. An unusable domain, a shared IP or a shared single name gives
  `null`.
- **`covers(host, cookie)`** — true when `siteKeys(host)` contains
  `cookieKey(cookie)`. The path is ignored, and the two always agree.
- **`choiceFor(state, { storeId, key }, category)`** — resolves
  `{ decision, origin }`: **a per-key site override wins over the global
  choice, which wins over the default.** `decisionFor` returns only the
  effective decision.
- **`decide(state, { storeId, key }, info)`** — the shared decision used by
  display, events and sweeps. Returns `{ action, origin, reason }` with `action`
  `keep` or `delete` and `origin` `site`, `global` or `default`. With a null key
  it keeps the cookie with reason `unknown-site`. In order: Necessary keeps,
  Allow keeps, a missing or unknown source or category keeps, then the rule
  table applies. A refused category deletes `exact` and `vendor` matches. A
  `pattern` (name guess) or `unknown` cookie is deleted only for an explicit
  site or global Refuse with an acknowledgement from that same scope; otherwise
  it stays. A `domain` (company guess) always stays. A default Refuse never
  deletes a guess or unknown cookie.

### `src/page.ts` — shared page helpers
The worker and the popup share the same six pure helpers except `hasWholeKey`,
which only the worker calls:
- **`pageOf(tab)`** returns `{ tabId, scheme, host }` for a tab with an integer
  `id` and a valid HTTP(S) address; otherwise `null`. `scheme` is `"http"` or
  `"https"` and `host` is the URL's hostname.
- **`storeOf(stores, tabId)`** returns the id of the one cookie store that lists
  the tab. It returns `null` for none, several, or an id that is not a
  non-empty string.
- **`ownFields(value)`** returns a new object without a prototype that holds
  only the value's own fields. An array or anything that is not an object
  returns an empty object. The worker passes the message and sender through it
  first, and the popup passes the answers to `choose` and `sweep` through it.
- **`isPartitioned(cookie)`** returns true when `partitionKey` is neither
  `undefined` nor `null`.
- **`hasWholeKey(cookie)`** returns true for an ordinary cookie. A separately
  kept cookie needs its own non-empty text `topLevelSite` and its own boolean
  `hasCrossSiteAncestor`.
- **`isOwnPartition(page, cookie)`** returns true only when the partition key's
  own `hasCrossSiteAncestor` is exactly `false`, its own `topLevelSite` is a
  text of the form scheme and host only (no port, path or anything else), the
  scheme is that of the page, and the host is the page's host or a parent of
  it at a dot. Everything else is false: an empty key, a missing or odd field,
  inherited fields or another site.

### `src/background.ts` — the engine (service worker)
One job: **clean up refused cookies, check the page, save choices and apply
confirmed sweeps.**
```js
browser.cookies.onChanged.addListener(({ cookie, removed, cause }) => { ... });
```
When a cookie is freshly set, the worker classifies it and reads `getState()`.
If its own `placeOf(cookie)` decision is not `delete`, it stops without reading
any cookie. Otherwise it reads the whole reach of one `cookies.remove`: ordinary
cookies with the same name visible at the cookie's address, plus the unchanged
partition key when the cookie is kept separately. Every cookie in that reach
must still decide `delete` before one removal is sent. The fresh decision,
reach check and removal run together under the `the-platter-choices` lock,
so a choice write cannot finish inside that operation. Incomplete keys and
missing or failed reach checks keep the cookie. Removal events, non-explicit
causes and a missing store are ignored.

`identity(cookie)` joins store, name, domain, `hostOnly`, path, `topLevelSite`
and `hasCrossSiteAncestor`, never the value. `placeOf(cookie)` uses the cookie's
store for ordinary and own-site separate cookies. A separate cookie inside
another site uses an empty store, so only global and default choices count.
`reachOf(cookie)` rejects a key that is not whole, reads ordinary cookies with
`url`, `name` and `storeId`, and reads the exact unchanged partition key too
when needed. It rejects another store and rejects the answer when the target
cookie is missing. The cookies in the reach are read before the choice lock.
The fresh decision, the check of that reach and the removal run together under
the lock.

`removeCookie(cookie)` sends one call with the address, name and store, plus
the unchanged whole key for a separate cookie. It never retries without that
key and ignores the browser's return details.

The popup only asks. The message listener passes both the message and the
sender through `ownFields` first and uses only the results. The worker accepts
messages only when `sender.id` is this extension and `sender.url` without query
or hash equals `runtime.getURL("src/popup.html")` (a sender with a tab is
fine).

- **Page check.** Before each save and each sweep the worker runs the same
  check. It reads `getAllCookieStores()` first and `tabs.get(tabId)` last, so the
  tab is fresh. The answer is **changed** if the tab id is not an integer, the
  tab is gone, `active` is not `true`, `incognito` is not `false`, `pageOf`
  returns `null`, the scheme or host differs from the message, or `storeOf` is
  not the message's store. If the store lookup throws, the answer is **error**.
  Another path, query or port on the same scheme and host is not a change.
  No extra permission is needed: host access already shows the address.
- **Save.** Message: `{ type: "choose", tabId, storeId, scheme, host, category,
  decision, acknowledge }`. A wrong sender gets `{ ok: false, error:
  "not-allowed" }` with no read. A changed page gets `{ ok: false, error:
  "page-changed" }`; a store error or a thrown save gets `{ ok: false, error:
  "error" }`. Otherwise the worker calls `setSitePolicy({ storeId, host },
  category, decision, { acknowledge: msg.acknowledge === true })` and returns
  its result. The worker derives the keys and ignores extra fields such as a
  key list.
- **Sweep.** Message: `{ type: "sweep", tabId, storeId, scheme, host, category }`.
  The async sweep runs the sender check inside the function, so a thrown check
  answers with the error result. After the sender check, the worker keeps its
  store, host and category checks
  first: an unusable store or host, or an unknown or Necessary category,
  answers zero counts. Then it runs the page check and reads no choice or
  cookie before it. A changed page answers zero counts plus `pageChanged: true`;
  an error answers `{ removed: 0, kept: 0, failed: 0, error: true }`. Then it
  answers zero counts and reads no cookies if the host's own key
  (`siteKeys(host)[0]`) is not explicitly refused by a site or global choice.
  It reads `getAll({ storeId, partitionKey: {} })`. It accepts only cookies
  covered by the page that are ordinary or kept separately for that page. It
  touches only the requested category. A cookie is refused only when its own
  site or global Refuse is explicit and `decide()` says `delete`; every other
  cookie counts as kept. For each refused cookie, it reads the whole reach and
  then, under the choice lock, reads the choices again, checks the same
  category through the whole reach and sends the removal. It stops if the
  host's own Refuse changed. It keeps a cookie whose own Refuse changed, and
  blocks the removal when any cookie in the reach is not strictly refused.
  A missing or failed reach is unchecked; a thrown removal does not stop later
  cookies.
  The worker reads the store once more after attempted removals or unchecked
  rows and counts from that jar alone. Sent identities are counted first:
  gone is `removed`, still present is `failed`. An unchecked identity counts as
  `failed` only while it is still present. `blocked` and `kept` then count only
  identities not already counted. Each identity counts once. If the last read
  fails, the answer has `removed: 0`, `failed: 0` and `error: true`. It does
  not read the jar one last time when nothing was attempted or unchecked. It
  always answers the popup. Error logging is omitted. Forged extra fields are
  ignored.


### `src/content.ts` — auto-reject cookie banners
A content script injected into every page/frame (`all_frames: true`). When the
`autoReject` setting is on (default), it dismisses the website's own consent
popup using two paths that share one safety check:
1. **Vendor path** — for a button that matches a paired vendor selector, walk
   up (across open shadow hosts, through dialogs and panels) to that vendor's
   own container. The whole label must be a known reject label in the vendor
   table or a label from `COOKIE_REJECT_LABEL`; accept labels are vetoed. The
   price check in point 3 counts here too.
   Sourcepoint's banner is the page of a frame, so its container is
   `.message-container`. A vendor can have reject words of its own (`labels`), such
   as “No, thanks” on Ryanair. They count only in that vendor's container. A listed vendor selector that fails its container or
   label check never falls back to the strict path.
2. **Strict path** — for unpaired selectors and ordinary controls, require the
   whole visible label to be an allowed English reject label. A whole label
   that refuses cookies by name (`COOKIE_REJECT_LABEL`) needs a dialog, fixed or
   known container, but no check of the text around it. All
   other labels require banner evidence inside the nearest dialog, fixed panel
   or curated HIDE container. Generic dialogs and fixed panels also need a
   visible Accept all / Accept all cookies choice in the same panel. An empty
   rendered `innerText` stays empty.
   Labels with conflicting title/ARIA, or unresolved label references, are
   skipped. So is a button when a part inside it has another `alt`, `title` or
   `aria-label`, a slot, a shadow root or an `aria-labelledby`, when the style
   sheet adds words to it, or when its text is transparent, tiny, cut away or
   outside the button. That includes a filter, a transform that shrinks the
   letters, letters in the colour behind them, and a faded part around the
   button. A description that says “accept” or cannot be found also stops it. The place of each piece of text is measured. A picture,
   canvas, frame or background picture in a button, also one that the style sheet
   adds before or after it, may show other words, so that button is skipped too. Text in footer, aside, contentinfo or
   complementary boilerplate is excluded unless it is the panel itself. A
   generic panel's name (`aria-label` and `aria-labelledby`), description
   (`aria-describedby`), every heading (or a cookie category such as “Analytics”), each sentence
   before “we use cookies”
   and every question must be about cookies, privacy or consent. Each later
   sentence must be about that too, or use a word that cookie banners have
   (`BANNER_WORDS`), have no word outside the list `BANNER_TEXT`, and name no
   other subject (`OTHER_SUBJECT`). Words such as
   “data” or “site” alone do not count. "Our/this site uses cookies" counts
   like "we use cookies". Requests, invitations, bookings and the
   like (`OTHER_DECISION`) always stop the click, also beside “cookies” and, in a
   heading or name, in a vendor's own container. If that container has words
   beside its controls, one must be about cookies, privacy or consent
   (`COOKIE_WORD`, `VENDOR_TOPIC`, in several languages). A sentence that
   asks to accept, reject or approve something else, such as invitations, also
   stops the click. A colon,
   semicolon, dash, bar or new line also ends a sentence. Slotted text counts where it is shown.
3. **Safety checks** — both paths collect and deduplicate candidates across
   open roots and click only when exactly one is eligible. Controls must be
   native buttons or `input[type=button]` without a form owner (only a paired
   vendor control may be a link, with no href or a same-page `#`), visible,
   enabled, not inert, on-screen and not nested interactive. A label that it can
   read as accept is never clicked. Nothing is clicked when the vendor's
   container, or any dialog, fixed layer or known container around the button,
   shows words for a price or a subscription (`PAID`, six languages, accents
   ignored). It also knows prices without a currency sign, such as “5 a month”. The list
   cannot be complete. An element without a `click()` method, such
   as an SVG link, is left alone, so its banner can still be hidden.
   Just before the click, six points of every line of the label must show the
   button itself, so nothing covers it or cuts it off. In a frame, the browser
   must also say (`IntersectionObserver`) that 90% of the button is on screen.
   If not, nothing is clicked.
   A layer that lets clicks through (`pointer-events: none`) is looked for
   separately. This finds common ones that are fixed to the screen: with a
   background, a picture or a drawing, also `::before` and `::after`. Then nothing
   is clicked. It is not a full check: a layer that is not fixed or is made in
   another way is missed, and one behind the banner can stop a click. A frame
   cannot see a cover that the page around it lays over the frame.
4. **Hide fallback** — after 8 seconds of visible time, hide known banner
   containers — the curated CMP list plus the ~7,700 EasyList Cookie List
   selectors from `banner-db.js` — if nothing was clicked. It skips protected
   privacy notices and policy updates, everything around or inside protected
   notices, and content in `main`, `article` or `role=main` across open shadow
   roots and slots unless it floats in a fixed/dialog layer. A long-list match
   with text hides only if it has cookie/consent evidence, at most 2000
   characters, and floats (fixed, sticky or dialog) or contains a visible button
   that rejects, accepts or closes (“Continue” and “Settings” do not count). It
   floats when it is a layer, is inside one, or has all its text in one; a single
   floating button is not enough. In the normal page flow, a heading such as
   “Cookie Policy”, “Privacy notice” or “How long we keep your data” always keeps
   it, whatever buttons it has. An
   empty backdrop hides too. Curated containers may be longer and need no cookie
   words when they float. In the page, one with text must use a word for cookies
   and have an answer button; a button that only closes counts up to 400
   characters. Any container with such a heading and no answer button stays, also a
   curated or floating one. “Close account” is not an answer button. It never changes page scroll, so a site that locked scrolling for its
   banner may stay locked after hiding.

It uses a `MutationObserver` + short poll only while `document.visibilityState`
is `visible` and a recursive root walker that pierces **shadow DOM**. The 8 s
timer counts visible time only; it pauses while hidden and resumes with the
time left.
It listens to `storage.onChanged` before the first promise read of `autoReject`
(a missing value means on, a failed read does nothing), and turning the switch
off stops all clicking, hiding, timers, observers and listeners at once.
Toggling it on needs a page reload. It clicks at most once per document and
never hides after a click. Each frame keeps only whether it rejected or hid a
banner. When the popup opens, it asks every frame once for `banner-result`.
Only this extension's popup in a normal window gets an answer, and the answer
has one field: `banner`, either `"rejected"` or `"hidden"`. A hidden result is
delayed for 150 ms so a reject from another frame can win. Nothing is said
when no frame knows an outcome, and no address, label, page text or cookie is
included. Many sites keep an invisible banner after it was answered, so a hidden
element counts only when it has text about cookies and visible text, or a visible
frame with a consent name. This is a guess. It can count a short notice about
cookies, and a frame cannot see that the outer page made it invisible. So the
popup only says "something that looked like a cookie banner".

A frame keeps its result until it is loaded again. Some sites change their
address without loading a page, so the popup says "since this page loaded". A
site that reloads or removes the frame also removes the result.

The popup writes the one matching result into `<p id="banner-result">` with
`textContent`. It clears it if the address changes or there is no exact answer.
Toggle lives in the popup.

### `src/reader.ts` — read a page on request
The manifest loads this plain content script in the top frame only. It answers
two exact messages from this extension's popup (`read-page` and
`find-privacy-pages`), only for the
sender's open HTTP(S) address. It also checks that the popup is in a normal
window and that the request is for the top frame. Private windows get no
answer.

Nothing is read until the popup asks. The reader walks visible headings,
paragraphs, list items and table cells in document order, including text in open
shadow roots, assigned slots and closed `<details>`. The whole body is read, not only its main part, because a policy may have text
beside it. Headers, footers and sidebars are therefore read too. CSS can show
parts in another order than the document has them. Texts in the same table row
carry the same `row` number, so a cookie name is kept beside its own cells. The
whole text of a row's first cell is marked `first`. A cell with several texts,
one that spans columns, and the rows below a first cell that reaches down are not.

The walk skips scripts, navigation, frames, dialogs and fixed layers. Visible
ones inside a sentence leave `[…]`, because they may hold a “not”; scripts and
styles never do. Words in a picture (`alt`, or any text in an SVG) and words that
the style sheet adds leave `[…]` too. So does a wide picture, because it may show
words that we cannot read; a square one is taken for an icon. An item of a list inside a list carries its `level` (2 or more).
Button text is read, because policy pages often use a button to open a section.
A visible form field, switch or editable part is not read: it leaves `[…]` in
the text and sets `gaps`, so that “We [switch] sell data” never becomes “We sell
data”. A heading stays one piece, also with blocks inside it. `aria-hidden` text is included when it is visible.
Text hidden by `display`, `opacity`, `visibility` or `content-visibility` is
not returned, but its length is counted, also in shadow roots.

The result is refused rather than cut when the page has fewer than 200
characters, more than 500,000 characters, more than 200,000 nodes or more than
400 levels. If hidden text reaches 500 characters, the popup tells the user.
The answer contains the page address, title (cut with “…” after 300
characters), language, `hiddenText`, `gaps` and the text blocks. It is
held only in the popup. It is never logged or sent, and is saved only when the
user presses **Follow**. The browser then tells every open part of the
extension about the change, also `content.ts` in other tabs, which ignores it.
Web pages cannot see it.

For `find-privacy-pages`, the reader looks through the whole page, including
menus, banners and open shadow roots, but leaves out links that cannot be seen
or whose name is partly skipped, colourless, tiny, cut off or outside the page.
The visible link name decides, in English only; the address is not searched. A
link is left out when a part of its name cannot be read. It returns
at most ten unique HTTP(S) addresses. Each has no user name or password, is
no longer than 2,000 characters and is not a place on the current page. If a
long page or an eleventh link stops the walk, it says there may be more.
If no link was found by then, the popup says that only a part was searched.

### `src/unblock.ts` — hide a popup that covers the page
A plain content script in the top frame. It answers one message from our popup, `unblock`, with
the same checks as the reader: our popup, this exact HTTP(S) address, a normal window. It never
runs by itself, never clicks and saves nothing. A reload brings everything back.

1. It looks at three points in the middle of the window (50%, 25% and 75% of the height) and takes
   the outermost layer there. A layer is fixed, an open modal dialog, absolute with a z-index of 50
   or more, or a shadow host whose own box is somewhere else.
2. It hides the layer with `display: none`, but only if the layer holds no `main` or `article`, and
   the page has at least 200 characters of text outside it and more outside than inside. This protects
   app pages and video players. An open modal dialog is closed first, because it locks the page even
   when it is hidden. A layer that could be the page itself ends the search.
3. It repeats this at most eight times.
4. If the page is taller than the window, it lets `html` and `body` scroll up and down again. Only
   this button may change `overflow-y`. The automatic path in `content.ts` must never do it.

It answers with the number of hidden layers and whether scrolling changed.

### `src/policy-rules.ts` — explain a policy in simple words
This popup-only module is pure: text blocks and the site's host go in, and an
explanation comes out. It first checks the words for English, not the page's
`lang` attribute, and stops if 20% or more of the long sentences look foreign.
It then requires at least two privacy, personal-data or cookie-policy signs.

Fixed rules cannot know what a company does, so our words never say it. The
rules sort sentences into 23 topics by common words. Each topic has one line in
plain words that is true for every site. Six topics (collecting, sharing and
selling data, ads, training AI, using cookies) also say how each sentence
sounds: yes, maybe, no with a limit, no, or unclear. Only a clear sentence with
the site as its subject gets a sound. Doubt, a quotation, a question, a gap, a
limiting heading, a table cell or more than 700 characters makes it unclear.

A list item keeps the lines above it, up to five levels. Words such as
“However” or “Except” keep a sentence with the one before it, also across
blocks. Such a line can also open a list; then each item keeps it. A question
stays with its answer, and without one it is unclear. A yes needs the plain form:
your data for ads or AI, and cookies as the thing that is used. Every excerpt is an exact piece of the
page; separate pieces are shown apart.

The topic says “no” only if every sentence with its words is a plain no.
“Partly” means a plain no beside sentences that we cannot tell. A yes beside a
no means “not clear”. At most three sentences are shown, or one of each sound
first, and the rest are counted. Topics whose words were not found are named;
the popup says that it could not find a sentence, not that there is none. The rules never say that a site is safe or
recommend a choice.

### `src/policy-cookies.ts` — place cookie names in a policy
This popup-only module is pure: cookie names and page text blocks go in, and
one match for each name comes out. A whole name must have the same capitals and
no letter, digit or `_` joined to it, also not with signs such as `--` or `+`
between them. With only a sign beside it, such as a footnote star, the result is
"We cannot tell". The same is said for other signs between letters, such as `!`
or `|`. A placeholder form with something joined to either side is another name.
A placeholder form can only match a longer name when its part
before the placeholder has at least four characters, and words in brackets must
say that they stand for something, such as `<container id>`. A name without `_`
that is short, a known brand or an ordinary word counts as named only when it is
all the text of a row's first cell; elsewhere the result is "We cannot tell".

A quote comes from the same table row first, then a heading with the paragraph
below it, or one sentence. A heading inside a table takes no text from outside its
row. A long piece is cut around the name and says so. A missing name is
reported only as "Name not found". The module says where a name is, not what the
cookie does or that the site hides something.

The page is compared only when `explainPolicy()` accepts it as an English
privacy or cookie policy.

### `src/policy-changes.ts` — what changed in a policy
This popup-only module is pure. It compares two texts sentence by sentence. The
same sentences are taken out one to one; other quote marks and spaces do not
count as a change. A changed sentence is a pair that shares most words (at
least 0.65, and 0.10 better than any other, on both sides). Everything else is
new or gone. Over 4,000,000 possible pairs it does not look for pairs. Long
sentences are cut, but never between the first and the last difference. `moved` is set when only the
order differs. `compareTopics()` names topics that sound different or that only
one text has.

### `src/follow.ts` — followed policies
This popup-only module is the only place that saves page text. It accepts an
address only when `addressToFollow()` can keep its origin and path without a
query, a `#/` or `#!` fragment, or a user name or password. The decoded path may
have only letters, digits, spaces and a few signs, so a session, a mail address
or an escaped query is refused. So is a long mix of letters and digits. A plain
name in a path cannot be recognised; the popup shows the address first. Each address is
stored once as a
`{ title, versions: [{ at, blocks, hiddenText, gaps }] }` record with at most
two versions, oldest first. The 256 KiB limit is per version, and all followed
policies are limited to 5 MiB, counted in UTF-8 bytes with their keys.
`getVersions()` returns an empty list for a damaged record. `saveVersion()`
keeps the version before and refuses to save when the last saved date is not
the one the user compared with. A save never replaces, cuts or
pushes out another record. Damaged records are still listed so that they can be
deleted. `onFollowedChange()` tells the popup when a policy was saved or deleted,
also by another popup. `deleteEverything()` clears all of `storage.local`, including answers
and settings; after that the defaults count again.

### `src/explain-cookie.ts` — one cookie in plain words
`explainCookie(cookie, info, now)` takes a cookie and its `classify()` result and returns the
lines that the popup shows. It decides nothing and never reads a value.
- `does` — the description. A guess from the name starts with “Our guess from the name:”.
- `from` — the company, with “Maybe” for a guess from the name, or `null`.
- `stays` — until the browser closes, or the end date the browser has now. A site can renew a
  cookie, so the text never promises that date. A missing or unusable date says that we do not know.

### `src/popup.{html,css,ts}` — the UI
What you see when you click the toolbar icon.

`popup.ts` flow on open (`refresh()`):
1. Find the active tab and read its `id`, `url` and `incognito`. If
   `incognito` is not exactly `false`, show “The Platter does not work in
   private windows yet.”, read no cookies, save nothing and leave the
   auto-reject box disabled.
2. Use `pageOf(tab)` to require an HTTP(S) URL and take its full host and
   scheme. Load `getAllCookieStores()` and use `storeOf(stores, tab.id)` to
   require exactly one store to list the tab ID; otherwise show “Could not
   check the cookies. Try again.”
3. Load `getState()`, set the "Auto-reject website cookie banners" checkbox.
   Call `cookies.getAll({ storeId, partitionKey: {} })` and keep cookies in that
   store that `covers(host, cookie)` accepts and that are either ordinary or
   pass `isOwnPartition(page, cookie)`. Foreign separate cookies, ones with a
   cross-site ancestor and sibling-site ones are ignored;
   `groupByCategory()` via `classify()`. The site label shows the full host.
   When the host has more than one key, one note under the label says the
   choice also covers shared cookies and the last choice wins. The box is
   known only after a good state read. A failed first read stays unknown and
   disabled; a failed later tab, store or state read leaves a known box at its
   saved value. A private or non-web page makes the box unknown.
   `shownNames` keeps only the names of cookies still in this list, never
   their values. Deleted cookies are not compared.
4. `render()` — one section per present category with a count, blurb, what
   refusing does, and for each cookie its name, a scope line and the lines from
   `explainCookie()`: description, `🏢 owner` and how long it stays. The scope line says
   whether the cookie is host-only or shared, adds a path restriction when one
   is present, and marks cookies kept separately by the browser. Necessary has
   no buttons and says **Always kept**. Other categories show **Allow/Refuse**
   with the effective choice highlighted. Each row is decided with its own key;
   when those choices differ, neither button is highlighted and **Mixed**
   appears. If a refused choice keeps cookies, a note says how many and why. It
   counts only cookies whose own choice is Refuse. Separate own-site cookies
   are listed without a special note.

   After the present categories, an empty note introduces every other category
   except Necessary. Each gets a title, `(0)`, **Allow/Refuse**, and Mixed when
   the site's keys disagree, but no description, note or cookie rows. The same
   controls remain available when the jar is empty, below “No cookies found for
   this site. 🎉”. Each cookie's separate scope line is directly under its
   name. Hint pages do not get these controls. All UI is built with
   `createElement`, `textContent`, `appendChild` and `replaceChildren`; popup
   text never uses `innerHTML`.

The popup adds disabled **Explain this page** and **Find privacy pages** buttons
until it has a normal HTTP(S) page. `askPage()` sends one `read-page`,
`find-privacy-pages` or `unblock` message to frame 0 and rechecks the active tab, address and
private-window flag before and after the answer. If anything changes, no text
is shown. `tabs.onUpdated` takes a shown or expected result away when that tab
reloads or gets another address; it needs no extra permission. A page that
replaces its text without a new address is not noticed.
The result passes the text and host to `explainPolicy()`. It shows the title,
what was left out, “In short”, up to four parts with a closed `<details>` block
per topic, and the topics that were not found. A message says when the text is
not English or does not look like a privacy or cookie policy. The popup also
says that “sounds like” is a guess and that this is not legal advice.
Empty, hidden-only and too-long pages receive their own text. All page text is
inserted with `textContent`; the result is cleared when the popup can no longer
show the page. For an accepted policy, a "This site's cookies" section groups
the listed names as "Named here", "Maybe meant here", "We cannot tell" and
"Name not found", with a quote from the page. Cookies already deleted are not
compared. When the listed names change, the comparison goes away and the popup
asks for a new click; it does not read the page again by itself.

The **Follow** section appears only for an accepted explanation. A new page
takes it away. Explaining a followed page also compares it with the last saved
version and saves nothing. When nothing changed and there are two versions,
it shows the change between those two. At most 50 entries per group are shown
and the rest is counted. **What is saved here** also works without a web page.
It lists followed policies with **Open** buttons for valid addresses and asks
for a second click before **Delete everything**. `openLink()` and that button
both use `openAddress()`, which has the one `browser.tabs.create` call.
Follow, Unfollow, listing and deleting all use the shared busy state. When
another popup changes what is saved, the section and an open list are drawn
again and an old message goes away. During an action that waits until the end.

Link results show each visible name, the full address and one **Open** button.
The English-only limit is said when no links are found. The popup also says
when there may be more links and explains that opening one is like a normal
click. `openLink()` rechecks that the same page is still open and was not
reloaded, then opens the shown address. No tab opens without that click.
The privacy scanner allows one exact page-message call and one exact
`browser.tabs.create({ url: address })` call, in the popup only.

The popup no longer imports `setSitePolicy`. It keeps the page of the list it
shows (`tabId`, `storeId`, `scheme`, `host`) and sends exactly that with every
click, including **Refuse anyway**. It never reads the tab again for a click.
Clicking Allow sends `{ type: "choose", tabId, storeId, scheme, host, category,
decision: "allow", acknowledge: false }`; the worker saves a per-site
Allow and removes any saved acknowledgement. Clicking Refuse sends the same
message with `decision: "refuse"` and `acknowledge: false`. If the shared rule
needs a warning, an inline warning appears inside the category with **Refuse
anyway** and **Cancel**. Unidentified uses its own warning text; other
categories use the guess warning. The text says what may be deleted now and
later, so it is also true for an empty category. Cancel writes and sends
nothing. Refuse anyway
sends the choose message with `{ acknowledge: true }`; only after `ok: true`
does the popup send `{ type: "sweep", tabId, storeId, scheme, host, category }`
for that category only, then refresh.

One shared busy state wraps Allow, Refuse, Refuse anyway and the auto-reject
box. A second action returns at once. Actions reject disabled or detached
controls. Allow, Refuse and Refuse anyway also ignore repeat mouse clicks
(`detail > 1`) while keeping keyboard activation. The helper clears the status,
disables every current button
including Cancel and the box, awaits the action, and unlocks the buttons and
box together in `finally`, after the listing finishes or the action fails. A
status stays until the next action or auto-reject change clears it; there is no
short timer.

After a successful Allow or sweep, `refresh()` compares the new tab, store,
scheme and host with the page shown for that action. Any difference shows “The
page changed. Open The Platter again.” and keeps the action's status, without
putting that status under a new site's name.

The answer to `choose` is passed through `ownFields` first. A field counts as
present when it is not `undefined`. The popup checks the answer in this order:
- `error` is `"page-changed"`: replace the list with the hint “The page changed.
  Open The Platter again.”, set the label to “—”, remove the shared-cookie
  note, send no sweep, and do not refresh.
- `ok` is `true`, no `error`, and no `needsWarning`: saved. Only this answer
  shows “Allowed.” or sends a sweep.
- `ok` is `false`, `needsWarning` is `true`, and no `error`: show the warning.
- `ok` is `false` and no `needsWarning`: “Could not save your choice. Try again.”
- Everything else, including `{}`, no answer, a rejected message or an unclear
  or mixed answer: “Could not check if your choice was saved. Open
  The Platter again.” No sweep.
- `pageChanged` on a sweep: replace the list with the hint “Your choice is
  saved. The page changed, so the cookies already there were not cleaned up.
  Open The Platter again.”, set the label to “—”, remove the shared-cookie
  note, and do not refresh.

The status joins applicable parts in this order: removed, failed, blocked and
error. For one blocked cookie it says “1 stays: deleting it would also delete
another cookie with the same name.” For more it says that count stays because
deletion would also delete other cookies with the same name. An error joins
“Could not check the rest.” An invalid `blocked` value says nothing. With no
part it says “Nothing to remove now.” No reply, and an answer whose `removed`,
`kept` or `failed` is not a safe whole number of 0 or more, says “Could not
check the cookies. Try again.” A truthy error with zero removed also uses that
text. `refresh()`
never writes the status line, so these results stay. The footer says recognised
cookies are tried for deletion when refused unless that would also delete
another cookie that stays; guesses stay unless confirmed, and company-domain
guesses always stay.
The checkbox calls `setAutoReject()`, read by the content script on the next
page load. It uses the same action lock as the buttons. It returns to the saved
value after failure, shows the saved value after success, and unlocks with the
buttons in both cases. The box shows a dash while its value is not known.
If the worker never answers, the popup stays locked until it is opened again.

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
| Recognize more cookies / services | `KNOWN`, `SCOPED_NAMES`, `SCOPED_EXACT`, `PROTECTED_RULES`, `VENDOR_RULES`, `LOOSE_RULES`, `DOMAINS` in `cookie-db.ts` |
| Dismiss more cookie banners | `VENDOR_RULES` / `UNPAIRED_SELECTORS` / `HIDE_SELECTORS` in `content.ts`, or regenerate `banner-db.js` from the EasyList Cookie List |
| Change default allow/refuse | `DEFAULT_POLICY` in `storage.ts` |
| Add a lifetime "trackers blocked" total | persist a counter in `storage.ts`, update in `background.ts` |
