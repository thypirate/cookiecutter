import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CATEGORIES, classify } from "../dist/src/cookie-db.js";
import { explainCookie } from "../dist/src/explain-cookie.js";

const NOW = Date.UTC(2027, 0, 1, 12);
const DAY = 24 * 60 * 60;

function cookie(name, domain, extra = {}) {
  const made = { name, domain, path: "/", storeId: "0", ...extra };
  Object.defineProperty(made, "value", {
    enumerable: true,
    get() {
      throw new Error("cookie value must not be read");
    },
  });
  return made;
}

function explain(name, domain, extra) {
  const made = cookie(name, domain, extra);
  return explainCookie(made, classify(made), NOW);
}

test("step 6a a known cookie is explained without the word guess", () => {
  for (const name of ["_ga", "_ga_AB12CD34EF"]) {
    const { does, from } = explain(name, ".example.com");
    assert.match(does, /^Google Analytics — recognises/, name);
    assert.equal(from, "Google LLC", name);
  }
});

test("step 6a a guess from the name says so, also for the company", () => {
  const { does, from } = explain("twitter_theme", ".example.com");
  assert.equal(does, "Our guess from the name: X/Twitter — part of posts or buttons from X on other sites.");
  assert.equal(from, "Maybe X Corp.");
  assert.equal(explain("my-session", ".example.com").from, null);
});

test("step 6a a cookie known only by its address says that we do not know it", () => {
  const { does, from } = explain("mystery123", ".doubleclick.net");
  assert.equal(does, "It comes from an address of Google LLC. We don’t know what it does.");
  assert.equal(from, "Google LLC");
  assert.equal(explain("mystery123", "login.okta.com").from, "Okta, Auth0 or OneLogin");
});

test("step 6a an unknown cookie says that we do not know it", () => {
  const { does, from } = explain("madeUpName", ".example.com");
  assert.equal(does, "We don’t know what this does. It stays unless you refuse it.");
  assert.equal(from, null);
});

test("step 6a how long a cookie stays", () => {
  const at = (seconds) => explain("_ga", ".example.com", { session: false, expirationDate: NOW / 1000 + seconds }).stays;
  assert.equal(at(61 * DAY), "Stays until 3 March 2027 (about 2 months), unless the site renews it.");
  assert.equal(at(400 * DAY), "Stays until 5 February 2028 (about 13 months), unless the site renews it.");
  assert.match(at(59 * DAY), /\(about 59 days\)/);
  assert.match(at(DAY), /\(about a day\)/);
  assert.match(at(600), /^Stays until 1 January 2027 \(less than a day\)/);
  for (const over of [0, -1, -400 * DAY]) {
    assert.equal(at(over), "Its time is over, so the browser will remove it.");
  }
});

test("step 6a a cookie without an end date", () => {
  const stays = (extra) => explain("_ga", ".example.com", extra).stays;
  assert.match(stays({ session: true }), /^Stays until you close the browser, or longer/);
  for (const extra of [{}, { session: false }, { expirationDate: NaN }, { expirationDate: Infinity }, { expirationDate: 1e300 }, { expirationDate: null }]) {
    assert.equal(stays(extra), "We don’t know how long it stays.");
  }
});

test("step 6a Cloudflare names are not called part of a cookie banner", () => {
  const made = cookie("__cfruid", ".example.com");
  const info = classify(made);
  assert.equal(info.category, "necessary");
  assert.equal(info.inferred, true);
  assert.match(info.desc, /^Cloudflare/);
  assert.match(classify(cookie("__cmpxyz", ".example.com")).desc, /^Part of a cookie banner/);
});

test("step 6a the Google cookies for other sites do not hide their possible use for ads", () => {
  for (const name of ["__Secure-3PSID", "__Secure-3PAPISID"]) {
    const info = classify(cookie(name, ".google.com"));
    assert.equal(info.category, "necessary", name);
    assert.match(info.desc, /inside other sites\. Google may use it there for ads\.$/, name);
    assert.doesNotMatch(classify(cookie(name, ".example.com")).desc, /\bads\b/, name);
  }
});

test("step 6a every category says what refusing does", () => {
  for (const [name, { ifRefused }] of Object.entries(CATEGORIES)) {
    assert.match(ifRefused, name === "necessary" ? /^We never delete these/ : /^If you refuse: /, name);
  }
});

test("step 6a the texts use plain words", () => {
  const source = readFileSync(new URL("../dist/src/cookie-db.js", import.meta.url), "utf8");
  const texts = [
    ...source.matchAll(/(?:desc|blurb|ifRefused): ["`]([^"`]+)["`]/g),
    ...source.matchAll(/^\s*\[\/.*, "([^"]+)"\],$/gm),
  ].map((match) => match[1]);
  assert.ok(texts.length > 150, `${texts.length} texts found`);
  for (const text of texts) {
    assert.doesNotMatch(
      text,
      /\b(?:session|token|authenticat\w*|identifier|CSRF|XSRF|IAB|TCF|throttl\w*|conversion|retarget\w*|attribution|pseudonymous|heatmaps?|affinity|legacy|sync|widgets?|platform|persist\w*|24h)\b/i,
      text
    );
    assert.ok(text.length <= 120, text);
  }
});
