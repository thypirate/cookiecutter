# CLAUDE.md

@AGENTS.md

The import above loads the shared rules for every agent. Edit them in `AGENTS.md`, not here.

Read `handoff.md` first and keep it updated. The rules are under "Handoff" in `AGENTS.md`.

Your role is to plan. Freebuff or OpenCode implements; the handoff names which one. Do not implement unless I ask you directly. Codex refines and reviews. The steps are under "Workflow" in `AGENTS.md`.

## Commands

```bash
npm ci --ignore-scripts                                     # install once
npm run build                                               # build dist/
npm run typecheck                                           # check TypeScript
npm test                                                    # build, then run all tests
npm run test:browser                                        # build, then test in a real Chromium
npm run test:firefox                                        # build, then test in the Firefox on this Mac
npx --no-install playwright-core install chromium           # its browser, once; a few hundred MB
npm run build && node --test test/banner.test.mjs           # build, then run one file
npm run build && node --test --test-name-pattern="sweep" test/*.mjs
./secret-check.sh .                                         # one known false hit
```

Build before running a test file directly. The browser loads `dist/`, not the
project folder.

To load it by hand, run `npm run build`. Then open `chrome://extensions`, turn
on Developer mode, choose "Load unpacked" and pick `dist/`. Reload the
extension after a build, then reload the page.

## Architecture

Manifest V3. There are three separate contexts:

| Context | Files | Module type |
|---|---|---|
| Service worker | `src/background.ts` | ES module |
| Popup | `src/popup.html`, `src/popup.ts`, `src/popup.css`, `src/explain-cookie.ts`, `src/follow.ts`, `src/policy-changes.ts`, `src/policy-rules.ts`, `src/policy-cookies.ts` | ES module |
| Shared by worker and popup | `src/page.ts` | ES module |
| Every page and frame | `src/banner-db.js`, then `src/content.ts` | Classic scripts. `import` does not work here. |
| Every page, top frame | `src/reader.ts`, `src/unblock.ts` | Classic scripts |
| Shared types | `src/types.d.ts`, `src/globals.d.ts` | Types only |

**Cookies:** `cookies.onChanged` → `classify()` in `src/cookie-db.ts` → `decide()` in `src/storage.ts` → delete only when it says to. Each cookie is decided with its own key (`cookieKey(cookie)`) and its own store. The popup only asks. It keeps the page it shows (`pageOf`) and sends `{type: "choose", tabId, storeId, scheme, host, category, decision, acknowledge}` or `{type: "sweep", tabId, storeId, scheme, host, category}`; it never reads the tab again for a cookie choice. The worker checks the popup sender first, then the page: `getAllCookieStores()` first and `tabs.get(tabId)` last. The tab must be active, not private (`incognito` false), HTTP(S), on the same scheme and host, and listed by exactly one store — the one in the message. A save runs `setSitePolicy()` in the worker, which derives the keys; `acknowledge` counts only when it is exactly `true`. A sweep keeps its store, host and category checks, then does the page check before it reads any choice or cookie, checks the host key choice, and reads only that store. Necessary cookies and domain guesses are never deleted. A name guess or unknown cookie is deleted only after an explicit Refuse with a saved acknowledgement in the same scope. A default Refuse never deletes in a sweep. Separately kept (partitioned) cookies are listed only when they belong to the open page. Foreign partitions ignore site choices. The event and sweep can remove them only with a whole unchanged key, after every cookie in the removal's full reach says `delete`. Sweep counts use one conditional last read only when a removal was attempted or a refused row could not be checked.

**`classify()`** tries scoped exact names, `KNOWN` (exact name), protected rules, vendor rules, loose name rules, then `DOMAINS`, else unknown. Every result carries `source` (`exact`, `vendor`, `pattern`, `domain` or `unknown`) and `inferred` (true only for `pattern` and `domain`).

**Banners:** `src/content.ts` looks for one clear reject button inside a cookie banner: a button from `VENDOR_RULES` in that vendor's own banner, or an ordinary control whose whole label is in `STRICT_REJECT_LABELS` or `COOKIE_REJECT_LABEL`. It counts 8 visible seconds. After that it hides known banners, using `globalThis.__CG_EASYLIST_HIDE` from `src/banner-db.js`. Hiding a banner does not reject anything. The rules name what a banner looks like; anything else is left alone. Extend these lists with care, and do not add exceptions for single cases.

**Reading:** after a click, the popup uses one `askPage()` call to ask for `read-page` or `find-privacy-pages`. The top-frame reader answers only our popup for the same normal HTTP(S) page. `read-page` reads the whole body, not only `main`, and returns visible headings, paragraphs, list items and cells. Menus, dialogs, fixed layers, frames and pictures are left out. Inside a sentence they leave `[…]` and set `gaps`, and so do a visible form field and words from the style sheet. It refuses empty or over-limit pages without cutting them. Then `policy-rules.ts` sorts the sentences by topic and says how they sound, and the popup shows them. For an accepted English policy, `policy-cookies.ts` also shows what the page says about the cookie names still listed in the popup. The popup takes the result away when the tab reloads or gets a new address. `find-privacy-pages` checks visible link names for English privacy or cookie pages and returns safe addresses; `openLink()` opens one only after another **Open** click and a page check. Page text and links stay in the popup and are never logged or sent to a server, a page or the worker by us. Page text is saved only after **Follow**, by `src/follow.ts`. Links are never saved.

**Unblocking:** after a click, the popup sends `unblock` with the same `askPage()`. `src/unblock.ts` hides the layers in the middle of the window and lets the page scroll again. It never clicks.

**Storage** (`storage.local`): `policy` (per category), `siteChoices[storeId][key][category]` (per site key, wins over `policy`), `policyAcks` (global warning acknowledgements per category), `siteChoiceAcks[storeId][key][category]` (site warning acknowledgements), `autoReject`, and `followed:<address>` (the title and at most two versions of a followed policy, written only by `src/follow.ts`, in the popup, under `withChoiceLock`). Keys come from `siteKeys(host)`; `covers(host, cookie)` decides whether a cookie belongs to a host. Old `sites` and `siteAcks` are never read.

`ARCHITECTURE.md` has the long explanation of each file.

## Traps

- `onChanged` gives the domain that set the cookie, not the page the user is on. Each cookie is decided with its own key, so a per-site choice applies to that cookie's host, never to the open page's host.
- A separate cookie inside another site follows only global and default choices when it is set. A sweep skips it.
- `cookies.remove` deletes every cookie with that name that the address can see, and with a key also the ordinary ones. Always check the whole reach first.
- The cookies API ignores partitioned cookies unless you pass `partitionKey`.
- Overwriting a cookie fires two events: a removal with cause `overwrite`, then a write with cause `explicit`. Act on the second one only.
- Reject labels have two lists. A paired vendor button may use `VENDOR_REJECT_LABELS`, which includes "Continue without accepting" and "Disagree". For an ordinary control `ACCEPT_VETO` runs first and blocks both.
- `COOKIE_REJECT_LABEL` must match the whole label and name cookies. Never add a label with "accept" in it. `PAID` (words for a price or a subscription) runs before every click, on the banner and on every dialog or fixed layer around it.
- `PROTECTED_RULES`, `VENDOR_RULES` and `LOOSE_RULES` in `src/cookie-db.ts` are ordered. A broad regex placed early takes over names that belong to later ones.
- Cookie texts in `src/cookie-db.ts` are for people who know nothing about cookies. Say "recognises your browser", not "session identifier". Never say who receives data or that a site will work.
- Use `document.URL` for the reader's address, not the `location` object: the scanner forbids location access.
- Page scripts may not use `new URL(...)` or assign `href`, because the scanner forbids it. Use a link's own `href`.
- Never let `src/policy-rules.ts` say what a company does, only how a sentence sounds. In doubt the sound is `unclear`. Do not use `.replace` or `.search` in `src/policy-rules.ts`.
- `src/policy-cookies.ts` says where a name is, never what the cookie does or that a site hides something.
- Only `src/follow.ts` may save page text, and only after a click on Follow or "Save this version". Never send it to the worker. `storage.onChanged` also brings a saved record to `src/content.ts` in other tabs: never read it there.
- `src/policy-changes.ts` says only what differs in the text. Never let the popup say "no change" when something was ignored.
- A later sentence of a banner may only have words from `BANNER_TEXT` in `src/content.ts`. Add a word only when it cannot change what the dialog asks.
- Only `src/unblock.ts` may change `overflow`, and only after a click on "Unblock this page". It keeps a layer that could be the page itself: `main` or `article` inside, or too little text outside. In doubt it hides nothing.
- Cookie names come from websites. Put them in the page with `textContent`, never `innerHTML`.
- `test/helpers.mjs` must load before any `src` module. It installs the fake `chrome` object.
- The tests use a fake DOM and a fake cookie jar. They passed while the real extension clicked wrong buttons, so also run `npm run test:browser` after a banner or cookie change. It uses a new profile and local pages, and cannot reach another site.
- The value check in `test/privacy.test.mjs` cannot see computed keys, `Object.entries` or a spread. The fake cookies throw when a value is read, so a test must run the code too.

## Conventions

- TypeScript source with no runtime dependencies. The local compiler writes JavaScript to `dist/`.
- Import `browser` from `src/browser.ts` in modules. Do not use `chrome.*` directly.
- Keep the version the same in `manifest.json`, `package.json`, `package-lock.json` and `README.md`.
- Each new selector or cookie rule needs one test that it matches and one that it leaves a similar, harmless case alone.
- Update `README.md` and `ARCHITECTURE.md` when behaviour changes.
