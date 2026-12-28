# 🛡️ Cookie Guardian

A cross-browser (Chrome / Edge / Brave / Firefox) extension that **reads the
cookies a site sets, explains each one in plain language, and lets you approve
or refuse them by category** — then enforces your choice by deleting refused
cookies automatically.

## How it works

| Piece | Role |
|-------|------|
| [`src/cookie-db.js`](src/cookie-db.js) | Knowledge base + heuristics that map cookie names to a category and a plain-language description. |
| [`src/trackers.js`](src/trackers.js) | List of tracker request endpoints (Google, Meta, Microsoft, LinkedIn, TikTok, ad networks…) used for network-level blocking. |
| [`src/storage.js`](src/storage.js) | Persists your global policy, per-site overrides and the tracker-blocking switch; resolves the effective decision for a cookie. |
| [`src/background.js`](src/background.js) | Service worker. **(1)** Watches `cookies.onChanged` and removes refused cookies. **(2)** Translates your decisions into `declarativeNetRequest` rules that **block tracker requests before they load**. |
| [`src/content.js`](src/content.js) | Content script that auto-clicks **"Reject all"** on website cookie-consent banners (OneTrust, Cookiebot, Usercentrics, Didomi, Quantcast, CookieYes, Osano, Sourcepoint…), falling back to hiding the banner. Toggle in the popup. |
| [`src/popup.js`](src/popup.js) | The popup: lists the current site's cookies grouped by category with Allow / Refuse toggles. |
| [`src/ai.js`](src/ai.js) | **Placeholder** AI assist for naming *unidentified* cookies. Disabled (returns `null`) until you wire in a model. |

## Categories

`necessary` and `functional` are allowed by default. `analytics`,
`advertising`, `social`, and `unknown` are **refused by default** — change any
of them per-site from the popup.

## Two layers of protection

1. **Block** — tracker network requests (e.g. `doubleclick.net`, `connect.facebook.net`, `clarity.ms`) are blocked via `declarativeNetRequest` so the tracker never loads. Toggle with **“Block tracker requests on the network”** in the popup; honors per-site Allow/Refuse overrides.
2. **Clean up** — any cookie that still gets set in a refused category is deleted by the `cookies.onChanged` watcher.

Dedicated tracking hosts are scoped carefully so logins and embeds keep working (we block `facebook.net`, not `facebook.com`; we leave YouTube/Vimeo embeds alone and handle their cookies at the cookie layer).

**Blocked count (badge).** Like Privacy Badger, the toolbar icon shows a red badge with how many tracker requests were blocked on the current page, and the popup shows the same count. It's measured by observing requests with a non-blocking `webRequest` listener and tallying the ones your policy blocks, per tab (reset on navigation).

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
