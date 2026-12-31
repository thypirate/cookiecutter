# <img src="src/icons/icon128.png" alt="" width="32" height="32" /> Cookie Cutter

A Chrome, Edge and Brave extension focused on
**cookies, cookie banners, and privacy notices** — it reads the cookies a site
sets, explains each one in plain language, lets you approve or refuse them by
category (Necessary cookies always stay; refused cookies are deleted only when
we recognise them or after you confirm the warning), and **auto-rejects the
site's own cookie-consent banner**.

> Network-level tracker blocking was removed in 0.2.0 to keep the extension
> strictly about cookies and consent UI. If you also want request blocking,
> pair it with a content blocker (uBlock Origin, AdGuard…).

## How it works

| Piece | Role |
|-------|------|
| [`src/cookie-db.ts`](src/cookie-db.ts) | Knowledge base + heuristics that map cookie names to a category and a plain-language description. |
| [`src/storage.ts`](src/storage.ts) | Persists your global policy, per-site overrides and the auto-reject switch; resolves the effective decision for a cookie. |
| [`src/background.ts`](src/background.ts) | Service worker. Watches `cookies.onChanged` and removes only refused cookies that are recognised or whose warning you confirmed (Necessary cookies, and cookies that the browser keeps separately, always stay). When you confirm Refuse it cleans up that site’s existing cookies in that category. Allow and the auto-reject switch delete nothing. Before every removal it rereads the saved choices. It stops if this site is no longer refused, and skips any cookie it may no longer delete. If it cannot read the state or cookies, its answer carries `error: true`. |
| [`src/banner-db.js`](src/banner-db.js) | ~7,700 cookie-banner / privacy-notice hide selectors derived from the **EasyList Cookie List**. |
| [`src/content.ts`](src/content.ts) | Content script that rejects cookie banners. It clicks a paired vendor reject button inside its own container, or an ordinary button only when its whole label is an allowed reject label and the surrounding panel clearly is a cookie-banner panel. When unsure it does not click. It runs only while the tab is visible; after 8 visible seconds with nothing clickable it hides known banners using `banner-db.js`. Toggle in the popup. |
| [`src/popup.ts`](src/popup.ts) | The popup: lists the current site's cookies grouped by category with Allow / Refuse toggles. |
| [`src/ai.ts`](src/ai.ts) | **Placeholder** AI assist for naming *unidentified* cookies. Always returns `null` and makes no network call. |

## Categories

`necessary`, `functional`, and `unknown` are **kept by default**. `analytics`,
`advertising`, and `social` are **refused by default** — change any of them
per-site from the popup. Necessary cookies always stay. Unknown cookies stay
unless you explicitly refuse them and confirm the warning; name guesses follow
the same rule, and company-domain guesses always stay.

## What it does on a page

1. **Auto-reject the banner** — the content script clicks a vendor's own
   reject button inside its own banner container when its full label is a
   known reject label (any supported language), or an ordinary button whose
   full label is an allowed English reject label inside a panel with clear
   cookie-banner wording and, for a generic dialog or fixed panel, a visible
   Accept all / Accept all cookies choice. It never clicks accept and skips
   uncertain cases. It only works while the tab is visible, and the 8 seconds
   count visible time only. If nothing was clickable, it hides known
   banners/notices via the EasyList Cookie List selectors, skipping protected
   privacy notices and main content. Turning the switch off stops it at once.
   It never changes page scroll: a site that locked scrolling for its banner
   may stay locked after the banner is hidden.
2. **Clean up cookies** — when a category is refused, recognised cookies
   (exact names and confirmed vendor names) are deleted by the
   `cookies.onChanged` watcher. Confirming Refuse also cleans up that site’s
   existing cookies in that category. Cookies that the browser keeps separately
   for one site are only listed. They stay for now. Allow and the auto-reject
   switch delete nothing. The sweep rereads the saved choices before every removal. It stops if this
   site is no longer refused, and skips any cookie it may no longer delete.
   The warning is skipped only when every address the choice covers already
   has a saved Refuse for that category and its own confirmation. Before it
   saves or cleans up, the extension checks that you are still on the same
   site. If not, it stops and asks you to open it again. A name guess or
   unknown cookie is deleted only after you explicitly refuse its category
   and confirm the warning. Guesses from the company domain and necessary
   cookies are always kept. The popup says how many cookies stay and why. If a
   sweep cannot read the state or cookies, the popup says “Could not check the
   cookies. Try again.” when nothing was removed or “Removed N cookie(s). Could
   not check the rest.” when some were; it never shows “Nothing to remove now.”
   for an error.

## Updating the banner list

`src/banner-db.js` is generated from
`easylist_cookie_general_hide.txt` in the
[EasyList repository](https://github.com/easylist/easylist), filtered to
simple banner-container id/class selectors. The generator script is missing
from this repository. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
for attribution and the CC BY-SA 3.0 licence.

## Licence

The code is licensed under the [MIT licence](LICENSE). The EasyList Cookie List
selectors in `src/banner-db.js` are licensed under
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and details.

## Load it locally

Run `npm ci --ignore-scripts` once, then `npm run build`. The compiler writes
the loadable extension to `dist/`.

**Chrome / Edge / Brave** — needs version 130 or newer. `chrome://extensions` →
enable *Developer mode* → *Load unpacked* → select `dist/`.

**Firefox** is not supported yet.

The icon is our own pixel drawing. To change it, edit the drawing in
`scripts/icons.mjs` and run `node scripts/icons.mjs`.
