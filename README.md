# <img src="src/icons/icon128.png" alt="" width="32" height="32" /> The Platter

The Platter is a browser extension for cookies, cookie banners and popups.
It gives you simple privacy choices. The extension does not make network
calls.

## What it does

- Explains cookies in plain words: their purpose, source and lifetime. It also
  says when it is guessing or does not know.
- Lets you allow or refuse cookies by category.
- Refuses analytics, advertising and social cookies by default. You can change
  the choice for each site, and The Platter deletes recognised tracking
  cookies that you refused.
- Rejects cookie banners when it finds a clear reject button. Otherwise, it may
  hide a known banner after 8 visible seconds. Hiding does not answer it. You
  can turn this off. The popup can tell you that it pressed a reject button or
  hid something that looked like a cookie banner. If it says nothing, there may
  still be a banner.
- Warns before you refuse a category. Confirming it allows deletion of current
  and future name guesses or unknown cookies in that category. Domain guesses
  stay.
- "Explain this page" groups an English privacy or cookie policy by topic. It
  shows the original sentences, how they sound and a plain-word explanation.
  It leaves out menus, popups, pictures and form fields. It looks for listed
  cookie names in the policy and marks possible matches without saving page
  text. A match does not prove which cookies are related.
- "Find privacy pages" lists links that look like privacy or cookie pages. It
  knows only English link names and does not check what is behind a link. A page
  opens only when you press "Open".
- "Unblock this page" tries to hide a popup and restore scrolling when you
  press it. It can fail, never clicks and does not reject cookies. Reload to
  restore the popup.
- "Follow" saves an explained policy on your device. Open it later and explain
  it again to see changed, new and missing sentences. "Save this version" keeps
  only the current and previous versions.
- You cannot follow a page when its address has a part after "?", or seems to
  contain sign-in details, an email address or a personal code. The address is
  saved on your device, so check that it does not show your name before you
  press "Follow".
- "What is saved here" lets you open or unfollow a policy. "Delete everything"
  also clears your choices and settings. It deletes no cookies right away, but
  the default choices apply again, so tracking cookies may be deleted later.

## What it does not do

- The extension makes no network calls of its own. "Open" visits a site like a
  normal link click, and that site may send data.
- When The Platter rejects a banner, the website may save or send that answer
  itself.
- It never clicks a button it can read as "Accept". An unclear banner or button gets no click, though
  a known banner may still be hidden after 8 visible seconds.
- It does not reject a banner with words about a subscription or price. It
  checks common words in English, Portuguese, Spanish, French, German and
  Italian, but it can miss uncommon ones.
- It never reads or sends cookie values.
- It does not block network requests.
- Necessary cookies always stay.
- "Sounds like" describes a sentence, not what a company does. It may be wrong
  and is not legal advice.

## Try it

You need Node.js 22 or newer. Use Chrome, Edge or Brave 130 or newer, or Firefox
162 or newer.

Run:

```bash
npm ci --ignore-scripts
npm run build
```

**Chrome, Edge or Brave:** open the browser's extensions page, turn on Developer
mode, choose "Load unpacked" and select `dist/`.

**Firefox:** open `about:debugging#/runtime/this-firefox`, choose "Load Temporary
Add-on" and select `dist/manifest.json`. Firefox removes it when you close
Firefox, so you have to load it again. Your saved choices can be lost then.

The Platter is an early 0.4.0 release. We tried 13 real sites with cookie banners
in Chrome, and later tried two of them, DW and Ryanair, again with new rules.
Together, it rejected 8, hid 3 after about 8 seconds and left 2 open. In the first
test, "Unblock this page" hid those 2 too. Firefox support is new. Use a separate
browser profile first.

## Known limits

- A refused cookie stays if deleting it would also remove a kept cookie with
  the same name.
- Some banners stay open because The Platter does not click when unsure.
- Hiding a banner may leave the page locked. Try "Unblock this page".
- "Unblock this page" leaves a popup alone if it could be part of the page. It
  cannot show text that the site did not load.
- Private windows are not supported yet.

## For developers

Run `npm run typecheck`, `npm test` and `npm run test:browser`. GitHub runs
these checks on pushes and pull requests. `npm run test:firefox` uses the Firefox
on your computer and does not run on GitHub.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the code and safety rules. The
script that generated `src/banner-db.js` is missing.

The icon is our own pixel drawing. Edit `scripts/icons.mjs` and run
`node scripts/icons.mjs` to change it.

## Licence

The code uses the [MIT licence](LICENSE). The EasyList Cookie List selectors
use [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and details.
