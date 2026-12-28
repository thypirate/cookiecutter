# Third-party notices

## EasyList Cookie List

`src/banner-db.js` contains cookie-banner hide selectors derived from the EasyList Cookie List.

- Title: EasyList Cookie List
- Author: The EasyList authors
- Source: https://github.com/easylist/easylist
- Site: https://easylist.to/
- Licence: [Creative Commons Attribution-ShareAlike 3.0 Unported (CC BY-SA 3.0)](https://creativecommons.org/licenses/by-sa/3.0/)

Changes: selectors from `easylist_cookie_general_hide.txt` were filtered to simple cookie-banner container id and class selectors and wrapped as a JavaScript file that assigns the list to `globalThis.__CG_EASYLIST_HIDE`.

The generator script is missing from this repository. Do not edit `src/banner-db.js` by hand.
