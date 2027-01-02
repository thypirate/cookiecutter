# <img src="src/icons/icon128.png" alt="" width="32" height="32" /> The Platter

The Platter is a browser extension for cookies and cookie banners.
It is for people who care about privacy and are tired of cookie banners and popups.

## What it does

- Explains each cookie in plain words: what it does, who it is from and how long
  it stays. It says when it only guesses or does not know.
- Lets you allow or refuse cookies by category.
- Deletes tracking cookies it recognises. Analytics, advertising and social
  cookies are refused from the start, and you can change that for each site.
- Rejects cookie banners when it finds a clear reject choice, for example a
  button that says "Reject optional cookies". Otherwise it hides banners it
  knows after 8 seconds, if they float over the page, or if they are about
  cookies and have an answer button. You can switch this off.
- Warns you before deleting a cookie it only guesses about or does not know.
- Sorts an English privacy or cookie policy by topic when you press "Explain
  this page". It shows the sentences, says how they sound ("sounds like yes",
  "look closer") and explains each topic in plain words. Menus, pop-ups,
  pictures and form fields are left out. It also shows what the page says about
  the cookies in the list, by name only. Nothing from the page is saved unless
  you press "Follow".
- "Find privacy pages" lists the privacy and cookie pages linked on the open
  page. It knows English link names only. A page opens only when you press
  "Open".
- "Unblock this page" hides a popup that covers the page and lets you scroll
  again. It works only when you press it. It never clicks and does not refuse
  cookies. Reload the page to bring the popup back.
- "Follow" keeps a copy of an explained policy on your device, so that it can
  show what changed. Open the policy later and press "Explain this page": you
  see the changed, new and missing sentences. "Save this version" keeps the new
  text and the one before it, never more than two.
- A page cannot be followed when its address has a query (a part after "?"),
  or looks like it has a session, a mail address or a code. Check the address
  before you press "Follow": a name in it is saved too. "What is saved here"
  lists the policies you follow; each one has an "Open" button. There you can
  unfollow one or delete everything The Platter has saved. That deletes no
  cookies now. After it the standard answers count again, so tracking cookies
  can be deleted later.

## What it does not do

- Nothing leaves your device. The extension does not make network calls.
  Pressing "Open" visits that page like a normal click.
- When it rejects a banner, the website may save or send that answer itself.
- It never clicks a button it can read as "Accept". When a button or banner is
  unclear, for example with a picture inside the button, it leaves it alone. So
  some banners stay open.
- It does not reject a banner when it sees words for a subscription or a price,
  because refusing could cost money there. It knows common words in English,
  Portuguese, Spanish, French, German and Italian, and can miss a rare one.
- It does not read or send cookie values.
- It does not block network requests.
- Necessary cookies always stay.
- It does not know what a company really does. "Sounds like" is a guess about a
  sentence and can be wrong. It is not legal advice.

## Try it

You need Node.js 22 or newer and Chrome, Edge or Brave version 130 or newer.

Run:

```bash
npm ci --ignore-scripts
npm run build
```

Open your browser's extensions page, turn on Developer mode, choose "Load
unpacked" and select `dist/`.

The Platter is an early 0.3.0 release. In a test on twelve real sites with a
cookie banner it rejected six and hid one. The others stayed open, so use it
first in a separate browser profile. Firefox is not supported yet.

## Known limits

- A refused cookie stays when deleting it would also delete another cookie
  with the same name that you keep.
- Some banners stay open because The Platter does not click when it is
  unsure.
- A page may stay locked after The Platter hides its banner. Press "Unblock this
  page" then.
- "Unblock this page" leaves a popup alone when it could be the page itself. It
  cannot show text that the site did not load.
- The Platter does not work in private windows yet.

## For developers

Run `npm run typecheck`, `npm test` and `npm run test:browser`. GitHub runs them
after every push.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the code and its safety rules.
The script that generated `src/banner-db.js` is missing.

The icon is our own pixel drawing. To change it, edit
`scripts/icons.mjs` and run `node scripts/icons.mjs`.

## Licence

The code uses the [MIT licence](LICENSE).
The EasyList Cookie List selectors use
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and
details.
