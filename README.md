# 🛡️ Cookie Guardian

A cross-browser (Chrome / Edge / Brave / Firefox) extension focused on
**cookies, cookie banners, and privacy notices** — it reads the cookies a site
sets, explains each one in plain language, lets you approve or refuse them by
category (deleting refused cookies automatically), and **auto-rejects the
site's own cookie-consent banner**.

> Network-level tracker blocking was removed in 0.2.0 to keep the extension
> strictly about cookies and consent UI. If you also want request blocking,
> pair it with a content blocker (uBlock Origin, AdGuard…).

## How it works

| Piece | Role |
|-------|------|
| [`src/cookie-db.js`](src/cookie-db.js) | Knowledge base + heuristics that map cookie names to a category and a plain-language description. |
| [`src/storage.js`](src/storage.js) | Persists your global policy, per-site overrides and the auto-reject switch; resolves the effective decision for a cookie. |
| [`src/background.js`](src/background.js) | Service worker. Watches `cookies.onChanged` and removes refused cookies; sweeps existing ones when you change a setting. |
| [`src/banner-db.js`](src/banner-db.js) | ~7,700 cookie-banner / privacy-notice hide selectors derived from the **EasyList Cookie List**. |
| [`src/content.js`](src/content.js) | Content script that auto-clicks **"Reject all"** on cookie-consent banners (OneTrust, Cookiebot, Usercentrics, Didomi, Quantcast, CookieYes, Osano, Sourcepoint, TrustArc, iubenda…), falling back to hiding the banner using `banner-db.js`. Toggle in the popup. |
| [`src/popup.js`](src/popup.js) | The popup: lists the current site's cookies grouped by category with Allow / Refuse toggles. |
| [`src/ai.js`](src/ai.js) | **Placeholder** AI assist for naming *unidentified* cookies. Disabled (returns `null`) until you wire in a model. |

## Categories

`necessary` and `functional` are allowed by default. `analytics`,
`advertising`, `social`, and `unknown` are **refused by default** — change any
of them per-site from the popup.

## What it does on a page

1. **Auto-reject the banner** — the content script clicks the CMP's "Reject
   all" button (or any visible button whose text means reject), and after ~8s
   hides known banners/notices via the EasyList Cookie List selectors if
   nothing was clickable.
2. **Clean up cookies** — any cookie set in a refused category is deleted by
   the `cookies.onChanged` watcher; changing a setting sweeps existing cookies.

## Updating the banner list

`src/banner-db.js` is generated from
`easylist_cookie_general_hide.txt` in the
[EasyList repository](https://github.com/easylist/easylist), filtered to
simple banner-container id/class selectors. The generator script is missing
from this repository. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
for attribution and the CC BY-SA 3.0 licence.

## AI (placeholder)

Cookies the static database can't recognize land in **Unidentified**.
[`src/ai.js`](src/ai.js) is stubbed to optionally hand those to a model that
returns a category + description (shown with an `AI` badge). It does nothing
today; `buildPrompt()` and `callModel()` are the two functions to implement.

## Load it locally

**Chrome / Edge / Brave** — `chrome://extensions` → enable *Developer mode* →
*Load unpacked* → select this folder.

**Firefox** — `about:debugging#/runtime/this-firefox` → *Load Temporary
Add-on* → pick `manifest.json`.

> Icons in `src/icons/` are solid-color placeholders — swap them for real art.
