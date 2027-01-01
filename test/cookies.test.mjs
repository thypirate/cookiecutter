// Behavioural tests for the cookie layer, driving the REAL src modules against
// a mock browser API. Covers the four requirements:
//   1. The user is told, in clear terms, what each cookie / CMP does.
//   2. Intrusive cookies (and the intrusive categories) are refused by default.
//   3. When the user accepts (allow), the cookie is kept.
//   4. When the user rejects, the cookie is deleted.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  mock,
  reset,
  fireChanged,
  sendMessage,
  setLocksAvailable,
  cookie as baseCookie,
} from "./helpers.mjs";

function cookie(name, domain, extra = {}) {
  const value = baseCookie(name, domain, extra);
  Object.defineProperty(value, "value", {
    get() {
      throw new Error("cookie value must not be read");
    },
  });
  return value;
}

// Import after helpers.mjs has installed globalThis.chrome. Importing
// background.js also registers its cookies.onChanged + runtime.onMessage
// listeners against the mock (a one-time side effect).
const { classify, CATEGORIES } = await import("../dist/src/cookie-db.js");
const storage = await import("../dist/src/storage.js");
const {
  decisionFor,
  getState,
  setSitePolicy,
  setGlobalPolicy,
  clearSitePolicy,
  DEFAULT_POLICY,
} = storage;
const STORE = "0";
const place = (host, storeId = STORE) => ({ storeId, host });
const keyPlace = (key, storeId = STORE) => ({ storeId, key });
const keyFor = (host) => (host.includes(".") ? "." + host.replace(/^\./, "") : host);
const setOwn = (obj, key, value) =>
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
const siteChoiceStore = (host, value, storeId = STORE) => {
  const perKey = {};
  for (const key of storage.siteKeys(host)) setOwn(perKey, key, value);
  const outer = {};
  setOwn(outer, storeId, perKey);
  return outer;
};
const deepCopy = (value) => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const within = async (promise, label, milliseconds = 1000) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label}: timed out`)),
          milliseconds
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

function mockPage({
  tabId = 1,
  storeId = STORE,
  scheme = "https",
  host = "example.com",
  url,
  active = true,
  incognito = false,
  omittedIncognito = false,
  noTab = false,
  stores,
  storesThrow = false,
} = {}) {
  mock.tabsGet = (id) => {
    if (noTab || id !== tabId) return undefined;
    const tab = {
      id: tabId,
      url: url ?? `${scheme}://${host}/page`,
      active,
    };
    if (!omittedIncognito) tab.incognito = incognito;
    return tab;
  };
  if (storesThrow) {
    mock.getAllCookieStoresImpl = async () => {
      throw new Error("store lookup failed");
    };
  } else {
    mock.getAllCookieStoresImpl = () =>
      stores ?? [{ id: storeId, tabIds: [tabId] }];
  }
  return { tabId, storeId, scheme, host };
}

const chooseMsg = (page, extra = {}) => ({
  type: "choose",
  tabId: page.tabId,
  storeId: page.storeId,
  scheme: page.scheme,
  host: page.host,
  category: "analytics",
  decision: "allow",
  acknowledge: false,
  ...extra,
});

const sweepMsg = (host, category = "analytics", extra = {}) => ({
  type: "sweep",
  tabId: 1,
  storeId: STORE,
  scheme: "https",
  host,
  category,
  ...extra,
});

async function sendSweep(message, { tab = {}, stores, sender } = {}) {
  const tabId = Number.isInteger(message.tabId) ? message.tabId : 1;
  const scheme = typeof message.scheme === "string" ? message.scheme : "https";
  const host =
    typeof message.host === "string" && message.host
      ? message.host.toLowerCase()
      : "example.com";
  const storeId =
    typeof message.storeId === "string" && message.storeId
      ? message.storeId
      : STORE;
  mock.tabsGet = (id) =>
    id === tabId
      ? {
          id: tabId,
          url: `${scheme}://${host}/page`,
          incognito: false,
          active: true,
          ...tab,
        }
      : undefined;
  mock.getAllCookieStoresImpl =
    typeof stores === "function"
      ? stores
      : () => stores ?? [{ id: storeId, tabIds: [tabId] }];
  return sender === undefined
    ? sendMessage(message)
    : sendMessage(message, sender);
}
await import("../dist/src/background.js");

test.beforeEach(() => reset());

test("step 5b five faults sign-in names stay necessary without foreign ownership", () => {
  const cases = [
    ["SID", "google.com", "Google LLC", "Google sign-in — keeps you signed in."],
    ["ESTSAUTH", "login.microsoftonline.com", "Microsoft Corporation", "Microsoft sign-in — keeps you signed in."],
    ["logged_in", "github.com", "GitHub, Inc.", "GitHub — remembers whether you are signed in."],
  ];
  const foreign = [
    ["SID", "www.example.com", "Google"],
    ["ESTSAUTH", "www.example.com", "Microsoft"],
    ["logged_in", "www.example.com", "GitHub"],
    ["SID", "google.com.example.com", "Google"],
    ["SID", "notgoogle.com", "Google"],
    ["SID", "google.pt", "Google"],
    ["SID", "google.co.zz", "Google"],
    ["ESTSAUTH", "login.microsoftonline.com.example.com", "Microsoft"],
    ["ESTSAUTH", "tenant.blob.core.windows.net", "Microsoft"],
  ];
  for (const [name, host, owner, description] of cases) {
    const info = classify(cookie(name, host));
    assert.equal(info.category, "necessary", `${name}/${host}`);
    assert.equal(info.source, "exact", `${name}/${host}`);
    assert.equal(info.inferred, false, `${name}/${host}`);
    assert.equal(info.owner, owner, `${name}/${host}`);
    assert.equal(info.desc, description, `${name}/${host}`);
  }
  for (const [name, host, company] of foreign) {
    const info = classify(cookie(name, host));
    assert.equal(info.category, "necessary", `${name}/${host}`);
    assert.equal(info.source, "exact", `${name}/${host}`);
    assert.equal(info.inferred, false, `${name}/${host}`);
    assert.equal(info.owner, null, `${name}/${host}`);
    assert.equal(
      info.desc,
      `${company} uses this name for a sign-in cookie. Here it may keep you signed in to this site.`,
      `${name}/${host}`
    );
    const decision = storage.decide(
      {
        policy: {},
        siteChoices: {},
        siteChoiceAcks: {},
        policyAcks: {},
        autoReject: true,
      },
      keyPlace(keyFor(host)),
      info
    );
    assert.equal(decision.action, "keep", `${name}/${host}: decision`);
  }
});

// ── Requirement 1: clear, plain-language explanation ────────────────────────
test("every category carries a plain-language blurb and an intrusive flag", () => {
  for (const [name, meta] of Object.entries(CATEGORIES)) {
    assert.ok(meta.label, `${name} has a label`);
    assert.ok(meta.blurb && meta.blurb.length > 20, `${name} has a real blurb`);
    assert.equal(typeof meta.intrusive, "boolean", `${name} has intrusive flag`);
  }
});

test("a tracking cookie is explained in clear terms with its owner", () => {
  const info = classify(cookie("_ga", ".example.com"));
  assert.equal(info.category, "analytics");
  assert.match(info.desc, /Google Analytics/);
  assert.equal(info.owner, "Google LLC");
  assert.equal(info.intrusive, true);
});

test("a consent (CMP) cookie is explained as storing YOUR choice", () => {
  const info = classify(cookie("OptanonConsent", ".example.com"));
  assert.equal(info.category, "necessary");
  assert.equal(info.intrusive, false);
  assert.match(info.desc, /consent/i);
  assert.match(info.owner, /OneTrust/);
});

// ── Requirement 2: intrusive categories refused by default ──────────────────
test("default policy refuses exactly the intrusive categories", () => {
  for (const [name, meta] of Object.entries(CATEGORIES)) {
    const expected = meta.intrusive ? "refuse" : "allow";
    assert.equal(DEFAULT_POLICY[name], expected, `${name} default`);
  }
  // Spelled out: the three intrusive buckets are refused.
  assert.equal(DEFAULT_POLICY.analytics, "refuse");
  assert.equal(DEFAULT_POLICY.advertising, "refuse");
  assert.equal(DEFAULT_POLICY.social, "refuse");
  // Non-intrusive categories, including unknown, are kept by default.
  assert.equal(DEFAULT_POLICY.necessary, "allow");
  assert.equal(DEFAULT_POLICY.functional, "allow");
  assert.equal(DEFAULT_POLICY.unknown, "allow");
  assert.equal(CATEGORIES.unknown.intrusive, false);
});

test("unknown cookies stay unless explicitly refused", () => {
  const info = classify(cookie("madeUpName", ".example.com"));
  assert.equal(info.category, "unknown");
  assert.equal(info.source, "unknown");
  assert.equal(info.inferred, false);
  assert.equal(info.intrusive, false);
  assert.match(CATEGORIES.unknown.blurb, /stay|kept/i);
  assert.match(info.desc, /stay|kept/i);
});

// ── Step 3a: classification order, vendors and scoped names ─────────────────
test("source and inferred flags follow the rule type", () => {
  const exact = classify(cookie("_ga", ".example.com"));
  assert.equal(exact.source, "exact");
  assert.equal(exact.inferred, false);

  const vendor = classify(cookie("_ga_AB12CD34EF", ".example.com"));
  assert.equal(vendor.source, "vendor");
  assert.equal(vendor.inferred, false);

  const pattern = classify(cookie("guest_id", ".example.com"));
  assert.equal(pattern.source, "pattern");
  assert.equal(pattern.category, "social");
  assert.equal(pattern.inferred, true);

  const protectedPattern = classify(cookie("__Host-segment_session", ".example.com"));
  assert.equal(protectedPattern.source, "pattern");
  assert.equal(protectedPattern.category, "necessary");
  assert.equal(protectedPattern.inferred, true);

  const domain = classify(cookie("mystery123", ".doubleclick.net"));
  assert.equal(domain.source, "domain");
  assert.equal(domain.inferred, true);

  const unknown = classify(cookie("madeUpName", ".example.com"));
  assert.equal(unknown.source, "unknown");
  assert.equal(unknown.inferred, false);
});

test("existing exact names stay exact", () => {
  for (const [name, category, owner] of [
    ["_ga", "analytics", "Google LLC"],
    ["_hjid", "analytics", "Hotjar Ltd."],
    ["_hjSessionUser", "analytics", "Hotjar Ltd."],
    ["_gcl_au", "advertising", "Google LLC"],
    ["VISITOR_INFO1_LIVE", "social", "Google LLC"],
  ]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, category, name);
    assert.equal(info.source, "exact", name);
    assert.equal(info.inferred, false, name);
    assert.equal(info.owner, owner, name);
  }
});

test("vendor rules match accepted whole names", () => {
  const accepted = [
    ["_ga_AB12CD34EF", "analytics", "Google LLC", ".example.com"],
    ["_gac_UA-123-45", "advertising", "Google LLC", ".example.com"],
    ["_gac_gb_UA-123-45", "advertising", "Google LLC", ".example.com"],
    ["_gcl_aw", "advertising", "Google LLC", ".example.com"],
    ["_gcl_dc", "advertising", "Google LLC", ".example.com"],
    ["_gcl_gb", "advertising", "Google LLC", ".example.com"],
    ["_gcl_gf", "advertising", "Google LLC", ".example.com"],
    ["_gcl_gs", "advertising", "Google LLC", ".example.com"],
    ["_gcl_ha", "advertising", "Google LLC", ".example.com"],
    ["_hjSession_1", "analytics", "Hotjar Ltd.", ".example.com"],
    ["_hjSessionUser_12", "analytics", "Hotjar Ltd.", ".example.com"],
    ["_uetsid", "advertising", "Microsoft Corporation", ".example.com"],
    ["_uetvid", "advertising", "Microsoft Corporation", ".example.com"],
    ["_uetmsclkid", "advertising", "Microsoft Corporation", ".example.com"],
    ["_pk_id.1.91db", "analytics", "Matomo", ".example.com"],
    ["_pk_ses.12.abcd", "analytics", "Matomo", ".example.com"],
    ["_pk_ref.7.0f0f", "analytics", "Matomo", ".example.com"],
    ["_pk_cvar.3.ffff", "analytics", "Matomo", ".example.com"],
    ["_pk_hsr.99.1234", "analytics", "Matomo", ".example.com"],
    ["mp_0123456789abcdef0123456789abcdef_mixpanel", "analytics", "Mixpanel, Inc.", ".example.com"],
    ["AMP_0123456789", "analytics", "Amplitude, Inc.", ".example.com"],
    ["amplitude_id_0123456789abcdef0123456789abcdef.example.com", "analytics", "Amplitude, Inc.", ".example.com"],
    ["_pin_unauth", "social", "Pinterest", ".example.com"],
    ["_pinterest_ct_rt", "social", "Pinterest", ".example.com"],
    ["_pinterest_ct_ua", "social", "Pinterest", ".example.com"],
    ["li_sugr", "advertising", "LinkedIn Corporation", ".linkedin.com"],
    ["li_fat_id", "advertising", "LinkedIn Corporation", ".example.com"],
    ["wordpress_logged_in_abc123", "necessary", null, ".example.com"],
  ];
  for (const [name, category, owner, domain] of accepted) {
    const info = classify(cookie(name, domain));
    assert.equal(info.category, category, name);
    assert.equal(info.source, "vendor", name);
    assert.equal(info.inferred, false, name);
    assert.equal(info.owner, owner, name);
    assert.equal(info.intrusive, CATEGORIES[category].intrusive, name);
    assert.ok(info.desc, name);
  }
});

test("vendor rules reject near misses and wrong-case names", () => {
  const nearMisses = [
    "_gallery",
    "_ga_LOGIN",
    "_gac_session",
    "_gclid_note",
    "_hjLogin",
    "_hjSession_abc",
    "_hjSessionUser_",
    "_hjelp_session",
    "_pkg_id",
    "_pk_custom",
    "_pk_id.1.a",
    "mp_session_mixpanel",
    "AMP_SESSION",
    "amp_session",
    "_pin_code",
    "_pinterest_ct_session",
    "li_theme",
    "wordpress_logged_in_",
    "wordpress_logged_in_abc-1",
    "_ga_AB12CD34EF_MORE",
    "x_ga_AB12CD34EF",
    "_gcl_aw_extra",
    "_uetsid_extra",
    "_pin_unauth_extra",
    "_ga_ab12cd34ef",
    "_pk_id.1.ABCD",
    "mp_0123456789ABCDEF0123456789ABCDEF_mixpanel",
    "amplitude_id_0123456789abcdef0123456789abcdef.other.com",
    "amplitude_id_0123456789ABCDEF0123456789abcdef.example.com",
    "_gac_note",
    "AMP_MKTG_0123456789",
  ];
  for (const name of nearMisses) {
    const info = classify(cookie(name, ".example.com"));
    assert.notEqual(info.source, "vendor", name);
  }
});

test("scoped names only classify on their allowed hosts and do not fall through", () => {
  const scoped = [
    ["IDE", "doubleclick.net", "www.doubleclick.net", "advertising", "exact"],
    ["test_cookie", "doubleclick.net", "doubleclick.net", "functional", "exact"],
    ["li_at", "linkedin.com", "www.linkedin.com", "necessary", "exact"],
    ["li_sugr", "linkedin.com", "www.linkedin.com", "advertising", "vendor"],
    ["c_user", "facebook.com", "www.facebook.com", "necessary", "exact"],
    ["xs", "facebook.com", "www.facebook.com", "necessary", "exact"],
    ["ct0", "x.com", "twitter.com", "necessary", "exact"],
    ["bscookie", "linkedin.com", "www.linkedin.com", "necessary", "exact"],
    ["bcookie", "linkedin.com", "www.linkedin.com", "necessary", "exact"],
    ["lidc", "linkedin.com", "www.linkedin.com", "functional", "exact"],
    ["YSC", "youtube.com", "www.youtube.com", "necessary", "exact"],
  ];
  for (const [name, host, alias, category, source] of scoped) {
    for (const domain of [`.${host}`, `.${alias}`]) {
      const ok = classify(cookie(name, domain));
      assert.equal(ok.category, category, `${name}@${domain}`);
      assert.equal(ok.source, source, `${name}@${domain}`);
      assert.equal(ok.inferred, false, `${name}@${domain}`);
    }
    for (const lookalike of [
      `.not${host}`,
      `.${host}.evil.test`,
      ".example.com",
    ]) {
      const bad = classify(cookie(name, lookalike));
      assert.equal(bad.category, "unknown", `${name}@${lookalike}`);
      assert.equal(bad.source, "unknown", `${name}@${lookalike}`);
      assert.equal(bad.inferred, false, `${name}@${lookalike}`);
      assert.equal(bad.owner, null, `${name}@${lookalike}`);
    }
  }
  // A failed scope check must not fall through to a domain guess.
  const ideOnGoogle = classify(cookie("IDE", ".google.com"));
  assert.equal(ideOnGoogle.category, "unknown");
  assert.equal(ideOnGoogle.source, "unknown");
});

test("fr is no longer exact: Facebook gives a domain guess, others unknown", () => {
  const fb = classify(cookie("fr", ".facebook.com"));
  assert.equal(fb.category, "advertising");
  assert.equal(fb.source, "domain");
  assert.equal(fb.inferred, true);
  assert.match(fb.owner, /Meta/);
  const neutral = classify(cookie("fr", ".example.com"));
  assert.equal(neutral.category, "unknown");
  assert.equal(neutral.source, "unknown");
  assert.equal(neutral.inferred, false);
});

test("protected consent, security, session and login names stay necessary", () => {
  for (const name of [
    "connect.sid",
    "JSESSIONID",
    "ASP.NET_SessionId",
    "MoodleSession",
    "remember_me",
    "woocommerce_items_in_cart",
    "sessionid",
    "csrftoken",
    "PHPSESSID",
  ]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "exact", name);
    assert.equal(info.inferred, false, name);
  }
  for (const name of ["__Host-segment_session", "csrf_token", "cookieconsent_session"]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    assert.equal(info.inferred, true, name);
  }
});

test("li_at is necessary only on LinkedIn; old broad login cases are not social", () => {
  for (const domain of [".linkedin.com", ".www.linkedin.com"]) {
    const info = classify(cookie("li_at", domain));
    assert.equal(info.category, "necessary", domain);
    assert.equal(info.source, "exact", domain);
  }
  for (const domain of [".notlinkedin.com", ".linkedin.com.evil.test", ".example.com"]) {
    const info = classify(cookie("li_at", domain));
    assert.equal(info.category, "unknown", domain);
    assert.equal(info.source, "unknown", domain);
  }
  for (const name of ["link_session", "list", "liveAuth", "li_theme"]) {
    const info = classify(cookie(name, ".example.com"));
    assert.notEqual(info.category, "social", name);
    assert.notEqual(info.source, "vendor", name);
  }
});

test("cookie names constructor, __proto__ and toString are safe unknowns", () => {
  for (const name of ["constructor", "__proto__", "toString"]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "unknown", name);
    assert.equal(info.source, "unknown", name);
    assert.equal(info.inferred, false, name);
    assert.equal(info.owner, null, name);
    assert.equal(info.intrusive, false, name);
  }
});

test("a second site choice keeps the first choice on that site", async () => {
  await setSitePolicy(place("example.com"), "analytics", "allow");
  await setSitePolicy(place("example.com"), "social", "allow");
  const state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "analytics"), "allow");
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "social"), "allow");
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "advertising"), "refuse");
});

test("Google Ads rule rejects _gac_note", () => {
  const info = classify(cookie("_gac_note", ".example.com"));
  assert.equal(info.category, "unknown");
  assert.equal(info.source, "unknown");
});

test("Amplitude rule rejects AMP_MKTG_0123456789", () => {
  const info = classify(cookie("AMP_MKTG_0123456789", ".example.com"));
  assert.equal(info.category, "unknown");
  assert.equal(info.source, "unknown");
});

test("a new global choice stores only that category and keeps explicit choices", async () => {
  await setGlobalPolicy("analytics", "allow");
  assert.deepEqual(mock.store.policy, { analytics: "allow" });
  await setGlobalPolicy("social", "allow");
  assert.deepEqual(mock.store.policy, {
    analytics: "allow",
    social: "allow",
  });
  const state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "analytics"), "allow");
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "social"), "allow");
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "advertising"), "refuse");
});

test("site names constructor, __proto__ and tostring are stored as own properties and toString is not a host", async () => {
  for (const name of ["constructor", "__proto__", "tostring"]) {
    await setSitePolicy(place(name), "analytics", "allow");
    const state = await getState();
    assert.equal(decisionFor(state, keyPlace(keyFor(name)), "analytics"), "allow", name);
    assert.equal(decisionFor(state, keyPlace(keyFor(name)), "advertising"), "refuse", name);
    assert.equal(
      decisionFor(state, keyPlace(keyFor(name)), "toString"),
      undefined,
      `${name}: no inherited category`
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(mock.store.siteChoices["0"], name),
      true,
      `${name}: own site key`
    );
  }
  const state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "analytics"), "refuse");
  const rejected = await setSitePolicy(place("toString"), "analytics", "allow");
  assert.equal(rejected.error, "invalid-site");
  await clearSitePolicy(place("__proto__"));
  const after = await getState();
  assert.equal(decisionFor(after, keyPlace(keyFor("__proto__")), "analytics"), "refuse");
  assert.equal(decisionFor(after, keyPlace(keyFor("constructor")), "analytics"), "allow");
});

test("worker defaults: known vendor tracker deleted; login, li_at and unknown kept", async () => {
  const tracker = cookie("_ga_AB12CD34EF", ".example.com");
  mock.cookies = [tracker];
  await fireChanged(tracker);
  assert.deepEqual(mock.removed, ["_ga_AB12CD34EF"]);
  reset();
  await fireChanged(cookie("connect.sid", ".example.com"));
  await fireChanged(cookie("li_at", ".linkedin.com"));
  await fireChanged(cookie("bscookie", ".linkedin.com"));
  await fireChanged(cookie("bcookie", ".linkedin.com"));
  await fireChanged(cookie("lidc", ".linkedin.com"));
  await fireChanged(cookie("YSC", ".youtube.com"));
  await fireChanged(cookie("madeUpName", ".example.com"));
  assert.deepEqual(mock.removed, []);
});

// ── Requirement 4: reject-all deletes intrusive cookies as they are set ──────
test("a freshly-set advertising cookie is deleted (rejected by default)", async () => {
  mock.cookies = [cookie("_fbp", ".example.com")];
  await fireChanged(mock.cookies[0]);
  assert.deepEqual(mock.removed, ["_fbp"], "Meta Pixel cookie removed");
});

test("an analytics cookie is deleted by default", async () => {
  const c = cookie("_ga", ".news.example.com");
  mock.cookies = [c];
  await fireChanged(c);
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("a necessary consent cookie is KEPT (never delete what remembers refusal)", async () => {
  await fireChanged(cookie("OptanonConsent", ".example.com"));
  assert.deepEqual(mock.removed, [], "consent cookie survives");
});

test("a login/session cookie is KEPT by default", async () => {
  await fireChanged(cookie("sessionid", ".example.com"));
  assert.deepEqual(mock.removed, []);
});

test("domain-inferred cookies are never auto-deleted (safety against logout)", async () => {
  // Unknown NAME but set by doubleclick.net → classified advertising but
  // `inferred`, so the cleanup layer must leave it alone.
  const c = cookie("mystery123", ".doubleclick.net");
  assert.equal(classify(c).inferred, true);
  await fireChanged(c);
  assert.deepEqual(mock.removed, [], "inferred cookie not deleted");
});

test("non-explicit cookie changes are ignored (no delete loops)", async () => {
  await fireChanged(cookie("_ga", ".example.com"), "overwrite");
  assert.deepEqual(mock.removed, []);
});

// ── Requirement 3: when the user accepts, the cookie is kept ────────────────
test("after the user Allows analytics for a site, its cookie is kept", async () => {
  await setSitePolicy(place("example.com"), "analytics", "allow");
  const state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "analytics"), "allow");

  await fireChanged(cookie("_ga", ".example.com"));
  assert.deepEqual(mock.removed, [], "allowed analytics cookie survives");
});

test("a per-site allow does not leak to other sites", async () => {
  await setSitePolicy(place("example.com"), "analytics", "allow");
  const state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("other.com")), "analytics"), "refuse");

  const c = cookie("_ga", ".other.com");
  mock.cookies = [c];
  await fireChanged(c);
  assert.deepEqual(mock.removed, ["_ga"], "other site still rejects");
});

// ── Requirement 4 (retroactive): rejecting sweeps already-stored cookies ────
test("switching a site to Refuse sweeps cookies already in the jar", async () => {
  // User had allowed analytics and a cookie accumulated...
  await setSitePolicy(place("example.com"), "analytics", "allow");
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("_gid", ".example.com"),
    cookie("sessionid", ".example.com"), // necessary — must stay
    cookie("_ga", ".unrelated.com"), // different site — must stay
  ];
  // ...now they change their mind and confirm Refuse.
  const refused = await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  assert.equal(refused.ok, true);
  const res = await sendSweep(sweepMsg("example.com", "analytics"));

  assert.equal(res.removed, 2, "both example.com analytics cookies removed");
  assert.deepEqual(mock.removed.sort(), ["_ga", "_gid"]);
  const left = mock.cookies.map((c) => `${c.name}@${c.domain}`).sort();
  assert.deepEqual(left, ["_ga@.unrelated.com", "sessionid@.example.com"]);
});

// ── Step 3b: shared decisions, acknowledgements and guarded sweeps ───────────
test("getState keeps stored choices separate from defaults", async () => {
  let state = await getState();
  assert.deepEqual(state.storedPolicy, {});
  assert.equal(state.policy.analytics, "refuse");

  await setSitePolicy(place("example.com"), "analytics", "allow");
  state = await getState();
  assert.deepEqual(state.storedPolicy, {});
  assert.deepEqual(
    state.siteChoices,
    siteChoiceStore("example.com", { analytics: "allow" })
  );

  await setGlobalPolicy("social", "allow");
  state = await getState();
  assert.deepEqual(state.storedPolicy, { social: "allow" });
  assert.equal(state.policy.analytics, "refuse");
});

test("Refuse needs acknowledgement: nothing is written and Necessary cannot be refused", async () => {
  const site = await setSitePolicy(place("example.com"), "analytics", "refuse");
  assert.equal(site.ok, false);
  assert.equal(site.needsWarning, true);
  assert.deepEqual(mock.store, {});
  assert.equal(mock.setCalls.length, 0);

  const global = await setGlobalPolicy("analytics", "refuse");
  assert.equal(global.ok, false);
  assert.equal(global.needsWarning, true);
  assert.deepEqual(mock.store, {});
  assert.equal(mock.setCalls.length, 0);

  const siteNecessary = await setSitePolicy(place("example.com"),
    "necessary",
    "refuse",
    { acknowledge: true }
  );
  assert.equal(siteNecessary.ok, false);
  assert.deepEqual(mock.store, {});
  const globalNecessary = await setGlobalPolicy(
    "necessary",
    "refuse",
    { acknowledge: true }
  );
  assert.equal(globalNecessary.ok, false);
  assert.deepEqual(mock.store, {});
});

test("confirmed Refuse saves choice and acknowledgement together, per scope and category", async () => {
  const res = await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  assert.equal(res.ok, true);
  assert.equal(mock.setCalls.length, 1);
  assert.deepEqual(Object.keys(mock.setCalls[0]).sort(), ["siteChoiceAcks", "siteChoices"]);
  assert.equal(mock.store.siteChoices["0"]["example.com"].analytics, "refuse");
  assert.equal(mock.store.siteChoiceAcks["0"]["example.com"].analytics, true);

  const again = await setSitePolicy(place("example.com"), "analytics", "refuse");
  assert.equal(again.ok, true);
  assert.notEqual(again.needsWarning, true);

  const otherCategory = await setSitePolicy(place("example.com"),
    "social",
    "refuse"
  );
  assert.equal(otherCategory.needsWarning, true);
  assert.equal(mock.store.siteChoices["0"]["example.com"].social, undefined);

  const global = await setGlobalPolicy("advertising", "refuse", {
    acknowledge: true,
  });
  assert.equal(global.ok, true);
  const globalCall = mock.setCalls[mock.setCalls.length - 1];
  assert.deepEqual(Object.keys(globalCall).sort(), ["policy", "policyAcks"]);

  // A global acknowledgement does not cover a site Refuse.
  const otherSite = await setSitePolicy(place("other.com"), "advertising", "refuse");
  assert.equal(otherSite.needsWarning, true);
  assert.equal(mock.store.siteChoices["0"]["other.com"], undefined);

  // A site acknowledgement covers only that site.
  const exampleAd = await setSitePolicy(place("example.com"),
    "advertising",
    "refuse",
    { acknowledge: true }
  );
  assert.equal(exampleAd.ok, true);
  assert.equal(mock.store.siteChoices["0"]["example.com"].advertising, "refuse");
  assert.equal(mock.store.siteChoiceAcks["0"]["other.com"], undefined);
});

test("Allow and reset remove acknowledgements", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  await setGlobalPolicy("analytics", "refuse", { acknowledge: true });

  const before = mock.setCalls.length;
  await setSitePolicy(place("example.com"), "analytics", "allow");
  assert.equal(mock.setCalls.length, before + 1);
  assert.equal(mock.store.siteChoices["0"]["example.com"].analytics, "allow");
  assert.equal(
    mock.store.siteChoiceAcks?.["0"]?.["example.com"]?.analytics,
    undefined
  );

  const refusedAgain = await setSitePolicy(place("example.com"),
    "analytics",
    "refuse"
  );
  assert.equal(refusedAgain.needsWarning, true);

  await setGlobalPolicy("analytics", "allow");
  assert.equal(mock.store.policyAcks.analytics, undefined);
  const globalAgain = await setGlobalPolicy("analytics", "refuse");
  assert.equal(globalAgain.needsWarning, true);

  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  await clearSitePolicy(place("example.com"));
  const state = await getState();
  assert.equal(state.siteChoices?.["0"]?.["example.com"], undefined);
  assert.equal(state.siteChoiceAcks?.["0"]?.["example.com"], undefined);
});

test("shared decision follows the table for every source, scope and acknowledgement", async () => {
  const sources = [
    {
      source: "exact",
      name: "_ga",
      domain: ".example.com",
      site: "example.com",
      category: "analytics",
    },
    {
      source: "vendor",
      name: "_gcl_aw",
      domain: ".example.com",
      site: "example.com",
      category: "advertising",
    },
    {
      source: "pattern",
      name: "guest_id",
      domain: ".example.com",
      site: "example.com",
      category: "social",
    },
    {
      source: "domain",
      name: "fr",
      domain: ".facebook.com",
      site: "facebook.com",
      category: "advertising",
    },
    {
      source: "unknown",
      name: "madeUpName",
      domain: ".example.com",
      site: "example.com",
      category: "unknown",
    },
  ];
  const names = ["exact", "vendor", "pattern", "domain", "unknown"];

  for (const fixture of sources) {
    const info = classify(cookie(fixture.name, fixture.domain));
    assert.equal(info.source, fixture.source);
    assert.equal(info.category, fixture.category);

    const scenarios = [
      {
        label: "default",
        origin: "default",
        setup: async () => {},
        expected: (source) =>
          source === "exact" || source === "vendor" ? "delete" : "keep",
      },
      {
        label: "site refuse without acknowledgement",
        origin: "site",
        setup: async () => {
          mock.store.siteChoices = siteChoiceStore(fixture.site, {
            [fixture.category]: "refuse",
          });
        },
        expected: (source) =>
          source === "exact" || source === "vendor" ? "delete" : "keep",
      },
      {
        label: "site refuse with acknowledgement",
        origin: "site",
        setup: async () => {
          await setSitePolicy(
            place(fixture.site),
            fixture.category,
            "refuse",
            { acknowledge: true }
          );
        },
        expected: (source) => (source === "domain" ? "keep" : "delete"),
      },
      {
        label: "global refuse without acknowledgement",
        origin: "global",
        setup: async () => {
          mock.store.policy = { [fixture.category]: "refuse" };
        },
        expected: (source) =>
          source === "exact" || source === "vendor" ? "delete" : "keep",
      },
      {
        label: "global refuse with acknowledgement",
        origin: "global",
        setup: async () => {
          await setGlobalPolicy(fixture.category, "refuse", {
            acknowledge: true,
          });
        },
        expected: (source) => (source === "domain" ? "keep" : "delete"),
      },
    ];

    for (const scenario of scenarios) {
      reset();
      await scenario.setup();
      const state = await getState();
      const result = storage.decide(state, keyPlace(keyFor(fixture.site)), info);
      const label = `${fixture.source}/${scenario.label}`;
      assert.ok(names.includes(fixture.source));
      assert.equal(result.action, scenario.expected(fixture.source), label);
      assert.equal(result.origin, scenario.origin, label);
      assert.equal(typeof result.reason, "string", label);
      assert.ok(result.reason.length > 0, label);
    }
  }
});

test("Necessary keeps every source even with a stored confirmed Refuse", async () => {
  const fixtures = [
    ["connect.sid", ".example.com", "example.com", "exact"],
    ["wordpress_logged_in_abc", ".example.com", "example.com", "vendor"],
    ["__Host-segment_session", ".example.com", "example.com", "pattern"],
    ["mystery123", ".github.com", "github.com", "domain"],
  ];
  for (const [name, domain, site, source] of fixtures) {
    reset();
    mock.store.siteChoices = siteChoiceStore(site, { necessary: "refuse" });
    mock.store.siteChoiceAcks = siteChoiceStore(site, { necessary: true });
    const info = classify(cookie(name, domain));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, source, name);
    const state = await getState();
    const result = storage.decide(state, keyPlace(keyFor(site)), info);
    assert.equal(result.action, "keep", name);
    assert.equal(result.reason, "necessary", name);
  }

  reset();
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const state = await getState();
  assert.equal(
    storage.decide(state, keyPlace(keyFor("example.com")), {
      category: "analytics",
      source: "bogus",
    }).origin,
    "site"
  );
  for (const info of [
    { category: "analytics", source: "bogus" },
    { category: "madeUpCategory", source: "exact" },
    {},
  ]) {
    const result = storage.decide(state, keyPlace(keyFor("example.com")), info);
    assert.equal(result.action, "keep", JSON.stringify(info));
  }
});

test("worker deletes confirmed trackers refused by default", async () => {
  for (const name of [
    "_ga_AB12CD34EF",
    "_gcl_aw",
    "_uetsid",
    "_pk_id.1.91db",
    "_hjSession_1",
    "_hjSessionUser_1",
    "li_fat_id",
  ]) {
    reset();
    const c = cookie(name, ".example.com");
    mock.cookies = [c];
    await fireChanged(c);
    assert.deepEqual(mock.removed, [name], name);
  }
});

test("worker keeps Necessary cookies even with a confirmed Refuse of every category", async () => {
  const necessaryCookies = [
    ["connect.sid", ".example.com"],
    ["JSESSIONID", ".example.com"],
    ["ASP.NET_SessionId", ".example.com"],
    ["wordpress_logged_in_abc", ".example.com"],
    ["MoodleSession", ".example.com"],
    ["remember_me", ".example.com"],
    ["woocommerce_items_in_cart", ".example.com"],
    ["sessionid", ".example.com"],
    ["OptanonConsent", ".example.com"],
    ["li_at", ".linkedin.com"],
    ["bscookie", ".linkedin.com"],
    ["YSC", ".youtube.com"],
  ];
  const categories = [
    "necessary",
    "functional",
    "analytics",
    "advertising",
    "social",
    "unknown",
  ];
  const allRefuse = Object.fromEntries(categories.map((c) => [c, "refuse"]));
  const allAck = Object.fromEntries(categories.map((c) => [c, true]));

  for (const scope of ["global", "site"]) {
    reset();
    if (scope === "global") {
      mock.store.policy = { ...allRefuse };
      mock.store.policyAcks = { ...allAck };
    } else {
      const choices = {};
      const acks = {};
      for (const [, domain] of necessaryCookies) {
        const host = domain.replace(/^\./, "");
        for (const key of storage.siteKeys(host)) {
          if (Object.prototype.hasOwnProperty.call(choices, key)) continue;
          Object.defineProperty(choices, key, {
            value: { ...allRefuse },
            enumerable: true,
            configurable: true,
            writable: true,
          });
          Object.defineProperty(acks, key, {
            value: { ...allAck },
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }
      mock.store.siteChoices = { "0": choices };
      mock.store.siteChoiceAcks = { "0": acks };
    }

    for (const [name, domain] of necessaryCookies) {
      const info = classify(cookie(name, domain));
      assert.equal(info.category, "necessary", `${scope}/${name}`);
      const c = cookie(name, domain);
      mock.cookies.push(c);
      await fireChanged(c);
    }
    assert.deepEqual(mock.removed, [], scope);
  }
});

test("name guesses and unknowns are deleted only after a confirmed Refuse from the same scope", async () => {
  for (const [name, category] of [
    ["guest_id", "social"],
    ["madeUpName", "unknown"],
  ]) {
    for (const scope of ["site", "global"]) {
      // Default: kept.
      reset();
      let c = cookie(name, ".example.com");
      mock.cookies = [c];
      await fireChanged(c);
      assert.deepEqual(mock.removed, [], `${name}/${scope}/default`);

      // Older explicit Refuse without acknowledgement: kept.
      reset();
      if (scope === "site") {
        mock.store.siteChoices = siteChoiceStore("example.com", {
          [category]: "refuse",
        });
      } else {
        mock.store.policy = { [category]: "refuse" };
      }
      c = cookie(name, ".example.com");
      mock.cookies = [c];
      await fireChanged(c);
      assert.deepEqual(mock.removed, [], `${name}/${scope}/unconfirmed`);

      // Confirmed explicit Refuse from the same scope: deleted.
      reset();
      if (scope === "site") {
        await setSitePolicy(place("example.com"), category, "refuse", {
          acknowledge: true,
        });
      } else {
        await setGlobalPolicy(category, "refuse", { acknowledge: true });
      }
      c = cookie(name, ".example.com");
      mock.cookies = [c];
      await fireChanged(c);
      assert.deepEqual(mock.removed, [name], `${name}/${scope}/confirmed`);
    }
  }

  // A global acknowledgement does not cover a site Refuse.
  reset();
  await setGlobalPolicy("social", "refuse", { acknowledge: true });
  mock.store.siteChoices = siteChoiceStore("example.com", { social: "refuse" });
  const c = cookie("guest_id", ".example.com");
  mock.cookies = [c];
  await fireChanged(c);
  assert.deepEqual(mock.removed, []);
});

test("site and global choices win over each other and stay per category", async () => {
  await setGlobalPolicy("analytics", "refuse", { acknowledge: true });
  await setSitePolicy(place("example.com"), "analytics", "allow");
  let state = await getState();
  assert.equal(
    storage.decide(state, keyPlace(keyFor("example.com")), classify(cookie("_ga", ".example.com")))
      .action,
    "keep"
  );
  assert.equal(
    storage.decide(state, keyPlace(keyFor("other.com")), classify(cookie("_ga", ".other.com")))
      .action,
    "delete"
  );

  await setGlobalPolicy("advertising", "allow");
  await setSitePolicy(place("example.com"), "advertising", "refuse", {
    acknowledge: true,
  });
  state = await getState();
  assert.equal(
    storage.decide(
      state,
      keyPlace(keyFor("example.com")),
      classify(cookie("_gcl_aw", ".example.com"))
    ).action,
    "delete"
  );
  assert.equal(
    storage.decide(
      state,
      keyPlace(keyFor("other.com")),
      classify(cookie("_gcl_aw", ".other.com"))
    ).action,
    "keep"
  );

  await setSitePolicy(place("example.com"), "social", "refuse", {
    acknowledge: true,
  });
  state = await getState();
  assert.equal(state.siteChoices?.["0"]?.["example.com"].analytics, "allow");
  assert.equal(state.siteChoices?.["0"]?.["example.com"].advertising, "refuse");
  assert.equal(state.siteChoices?.["0"]?.["example.com"].social, "refuse");
  assert.equal(state.siteChoices?.["0"]?.["other.com"], undefined);
});

test("removal events do nothing and overwrite followed by explicit acts once", async () => {
  const first = cookie("_ga", ".example.com");
  mock.cookies = [first];
  await fireChanged(first, "explicit", true);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);

  await fireChanged(first, "overwrite", false);
  assert.deepEqual(mock.removed, []);

  reset();
  const second = cookie("_ga", ".example.com");
  mock.cookies = [second];
  await fireChanged(second, "overwrite", true);
  await fireChanged(second, "explicit", false);
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("sweep removes only the requested category using the shared decision", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("segment_probe", ".example.com"),
    cookie("_gcl_aw", ".example.com"),
    cookie("guest_id", ".example.com"),
    cookie("sessionid", ".example.com"),
    cookie("madeUpName", ".example.com"),
    cookie("_ga", ".other.com"),
  ];
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 2, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed.sort(), ["_ga", "segment_probe"]);
  const left = mock.cookies
    .map((c) => `${c.name}@${c.domain}`)
    .sort();
  assert.deepEqual(
    left,
    [
      "_ga@.other.com",
      "_gcl_aw@.example.com",
      "guest_id@.example.com",
      "madeUpName@.example.com",
      "sessionid@.example.com",
    ].sort()
  );
});

test("sweep with an older unacknowledged Refuse deletes only exact and vendor cookies", async () => {
  mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "refuse" });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("segment_probe", ".example.com"),
  ];
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 1, kept: 1, failed: 0 });
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("sweep refuses untrusted senders, unknown or Necessary categories and a changed choice", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("segment_probe", ".example.com"),
  ];
  const msg = sweepMsg("example.com", "analytics");
  const attempts = [
    [
      "page sender",
      msg,
      { id: mock.runtimeId, url: "https://example.com/page", tab: { id: 1 } },
    ],
    [
      "another extension",
      msg,
      { id: "other-extension", url: mock.popupUrl },
    ],
    ["missing sender", msg, {}],
    ["unknown category", { ...msg, category: "bogus" }, undefined],
  ];
  for (const [label, message, sender] of attempts) {
    const res = await sendSweep(
      message,
      sender === undefined ? {} : { sender }
    );
    assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 }, label);
    assert.deepEqual(mock.removed, [], label);
    assert.equal(mock.cookies.length, 2, label);
  }

  mock.store.siteChoices["0"]["example.com"].necessary = "refuse";
  mock.store.siteChoiceAcks["0"]["example.com"].necessary = true;
  mock.cookies.push(cookie("sessionid", ".example.com"));
  let res = await sendSweep(sweepMsg("example.com", "necessary"));
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, []);

  await setSitePolicy(place("example.com"), "analytics", "allow");
  res = await sendSweep(msg);
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, []);
});

test("sweep stops when a refusal is only the default, not an explicit choice", async () => {
  mock.store.policyAcks = { analytics: true };
  mock.cookies = [cookie("_ga", ".example.com")];
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);
});

test("a default refusal is never treated as an explicit choice", async () => {
  mock.store.policyAcks = { social: true };
  const state = await getState();
  const pattern = storage.decide(
      state,
      keyPlace(keyFor("example.com")),
    classify(cookie("guest_id", ".example.com"))
  );
  assert.equal(pattern.action, "keep");
  assert.equal(pattern.origin, "default");
  assert.equal(pattern.reason, "name-guess");

  const exact = storage.decide(
      state,
      keyPlace(keyFor("example.com")),
    classify(cookie("VISITOR_INFO1_LIVE", ".example.com"))
  );
  assert.equal(exact.action, "delete");
  assert.equal(exact.origin, "default");
});

test("sweep accepts the popup sender with a tab and query or hash", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("_ga", ".example.com")];
  const res = await sendSweep(sweepMsg("example.com", "analytics"), {
    sender: {
      id: mock.runtimeId,
      url: `${mock.popupUrl}?x=1#frag`,
      tab: { id: 7 },
    },
  });
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("sweep counts null and thrown removals as failed and still answers", async () => {
  for (const mode of ["null", "throw"]) {
    reset();
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    mock.cookies = [
      cookie("_ga", ".example.com"),
      cookie("segment_probe", ".example.com"),
    ];
    mock.removeImpl =
      mode === "null"
        ? () => null
        : () => {
            throw new Error("remove failed");
          };
    const res = await sendSweep(sweepMsg("example.com", "analytics"));
    assert.deepEqual(res, { removed: 0, kept: 0, failed: 2 }, mode);
    assert.equal(mock.cookies.length, 2, mode);
  }
});

// ── Step 3b review round 1: points 1 to 5 ───────────────────────────────────
test("choice writes use the shared lock and keep concurrent choices", async () => {
  await Promise.all([
    setSitePolicy(place("example.com"), "analytics", "allow"),
    setSitePolicy(place("example.com"), "social", "allow"),
  ]);
  let state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "analytics"), "allow");
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "social"), "allow");
  assert.ok(mock.lockRequests.length >= 2);
  assert.ok(mock.lockRequests.every((name) => name === "the-platter-choices"));

  reset();
  await Promise.all([
    setGlobalPolicy("analytics", "allow"),
    setGlobalPolicy("social", "allow"),
  ]);
  state = await getState();
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "analytics"), "allow");
  assert.equal(decisionFor(state, keyPlace(keyFor("example.com")), "social"), "allow");
  assert.ok(mock.lockRequests.length >= 2);
  assert.ok(mock.lockRequests.every((name) => name === "the-platter-choices"));

  reset();
  await setSitePolicy(place("example.com"), "analytics", "allow");
  await setSitePolicy(place("example.com"), "social", "allow");
  await Promise.all([
    clearSitePolicy(place("example.com")),
    setSitePolicy(place("example.com"), "analytics", "allow"),
  ]);
  state = await getState();
  assert.deepEqual(state.siteChoices?.["0"]?.["example.com"], { analytics: "allow" });
  assert.ok(mock.lockRequests.every((name) => name === "the-platter-choices"));
});

test("choice writes fail and write nothing when navigator.locks is missing", async () => {
  setLocksAvailable(false);
  try {
    const site = await setSitePolicy(place("example.com"), "analytics", "allow");
    assert.equal(site?.ok, false);
    const global = await setGlobalPolicy("analytics", "allow");
    assert.equal(global?.ok, false);
    const cleared = await clearSitePolicy(place("example.com"));
    assert.equal(cleared?.ok, false);
    assert.equal(mock.setCalls.length, 0);
    assert.deepEqual(mock.store, {});
  } finally {
    setLocksAvailable(true);
  }
});

test("a saved acknowledgement only skips the warning with a saved Refuse", async () => {
  for (const scope of ["site", "global"]) {
    for (const [label, setup, expectWarning] of [
      [
        "flag alone",
        () => {
          if (scope === "site") {
            mock.store.siteChoiceAcks = siteChoiceStore("example.com", { analytics: true });
          } else {
            mock.store.policyAcks = { analytics: true };
          }
        },
        true,
      ],
      [
        "flag beside Allow",
        () => {
          if (scope === "site") {
            mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "allow" });
            mock.store.siteChoiceAcks = siteChoiceStore("example.com", { analytics: true });
          } else {
            mock.store.policy = { analytics: "allow" };
            mock.store.policyAcks = { analytics: true };
          }
        },
        true,
      ],
      [
        "saved Refuse with a non-true flag",
        () => {
          if (scope === "site") {
            mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "refuse" });
            mock.store.siteChoiceAcks = siteChoiceStore("example.com", { analytics: "true" });
          } else {
            mock.store.policy = { analytics: "refuse" };
            mock.store.policyAcks = { analytics: 1 };
          }
        },
        true,
      ],
      [
        "saved Refuse with an exact true flag",
        () => {
          if (scope === "site") {
            mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "refuse" });
            mock.store.siteChoiceAcks = siteChoiceStore("example.com", { analytics: true });
          } else {
            mock.store.policy = { analytics: "refuse" };
            mock.store.policyAcks = { analytics: true };
          }
        },
        false,
      ],
    ]) {
      reset();
      setup();
      const res =
        scope === "site"
          ? await setSitePolicy(place("example.com"), "analytics", "refuse")
          : await setGlobalPolicy("analytics", "refuse");
      const tag = `${scope}/${label}`;
      if (expectWarning) {
        assert.equal(res?.ok, false, tag);
        assert.equal(res?.needsWarning, true, tag);
        assert.equal(mock.setCalls.length, 0, tag);
      } else {
        assert.equal(res?.ok, true, tag);
      }
    }
  }
});

test("sweep rereads the saved choice before each removal and stops if it changed", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("_gid", ".example.com"),
  ];
  let removals = 0;
  mock.removeImpl = async (details) => {
    removals++;
    const changed = { ...mock.store.siteChoices["0"] };
    for (const key of storage.siteKeys("example.com")) {
      changed[key] = { ...changed[key], analytics: "allow" };
    }
    mock.store.siteChoices = { ...mock.store.siteChoices, "0": changed };
    const host = new URL(details.url).hostname;
    const index = mock.cookies.findIndex(
      (c) => c.name === details.name && c.domain.replace(/^\./, "") === host
    );
    if (index !== -1) mock.cookies.splice(index, 1);
    return { name: details.name, url: details.url, storeId: details.storeId };
  };
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.equal(removals, 1);
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.cookies.map((c) => c.name), ["_gid"]);
});

test("sweep re-decides each cookie with the renewed state", async () => {
  await setSitePolicy(place("example.com"), "unknown", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("madeUpOne", ".example.com"),
    cookie("madeUpTwo", ".example.com"),
  ];
  let removals = 0;
  mock.removeImpl = async (details) => {
    removals++;
    const changedAcks = {};
    for (const [key, value] of Object.entries(mock.store.siteChoiceAcks["0"])) {
      const next = { ...value };
      delete next.unknown;
      changedAcks[key] = next;
    }
    mock.store.siteChoiceAcks = {
      ...mock.store.siteChoiceAcks,
      "0": changedAcks,
    };
    const host = new URL(details.url).hostname;
    const index = mock.cookies.findIndex(
      (c) => c.name === details.name && c.domain.replace(/^\./, "") === host
    );
    if (index !== -1) mock.cookies.splice(index, 1);
    return { name: details.name, url: details.url, storeId: details.storeId };
  };
  const res = await sendSweep(sweepMsg("example.com", "unknown"));
  assert.equal(removals, 1);
  assert.deepEqual(res, { removed: 1, kept: 1, failed: 0 });
  assert.deepEqual(mock.cookies.map((c) => c.name), ["madeUpTwo"]);
});

test("sweep answers state and cookie read errors with counts and error true", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("_gid", ".example.com"),
  ];
  const msg = sweepMsg("example.com", "analytics");

  mock.getImpl = () => Promise.reject(new Error("state failed"));
  let res = await sendSweep(msg);
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0, error: true });
  mock.getImpl = null;

  mock.getAllImpl = () => Promise.reject(new Error("cookies failed"));
  res = await sendSweep(msg);
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0, error: true });
  mock.getAllImpl = null;

  let getCount = 0;
  mock.getImpl = (keys) => {
    getCount++;
    if (getCount >= 3) throw new Error("reread failed");
    const out = {};
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      if (k in mock.store) out[k] = mock.store[k];
    }
    return Promise.resolve(out);
  };
  res = await sendSweep(msg);
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0, error: true });
});

test("sweep accepts only the literal popup URL before ? or #", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("_ga", ".example.com")];
  const msg = sweepMsg("example.com", "analytics");
  const badUrls = [
    `chrome-extension://${mock.runtimeId}/other/../src/popup.html`,
    `chrome-extension://user@${mock.runtimeId}/src/popup.html`,
    `chrome-extension://${mock.runtimeId}/src/popup.html/`,
    `chrome-extension://${mock.runtimeId}/src/other.html`,
    `chrome-extension://${mock.runtimeId}/./src/popup.html`,
    `chrome-extension://${mock.runtimeId}/src/popup.html%3Fx`,
  ];
  for (const url of badUrls) {
    const res = await sendSweep(msg, {
      sender: { id: mock.runtimeId, url },
    });
    assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 }, url);
    assert.deepEqual(mock.removed, [], url);
    assert.equal(mock.cookies.length, 1, url);
  }
});

// ── Step 3b review round 1: point 7 ─────────────────────────────────────────
test("site and global Allow keep every source, not only one", async () => {
  const fixtures = [
    ["_ga", ".example.com", "example.com", "exact", "analytics"],
    ["_gcl_aw", ".example.com", "example.com", "vendor", "advertising"],
    ["guest_id", ".example.com", "example.com", "pattern", "social"],
    ["fr", ".facebook.com", "facebook.com", "domain", "advertising"],
    ["madeUpName", ".example.com", "example.com", "unknown", "unknown"],
  ];
  for (const scope of ["site", "global"]) {
    for (const [name, domain, site, source, category] of fixtures) {
      reset();
      if (scope === "site") {
        await setSitePolicy(place(site), category, "allow");
      } else {
        await setGlobalPolicy(category, "allow");
      }
      const info = classify(cookie(name, domain));
      assert.equal(info.source, source, `${scope}/${name}`);
      const state = await getState();
      const result = storage.decide(state, keyPlace(keyFor(site)), info);
      assert.equal(result.action, "keep", `${scope}/${source}`);
      assert.equal(result.origin, scope, `${scope}/${source}`);
    }
  }
});

test("acknowledgements apply only to their scope, site and category", async () => {
  const guest = classify(cookie("guest_id", ".example.com"));
  const criteo = classify(cookie("criteo_x", ".example.com"));

  // A site acknowledgement does not cover a global choice.
  reset();
  mock.store.policy = { social: "refuse" };
  mock.store.siteChoiceAcks = siteChoiceStore("example.com", { social: true });
  let state = await getState();
  assert.equal(storage.decide(state, keyPlace(keyFor("example.com")), guest).action, "keep");

  // A site acknowledgement does not cover another site or category.
  reset();
  mock.store.siteChoices = {
    "0": {
      ".a.com": { social: "refuse", advertising: "refuse" },
      ".b.com": { social: "refuse" },
    },
  };
  mock.store.siteChoiceAcks = { "0": { ".a.com": { social: true } } };
  state = await getState();
  assert.equal(storage.decide(state, keyPlace(keyFor("b.com")), classify(cookie("guest_id", ".b.com"))).action, "keep");
  assert.equal(storage.decide(state, keyPlace(keyFor("a.com")), criteo).action, "keep");

  // A global acknowledgement does not cover another category.
  reset();
  mock.store.policy = { social: "refuse", advertising: "refuse" };
  mock.store.policyAcks = { social: true };
  state = await getState();
  assert.equal(storage.decide(state, keyPlace(keyFor("example.com")), criteo).action, "keep");

  // A default never uses either acknowledgement.
  reset();
  mock.store.policyAcks = { social: true };
  mock.store.siteChoiceAcks = siteChoiceStore("example.com", { social: true });
  state = await getState();
  const defaultGuess = storage.decide(state, keyPlace(keyFor("example.com")), guest);
  assert.equal(defaultGuess.action, "keep");
  assert.equal(defaultGuess.origin, "default");

  // A flag that is not exactly true never counts.
  for (const value of [1, "true", null, {}, []]) {
    for (const scope of ["site", "global"]) {
      reset();
      if (scope === "site") {
        mock.store.siteChoices = siteChoiceStore("example.com", { social: "refuse" });
        mock.store.siteChoiceAcks = siteChoiceStore("example.com", { social: value });
      } else {
        mock.store.policy = { social: "refuse" };
        mock.store.policyAcks = { social: value };
      }
      state = await getState();
      assert.equal(
        storage.decide(state, keyPlace(keyFor("example.com")), guest).action,
        "keep",
        `${scope}/${JSON.stringify(value)}`
      );
    }
  }
});

test("Allow and reset clear only their own acknowledgement", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  await setSitePolicy(place("example.com"), "social", "refuse", {
    acknowledge: true,
  });
  await setSitePolicy(place("other.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  await setGlobalPolicy("analytics", "refuse", { acknowledge: true });
  await setGlobalPolicy("social", "refuse", { acknowledge: true });

  await setSitePolicy(place("example.com"), "analytics", "allow");
  let state = await getState();
  assert.equal(state.siteChoiceAcks?.["0"]?.["example.com"].analytics, undefined);
  assert.equal(state.siteChoiceAcks?.["0"]?.["example.com"].social, true);
  assert.equal(state.siteChoiceAcks?.["0"]?.["other.com"].analytics, true);
  assert.equal(state.policyAcks.analytics, true);
  assert.equal(state.policyAcks.social, true);
  let res = await setSitePolicy(place("example.com"), "analytics", "refuse");
  assert.equal(res.needsWarning, true);
  res = await setSitePolicy(place("example.com"), "social", "refuse");
  assert.equal(res.ok, true);
  assert.notEqual(res.needsWarning, true);

  await setGlobalPolicy("analytics", "allow");
  state = await getState();
  assert.equal(state.policyAcks.analytics, undefined);
  assert.equal(state.policyAcks.social, true);
  assert.equal(state.siteChoiceAcks?.["0"]?.["other.com"].analytics, true);
  res = await setGlobalPolicy("analytics", "refuse");
  assert.equal(res.needsWarning, true);
  res = await setGlobalPolicy("social", "refuse");
  assert.equal(res.ok, true);
  assert.notEqual(res.needsWarning, true);

  await clearSitePolicy(place("example.com"));
  state = await getState();
  assert.equal(state.siteChoiceAcks?.["0"]?.["example.com"], undefined);
  assert.equal(state.siteChoices?.["0"]?.["example.com"], undefined);
  assert.equal(state.siteChoiceAcks?.["0"]?.["other.com"].analytics, true);
  assert.equal(state.siteChoices?.["0"]?.["other.com"].analytics, "refuse");
  assert.equal(state.policyAcks.social, true);
});

test("a missing source or invalid saved decision keeps the cookie", async () => {
  mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "maybe" });
  let state = await getState();
  const info = classify(cookie("_ga", ".example.com"));
  let result = storage.decide(state, keyPlace(keyFor("example.com")), info);
  assert.equal(result.action, "keep");
  assert.equal(result.reason, "unknown-decision");

  const c = cookie("_ga", ".example.com");
  mock.cookies = [c];
  await fireChanged(c);
  assert.deepEqual(mock.removed, []);

  reset();
  mock.store.policy = { analytics: "delete" };
  state = await getState();
  result = storage.decide(state, keyPlace(keyFor("example.com")), info);
  assert.equal(result.action, "keep");

  reset();
  mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "refuse" });
  mock.store.siteChoiceAcks = siteChoiceStore("example.com", { analytics: true });
  state = await getState();
  for (const bad of [
    { category: "analytics" },
    { category: "analytics", source: undefined },
    { category: "analytics", source: "bogus" },
  ]) {
    result = storage.decide(state, keyPlace(keyFor("example.com")), bad);
    assert.equal(result.action, "keep", JSON.stringify(bad));
  }
});

test("worker events keep allowed trackers, domain guesses, Necessary guesses and bcookie", async () => {
  reset();
  await setGlobalPolicy("analytics", "allow");
  const tracker = cookie("_ga_AB12CD34EF", ".example.com");
  mock.cookies = [tracker];
  await fireChanged(tracker);
  assert.deepEqual(mock.removed, []);

  reset();
  await setSitePolicy(place("facebook.com"), "advertising", "refuse", {
    acknowledge: true,
  });
  const domainGuess = cookie("fr", ".facebook.com");
  mock.cookies = [domainGuess];
  await fireChanged(domainGuess);
  assert.deepEqual(mock.removed, []);

  reset();
  const categories = [
    "necessary",
    "functional",
    "analytics",
    "advertising",
    "social",
    "unknown",
  ];
  const refuseAll = Object.fromEntries(categories.map((c) => [c, "refuse"]));
  const ackAll = Object.fromEntries(categories.map((c) => [c, true]));
  mock.store.policy = { ...refuseAll };
  mock.store.policyAcks = { ...ackAll };
  mock.store.siteChoices = {
    "0": {
      "example.com": { ...refuseAll },
      ".example.com": { ...refuseAll },
      "linkedin.com": { ...refuseAll },
      ".linkedin.com": { ...refuseAll },
    },
  };
  mock.store.siteChoiceAcks = {
    "0": {
      "example.com": { ...ackAll },
      ".example.com": { ...ackAll },
      "linkedin.com": { ...ackAll },
      ".linkedin.com": { ...ackAll },
    },
  };
  for (const [name, domain] of [
    ["link_session", ".example.com"],
    ["__Host-segment_session", ".example.com"],
    ["bcookie", ".linkedin.com"],
  ]) {
    const c = cookie(name, domain);
    mock.cookies.push(c);
    await fireChanged(c);
  }
  assert.deepEqual(mock.removed, []);
});

test("sweep keeps domain guesses and removes vendor and unknown cookies", async () => {
  await setSitePolicy(place("facebook.com"), "advertising", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("fr", ".facebook.com")];
  let res = await sendSweep(sweepMsg("facebook.com", "advertising"));
  assert.deepEqual(res, { removed: 0, kept: 1, failed: 0 });
  assert.deepEqual(mock.removed, []);

  reset();
  await setGlobalPolicy("advertising", "refuse", { acknowledge: true });
  await setGlobalPolicy("unknown", "refuse", { acknowledge: true });
  mock.cookies = [
    cookie("_gcl_aw", ".example.com"),
    cookie("criteo_x", ".example.com"),
    cookie("madeUpName", ".example.com"),
    cookie("_ga", ".example.com"),
  ];
  res = await sendSweep(sweepMsg("example.com", "advertising"));
  assert.deepEqual(res, { removed: 2, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed.sort(), ["_gcl_aw", "criteo_x"]);

  mock.cookies = [cookie("madeUpName", ".example.com")];
  res = await sendSweep(sweepMsg("example.com", "unknown"));
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed.sort(), ["_gcl_aw", "criteo_x", "madeUpName"]);
});

test("sweep ignores forged message fields, other message types and other extension pages", async () => {
  await setSitePolicy(place("example.com"), "analytics", "allow");
  mock.cookies = [cookie("_ga", ".example.com")];
  let res = await sendSweep(
    sweepMsg("example.com", "analytics", {
      choice: "refuse",
      decision: "refuse",
      acknowledge: true,
      classification: { category: "analytics", source: "exact" },
    })
  );
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, []);

  reset();
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("_gcl_aw", ".example.com"),
  ];
  res = await sendSweep(
    sweepMsg("example.com", "analytics", {
      categoryOverride: "advertising",
      classification: { category: "advertising", source: "vendor" },
    })
  );
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, ["_ga"]);

  reset();
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("_ga", ".example.com")];
  const otherRes = await sendMessage({
    type: "other",
    storeId: "0",
    host: "example.com",
    category: "analytics",
  });
  assert.equal(otherRes, undefined);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);

  res = await sendSweep(sweepMsg("example.com", "analytics"), {
    sender: {
      id: mock.runtimeId,
      url: `chrome-extension://${mock.runtimeId}/src/other.html`,
    },
  });
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);
});

test("worker events and sweeps never read cookie values", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  let reads = 0;
  const makeCookie = (name, domain) => {
    const c = baseCookie(name, domain);
    Object.defineProperty(c, "value", {
      enumerable: true,
      get() {
        reads++;
        return "invented-value";
      },
    });
    return c;
  };
  const eventCookie = makeCookie("_ga", ".example.com");
  mock.cookies = [eventCookie];
  await fireChanged(eventCookie);
  assert.equal(reads, 0);

  const sweepCookie = makeCookie("_ga", ".example.com");
  mock.cookies = [sweepCookie];
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.equal(res.removed, 1);
  assert.equal(reads, 0);
});

test("link_session and __Host-segment_session always stay", async () => {
  for (const name of ["link_session", "__Host-segment_session"]) {
    reset();
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    const categories = [
      "necessary",
      "functional",
      "analytics",
      "advertising",
      "social",
      "unknown",
    ];
    const refuseAll = Object.fromEntries(categories.map((c) => [c, "refuse"]));
    const ackAll = Object.fromEntries(categories.map((c) => [c, true]));
    mock.store.policy = { ...refuseAll };
    mock.store.policyAcks = { ...ackAll };
    mock.store.siteChoices = siteChoiceStore("example.com", { ...refuseAll });
    mock.store.siteChoiceAcks = siteChoiceStore("example.com", { ...ackAll });
    const c = cookie(name, ".example.com");
    mock.cookies = [c];
    await fireChanged(c);
    assert.deepEqual(mock.removed, [], name);
    const state = await getState();
    const decision = storage.decide(state, keyPlace(keyFor("example.com")), info);
    assert.equal(decision.action, "keep", name);
    assert.equal(decision.reason, "necessary", name);
  }
});

// ── Step 3b review round 3: point 4 ─────────────────────────────────────────
test("worker events under the default choice ignore leftover flags for domain guesses and unknown cookies", async () => {
  mock.store.policyAcks = { advertising: true, unknown: true };
  mock.store.siteChoiceAcks = {
    "0": {
      ".facebook.com": { advertising: true },
      ".example.com": { unknown: true },
    },
  };
  const domainGuess = cookie("fr", ".facebook.com");
  const unknownCookie = cookie("madeUpName", ".example.com");
  mock.cookies = [domainGuess, unknownCookie];
  await fireChanged(domainGuess);
  await fireChanged(unknownCookie);
  assert.equal(mock.removeAttempts.length, 0);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.setCalls.length, 0);
  assert.equal(mock.cookies.length, 2);
});

test("worker event keeps a Necessary cookie known only by its github.com domain", async () => {
  const categories = [
    "necessary",
    "functional",
    "analytics",
    "advertising",
    "social",
    "unknown",
  ];
  const refuseAll = Object.fromEntries(categories.map((c) => [c, "refuse"]));
  const ackAll = Object.fromEntries(categories.map((c) => [c, true]));
  mock.store.policy = { ...refuseAll };
  mock.store.policyAcks = { ...ackAll };
  mock.store.siteChoices = siteChoiceStore("github.com", { ...refuseAll });
  mock.store.siteChoiceAcks = siteChoiceStore("github.com", { ...ackAll });
  const c = cookie("madeUpGithub", ".github.com");
  const info = classify(c);
  assert.equal(info.category, "necessary");
  assert.equal(info.source, "domain");
  mock.cookies = [c];
  await fireChanged(c);
  assert.equal(mock.removeAttempts.length, 0);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);
});

test("sweep ignores forged info claiming sessionid is Analytics", async () => {
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const session = cookie("sessionid", ".example.com");
  mock.cookies = [session];
  const res = await sendSweep(
    sweepMsg("example.com", "analytics", {
      info: { name: "sessionid", category: "analytics", source: "exact" },
      classification: { category: "analytics", source: "exact" },
    })
  );
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.equal(mock.removeAttempts.length, 0);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);
});

test("old Refuse still warns when the acknowledgement belongs to another site or category", async () => {
  mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "refuse" });
  mock.store.siteChoiceAcks = siteChoiceStore("other.com", { analytics: true });
  let res = await setSitePolicy(place("example.com"), "analytics", "refuse");
  assert.equal(res.ok, false);
  assert.equal(res.needsWarning, true);
  assert.equal(mock.setCalls.length, 0);

  reset();
  mock.store.siteChoices = siteChoiceStore("example.com", { analytics: "refuse" });
  mock.store.siteChoiceAcks = siteChoiceStore("example.com", { social: true });
  res = await setSitePolicy(place("example.com"), "analytics", "refuse");
  assert.equal(res.ok, false);
  assert.equal(res.needsWarning, true);
  assert.equal(mock.setCalls.length, 0);

  reset();
  mock.store.policy = { analytics: "refuse" };
  mock.store.policyAcks = { social: true };
  res = await setGlobalPolicy("analytics", "refuse");
  assert.equal(res.ok, false);
  assert.equal(res.needsWarning, true);
  assert.equal(mock.setCalls.length, 0);

  reset();
  mock.store.policy = { analytics: "refuse" };
  mock.store.siteChoiceAcks = siteChoiceStore("example.com", { analytics: true });
  res = await setGlobalPolicy("analytics", "refuse");
  assert.equal(res.ok, false);
  assert.equal(res.needsWarning, true);
  assert.equal(mock.setCalls.length, 0);
});

test('Refuse with acknowledge "true" or 1 still warns in both setters', async () => {
  for (const value of ["true", 1]) {
    reset();
    let res = await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: value,
    });
    assert.equal(res.ok, false, `site ${JSON.stringify(value)}`);
    assert.equal(res.needsWarning, true, `site ${JSON.stringify(value)}`);
    assert.equal(mock.setCalls.length, 0, `site ${JSON.stringify(value)}`);

    reset();
    res = await setGlobalPolicy("analytics", "refuse", {
      acknowledge: value,
    });
    assert.equal(res.ok, false, `global ${JSON.stringify(value)}`);
    assert.equal(res.needsWarning, true, `global ${JSON.stringify(value)}`);
    assert.equal(mock.setCalls.length, 0, `global ${JSON.stringify(value)}`);
  }
});

// ── Step 3c: more known trackers and protected login names ──────────────────
const STEP3C_TRACKERS = [
  ["__gads", "advertising", "Google LLC"],
  ["__gpi", "advertising", "Google LLC"],
  ["__utmb", "analytics", "Google LLC"],
  ["__utmc", "analytics", "Google LLC"],
  ["__utmt", "analytics", "Google LLC"],
  ["__utmv", "analytics", "Google LLC"],
  ["__utmz", "analytics", "Google LLC"],
  ["_gat_UA-123-45", "analytics", "Google LLC"],
  ["_gat_UA-1-2", "analytics", "Google LLC"],
  ["_gat_gtag_UA_123_45", "analytics", "Google LLC"],
  ["_gat_gtag_UA_1_2", "analytics", "Google LLC"],
  ["_dc_gtm_UA-123-45", "analytics", "Google LLC"],
  ["_dc_gtm_UA-1-2", "analytics", "Google LLC"],
  ["hubspotutk", "analytics", "HubSpot, Inc."],
  ["__hstc", "analytics", "HubSpot, Inc."],
  ["__hssc", "analytics", "HubSpot, Inc."],
  ["__hssrc", "analytics", "HubSpot, Inc."],
  ["_epik", "social", "Pinterest"],
  ["_derived_epik", "social", "Pinterest"],
  ["ajs_anonymous_id", "analytics", "Segment"],
  ["ajs_user_id", "analytics", "Segment"],
  ["_scid", "advertising", "Snap Inc."],
  ["_twclid", "advertising", "X Corp."],
];

const STEP3C_LOGIN_NAMES = [
  "sessionId",
  "sessionID",
  "userSessionId",
  "authToken",
  "accessToken",
  "refreshToken",
  "idToken",
  "userSession",
  "userLogin",
  "loginToken",
  "liveAuth",
];

const STEP3C_NEAR_MISSES = [
  "__gads_x",
  "x__gads",
  "__gpi2",
  "__GADS",
  "__utmx",
  "__utmb2",
  "__utm",
  "_gat_custom",
  "_gat_UA-1",
  "_gat_UA-1-2-3",
  "_gat_UA-a-1",
  "_gat_UA--1",
  "_gat_UA-1-",
  "_gat_gtag_UA_1",
  "_gat_gtag_UA_1_2_3",
  "_gat_gtag_UA_a_1",
  "_gat_gtag_UA__1",
  "_gat_gtag_UA_1_",
  "_dc_gtm_UA-1",
  "_dc_gtm_UA-1-2-3",
  "_dc_gtm_UA-a-1",
  "_dc_gtm_UA--1",
  "_dc_gtm_UA-1-",
  "hubspotutk2",
  "__hstc2",
  "__hssc2",
  "__hssrc2",
  "__hstcx",
  "_epik2",
  "_derived_epik2",
  "_epik_x",
  "ajs_group_id",
  "ajs_anonymous_id2",
  "ajs_user_id2",
  "_ajs_user_id",
  "_scid_x",
  "_Scid",
  "_scidx",
  "_twclid2",
  "_TWCLID",
  "x_twclid",
];

test("step 3c vendor rules match every new tracker name on any host", () => {
  for (const domain of [".example.com", ".unrelated.test"]) {
    for (const [name, category, owner] of STEP3C_TRACKERS) {
      const info = classify(cookie(name, domain));
      assert.equal(info.category, category, `${name}@${domain}`);
      assert.equal(info.source, "vendor", `${name}@${domain}`);
      assert.equal(info.inferred, false, `${name}@${domain}`);
      assert.equal(info.owner, owner, `${name}@${domain}`);
      assert.equal(info.intrusive, CATEGORIES[category].intrusive, `${name}@${domain}`);
      assert.ok(info.desc, `${name}@${domain}`);
    }
  }
});

test("step 3c tracker near misses stay unknown", () => {
  for (const name of STEP3C_NEAR_MISSES) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "unknown", name);
    assert.equal(info.source, "unknown", name);
  }
});

test("step 3c login names are protected as necessary patterns", () => {
  for (const name of STEP3C_LOGIN_NAMES) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    assert.equal(info.inferred, true, name);
    assert.equal(
      info.desc,
      "It may keep you signed in or remember your visit.",
      name
    );
  }
});

test("step 3c login near misses stay unknown and known trackers keep their category", () => {
  for (const name of [
    "list",
    "author",
    "Authority",
    "tokenize",
    "sessionCount",
    "authorName",
    "lastLoginDate",
    "mytoken",
  ]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "unknown", name);
    assert.equal(info.source, "unknown", name);
  }
  for (const name of ["_hjSession_1", "_hjSessionUser_1"]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "analytics", name);
    assert.equal(info.source, "vendor", name);
  }
  for (const [name, category] of STEP3C_TRACKERS) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, category, name);
  }
});

test("step 3c excluded names stay unknown and _pinterest_sess stays protected", () => {
  for (const name of [
    "__gpi_optout",
    "messagesUtk",
    "cto_bundle",
    "_rdt_uuid",
  ]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "unknown", name);
    assert.equal(info.source, "unknown", name);
  }
  for (const domain of [".example.com", ".pinterest.com", ".www.pinterest.com"]) {
    const info = classify(cookie("_pinterest_sess", domain));
    assert.equal(info.category, "necessary", domain);
    assert.equal(info.source, "pattern", domain);
    assert.equal(info.inferred, true, domain);
  }
});

test("step 3c worker deletes __gads and hubspotutk by default", async () => {
  for (const name of ["__gads", "hubspotutk"]) {
    reset();
    const c = cookie(name, ".example.com");
    mock.cookies = [c];
    await fireChanged(c);
    assert.equal(mock.removeAttempts.length, 1, name);
    assert.deepEqual(mock.removed, [name], name);
  }
});

test("step 3c worker keeps login names and _pinterest_sess by default and after a confirmed Refuse of every category", async () => {
  reset();
  for (const name of STEP3C_LOGIN_NAMES) {
    const c = cookie(name, ".example.com");
    mock.cookies.push(c);
    await fireChanged(c);
  }
  assert.equal(mock.removeAttempts.length, 0);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, STEP3C_LOGIN_NAMES.length);

  const categories = [
    "necessary",
    "functional",
    "analytics",
    "advertising",
    "social",
    "unknown",
  ];
  const refuseAll = Object.fromEntries(categories.map((c) => [c, "refuse"]));
  const ackAll = Object.fromEntries(categories.map((c) => [c, true]));
  for (const name of [...STEP3C_LOGIN_NAMES, "_pinterest_sess"]) {
    reset();
    mock.store.policy = { ...refuseAll };
    mock.store.policyAcks = { ...ackAll };
    mock.store.siteChoices = siteChoiceStore("example.com", { ...refuseAll });
    mock.store.siteChoiceAcks = siteChoiceStore("example.com", { ...ackAll });
    const c = cookie(name, ".example.com");
    mock.cookies = [c];
    await fireChanged(c);
    assert.equal(mock.removeAttempts.length, 0, name);
    assert.deepEqual(mock.removed, [], name);
    assert.equal(mock.cookies.length, 1, name);
  }
});

test("step 3c worker keeps excluded names and _pinterest_sess by default", async () => {
  for (const name of [
    "__gpi_optout",
    "messagesUtk",
    "cto_bundle",
    "_rdt_uuid",
    "_pinterest_sess",
  ]) {
    reset();
    const info = classify(cookie(name, ".example.com"));
    if (name === "_pinterest_sess") {
      assert.equal(info.category, "necessary", name);
    } else {
      assert.equal(info.category, "unknown", name);
    }
    const c = cookie(name, ".example.com");
    mock.cookies = [c];
    await fireChanged(c);
    assert.equal(mock.removeAttempts.length, 0, name);
    assert.deepEqual(mock.removed, [], name);
    assert.equal(mock.cookies.length, 1, name);
  }
});

test("step 3c known tracker stays deleted by default with an old acknowledgement and no saved choice", async () => {
  mock.store.policyAcks = { advertising: true };
  mock.store.siteChoiceAcks = siteChoiceStore("example.com", { advertising: true });
  const c = cookie("_gcl_aw", ".example.com");
  mock.cookies = [c];
  await fireChanged(c);
  assert.equal(mock.removeAttempts.length, 1);
  assert.deepEqual(mock.removed, ["_gcl_aw"]);
  assert.equal(mock.cookies.length, 0);
});

test("step 3c review texts match the approved wording", () => {
  const cases = [
    ["__gads", "Google advertising. Google also lists it for security."],
    ["__gpi", "Google advertising. Google also lists it for security."],
    ["__utmb", "Google Analytics (old version) — part of its visitor statistics."],
    ["__utmc", "Google Analytics (old version) — part of its visitor statistics."],
    ["__utmt", "Google Analytics (old version) — part of its visitor statistics."],
    ["__utmv", "Google Analytics (old version) — part of its visitor statistics."],
    ["__utmz", "Google Analytics (old version) — part of its visitor statistics."],
    ["_epik", "Pinterest — remembers that you came from a Pinterest ad."],
    [
      "_derived_epik",
      "Pinterest — recognises you when its other cookies are missing.",
    ],
  ];
  for (const [name, text] of cases) {
    assert.equal(classify(cookie(name, ".example.com")).desc, text, name);
  }
  assert.equal(
    CATEGORIES.social.blurb,
    "From social networks, for example for videos, buttons or ads. They can recognise you on different sites."
  );
});

test("step 3c every new tracker rule rejects x-prefix, x-suffix and swapped-case forms", () => {
  const names = [
    "__gads",
    "__gpi",
    "__utmb",
    "__utmc",
    "__utmt",
    "__utmv",
    "__utmz",
    "_gat_UA-123-1",
    "_gat_gtag_UA_123_1",
    "_dc_gtm_UA-123-1",
    "hubspotutk",
    "__hstc",
    "__hssc",
    "__hssrc",
    "_epik",
    "_derived_epik",
    "ajs_anonymous_id",
    "ajs_user_id",
    "_scid",
    "_twclid",
  ];
  const swapCase = (text) =>
    [...text]
      .map((ch) =>
        ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()
      )
      .join("");
  for (const name of names) {
    for (const wrong of [`x${name}`, `${name}x`, swapCase(name)]) {
      const info = classify(cookie(wrong, ".example.com"));
      assert.equal(info.category, "unknown", `${wrong} (from ${name})`);
      assert.equal(info.source, "unknown", `${wrong} (from ${name})`);
    }
  }
});

test("step 3c more login names are protected and two near misses stay unknown", () => {
  for (const name of [
    "sessKey",
    "authKey",
    "loginKey",
    "v2SessionID",
    "myAppToken",
    "SessionId",
  ]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    assert.equal(info.inferred, true, name);
    assert.equal(
      info.desc,
      "It may keep you signed in or remember your visit.",
      name
    );
  }
  for (const name of ["authKey2", "mysessId", "XAuth"]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "unknown", name);
    assert.equal(info.source, "unknown", name);
  }
});

test("step 3c login rule wins over a vendor rule in classification order", async () => {
  const sourcePath = fileURLToPath(
    new URL("../dist/src/cookie-db.js", import.meta.url)
  );
  const original = fs.readFileSync(sourcePath, "utf8");
  const marker = "const VENDOR_RULES = [";
  assert.equal(original.split(marker).length - 1, 1, "vendor rules marker");
  const patched = original.replace(
    marker,
    `${marker}
  {
    match: (name) => name === "authToken",
    category: "advertising",
    owner: "Test vendor",
    desc: "Test vendor rule for authToken.",
  },`
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-cookie-db-"));
  try {
    const copyPath = path.join(dir, "cookie-db.mjs");
    fs.writeFileSync(copyPath, patched);
    const copied = await import(pathToFileURL(copyPath).href);
    const info = copied.classify(cookie("authToken", ".example.com"));
    assert.equal(info.category, "necessary");
    assert.equal(info.source, "pattern");
    assert.equal(info.desc, "It may keep you signed in or remember your visit.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── Step 3d: more login cookies ─────────────────────────────────────────────
const D3_H32 = "0123456789abcdef0123456789abcdef";
const D3_H31 = D3_H32.slice(0, 31);
const D3_H33 = `${D3_H32}0`;
const D3_H40 = `${D3_H32}01234567`;
const D3_H39 = D3_H40.slice(0, 39);
const D3_H41 = `${D3_H40}0`;
const D3_U32 = D3_H32.toUpperCase();
const D3_U40 = D3_H40.toUpperCase();

const STEP3D_PART_A_NAMES = [
  "next-auth.session-token",
  "authjs.session-token",
  "authjs.session-token.0",
  "authjs.session-token.1",
  "rack.session",
  "koa.sess",
  "koa:sess",
  "express:sess",
  "session.sig",
  "session-id",
  "sb-localhost-auth-token",
  "sb-localhost-auth-token.0",
  "session.auth",
  "auth.session",
  "session:auth",
  "auth:session",
  "session-auth",
  "auth-session",
  ".session",
  "session.",
  ":session",
  "session:",
  "-session",
  "session-",
  "RACK.SESSION",
];

const STEP3D_PART_B_NAMES = [
  ".ASPXAUTH",
  ".AspNetCore.Cookies",
  ".AspNetCore.Identity.Application",
  ".AspNet.Cookies",
  `SESS${D3_H32}`,
  `SSESS${D3_H32}`,
  `remember_web_${D3_H40}`,
  `remember_api-key_${D3_H40}`,
  `remember_Admin_7_${D3_H40}`,
  `wordpress_${D3_H32}`,
  `wordpress_sec_${D3_H32}`,
  `wordpress_rec_${D3_H32}`,
  "KEYCLOAK_IDENTITY",
  "KEYCLOAK_SESSION",
  "KEYCLOAK_REMEMBER_ME",
  "KEYCLOAK_IDENTITY_LEGACY",
  "KEYCLOAK_SESSION_LEGACY",
  "KEYCLOAK_REMEMBER_ME_LEGACY",
  "OCSESSID",
  `PrestaShop-${D3_H32}`,
  "CFID",
  "CFTOKEN",
  "cfid",
  "cftoken",
  "AWSELBAuthSessionCookie",
  "AWSELBAuthSessionCookie-0",
  "AWSELBAuthSessionCookie-12",
  "CognitoIdentityServiceProvider.abc123",
  "CognitoIdentityServiceProvider.eu-west-1_abc.def",
  "auth0.is.authenticated",
  "auth0.mytenant.is.authenticated",
  "auth0.Ab7.is.authenticated",
];

const STEP3D_NEAR_MISSES_BY_RULE = [
  [
    "ASPXAUTH",
    ["x.ASPXAUTH", ".ASPXAUTH2", ".aspxauth", "ASPXAUTH", "xASPXAUTH"],
  ],
  [
    ".AspNetCore.",
    [
      "x.AspNetCore.Cookies",
      ".aspnetcore.Cookies",
      ".AspNetCore",
      ".AspNetCoreX.Cookies",
      "xAspNetCore.Culture",
    ],
  ],
  [
    ".AspNet.",
    [
      "x.AspNet.Cookies",
      ".aspnet.Cookies",
      ".AspNet",
      ".AspNetX.Cookies",
      "xAspNet.Culture",
    ],
  ],
  [
    "Drupal",
    [
      "SESSabc",
      `sess${D3_H32}`,
      `xSESS${D3_H32}`,
      `SESS${D3_H32}x`,
      `SESS${D3_H31}`,
      `SESS${D3_H33}`,
      `sess${D3_H32}`,
      `SESS${D3_U32}`,
      `xSSESS${D3_H32}`,
      `SSESS${D3_H32}x`,
      `SSESS${D3_H31}`,
      `SSESS${D3_H33}`,
      `SESS${D3_H32.slice(0, 31)}g`,
    ],
  ],
  [
    "Laravel",
    [
      "remember_me_x",
      `xremember_web_${D3_H40}`,
      `remember_web_${D3_H40}x`,
      `remember_web_${D3_H39}`,
      `remember_web_${D3_H41}`,
      `REMEMBER_web_${D3_H40}`,
      `remember_web_${D3_U40}`,
      `remember_web_${D3_H40.slice(0, 39)}g`,
    ],
  ],
  [
    "WordPress",
    [
      "wordpress_test_cookie",
      `xwordpress_${D3_H32}`,
      `wordpress_${D3_H32}x`,
      `wordpress_${D3_H31}`,
      `wordpress_${D3_H33}`,
      `Wordpress_${D3_H32}`,
      `wordpress_${D3_U32}`,
      `xwordpress_sec_${D3_H32}`,
      `wordpress_sec_${D3_H32}x`,
      `wordpress_sec_${D3_H31}`,
      `wordpress_sec_${D3_H33}`,
      `wordpress_rec_${D3_H32}x`,
      `wordpress_${D3_H32.slice(0, 31)}g`,
    ],
  ],
  [
    "Keycloak",
    [
      "keycloak_identity",
      "xKEYCLOAK_IDENTITY",
      "KEYCLOAK_IDENTITY_X",
      "KEYCLOAK_IDENTITY_LEGACY_X",
      "xKEYCLOAK_REMEMBER_ME",
      "KEYCLOAK_REMEMBER_ME_X",
      "KEYCLOAK_identity",
    ],
  ],
  [
    "OpenCart",
    ["xOCSESSID", "OCSESSIDx", "ocsessid", "OCSESSID2"],
  ],
  [
    "PrestaShop",
    [
      `xPrestaShop-${D3_H32}`,
      `PrestaShop-${D3_H32}x`,
      `PrestaShop-${D3_H31}`,
      `PrestaShop-${D3_H33}`,
      `prestashop-${D3_H32}`,
      "PrestaShop-x",
      `PrestaShop-${D3_U32}`,
      `PrestaShop-${D3_H32.slice(0, 31)}g`,
    ],
  ],
  [
    "ColdFusion and Lucee",
    [
      "XCFID",
      "xCFID",
      "CFIDX",
      "Cfid",
      "xCFTOKEN",
      "CFTOKENX",
      "Cftoken",
      "CFid",
      "CFtoken",
      "cfidx",
      "cftokenx",
    ],
  ],
  [
    "AWS load balancer",
    [
      "xAWSELBAuthSessionCookie",
      "AWSELBAuthSessionCookieX",
      "AWSELBAuthSessionCookie-x",
      "awselbauthsessioncookie",
      "AWSELBAuthSessionCookie-1-2",
      "AWSELBAuthSessionCookie--1",
    ],
  ],
  [
    "Cognito",
    [
      "xCognitoIdentityServiceProvider.abc123",
      "cognitoIdentityServiceProvider.abc123",
      "CognitoIdentityServiceProvider",
      "CognitoIdentityServiceProviderX.abc123",
    ],
  ],
  [
    "Auth0",
    [
      "xauth0.is.authenticated",
      "auth0.is.authenticatedx",
      "AUTH0.is.authenticated",
      "auth0.my-tenant.is.authenticated",
      "auth0.a.b.is.authenticated",
      "auth0..is.authenticated",
      "auth0xis.authenticated",
      "auth0.isxauthenticated",
      "auth0xAb7.is.authenticated",
      "auth0.Ab7xis.authenticated",
    ],
  ],
  [
    "keep out and other near misses",
    [
      "CAKEPHP",
      "xf_user",
      "bb_sessionhash",
      "frontend",
      "at-main",
      "author-name",
      "tokenizer",
      "residence",
    ],
  ],
];

test("step 3d part A and B names are necessary patterns with the right descriptions", () => {
  for (const name of STEP3D_PART_A_NAMES) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    assert.equal(info.inferred, true, name);
    assert.equal(
      info.desc,
      "It may keep you signed in or remember your visit.",
      name
    );
  }
  for (const name of STEP3D_PART_B_NAMES) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    assert.equal(info.inferred, true, name);
    assert.equal(info.owner, null, name);
    assert.equal(
      info.desc,
      "Set by software this site uses. It may keep you signed in.",
      name
    );
  }
});

test("step 3d security tokens keep their own text", () => {
  for (const name of [
    "XSRF-TOKEN",
    "csrf-token",
    "csrf_token",
    "csrfToken",
    "session-nonce",
  ]) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    assert.equal(info.source, "pattern", name);
    assert.equal(info.desc, "Protects forms, so that another site cannot act in your name.", name);
  }
  const sessionId = classify(cookie("session-id", ".example.com"));
  assert.equal(sessionId.category, "necessary");
  assert.equal(sessionId.source, "pattern");
  assert.equal(sessionId.desc, "It may keep you signed in or remember your visit.");
});

test("step 3d near misses stay unknown for every rule", () => {
  for (const [rule, names] of STEP3D_NEAR_MISSES_BY_RULE) {
    for (const name of names) {
      const info = classify(cookie(name, ".example.com"));
      assert.equal(info.category, "unknown", `${rule}: ${name}`);
      assert.equal(info.source, "unknown", `${rule}: ${name}`);
      assert.equal(info.inferred, false, `${rule}: ${name}`);
    }
  }
});

test("step 3d worker keeps every part A and B name by default and after a confirmed Refuse of every category", async () => {
  const accepted = [...STEP3D_PART_A_NAMES, ...STEP3D_PART_B_NAMES];

  reset();
  for (const name of accepted) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
    const c = cookie(name, ".example.com");
    mock.cookies.push(c);
    await fireChanged(c);
  }
  assert.equal(mock.removeAttempts.length, 0);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, accepted.length);

  const categories = [
    "necessary",
    "functional",
    "analytics",
    "advertising",
    "social",
    "unknown",
  ];
  const refuseAll = Object.fromEntries(categories.map((c) => [c, "refuse"]));
  const ackAll = Object.fromEntries(categories.map((c) => [c, true]));
  for (const name of accepted) {
    reset();
    mock.store.policy = { ...refuseAll };
    mock.store.policyAcks = { ...ackAll };
    mock.store.siteChoices = siteChoiceStore("example.com", { ...refuseAll });
    mock.store.siteChoiceAcks = siteChoiceStore("example.com", { ...ackAll });
    const c = cookie(name, ".example.com");
    mock.cookies = [c];
    await fireChanged(c);
    assert.equal(mock.removeAttempts.length, 0, name);
    assert.deepEqual(mock.removed, [], name);
    assert.equal(mock.cookies.length, 1, name);
  }
});

test("step 3d names protected before stay protected", () => {
  const protectedBefore = [
    "OptanonConsent",
    "OptanonAlertBoxClosed",
    "CookieConsent",
    "usercentrics",
    "didomi_token",
    "euconsent_v2",
    "notice_behavior",
    "cookieyes_consent",
    "__cmpconsent",
    "osano_consentmanager",
    "CookieInformationConsent",
    "consentUUID",
    "cp_consent",
    "__Host-segment_session",
    "__Secure-1PSID",
    "connect.sid",
    "JSESSIONID",
    "ASP.NET_SessionId",
    "MoodleSession",
    "remember_me",
    "woocommerce_items_in_cart",
    "sessionid",
    "PHPSESSID",
    "foo_session",
    "_session",
    "session_foo",
    "foo_sess",
    "sess_foo",
    "foo_sid",
    "sid_foo",
    "foo_auth",
    "auth_foo",
    "foo_token",
    "token_foo",
    "foo_login",
    "login_foo",
    "foo_jwt",
    "jwt_foo",
    "csrftoken",
    "csrf_token",
    "xsrf_token",
    "foo_nonce",
    "nonce",
    "wordpress_logged_in_abc123",
    "_pinterest_sess",
    ...STEP3C_LOGIN_NAMES,
    "sessKey",
    "authKey",
    "loginKey",
    "v2SessionID",
    "myAppToken",
    "SessionId",
  ];
  for (const name of protectedBefore) {
    const info = classify(cookie(name, ".example.com"));
    assert.equal(info.category, "necessary", name);
  }
});

test("step 3d known trackers in the existing tests keep their category", () => {
  const trackers = [
    ...STEP3C_TRACKERS.map(([name, category]) => [name, ".example.com", category]),
    ["_ga", ".example.com", "analytics"],
    ["_gid", ".example.com", "analytics"],
    ["_gat", ".example.com", "analytics"],
    ["__utma", ".example.com", "analytics"],
    ["_gcl_au", ".example.com", "advertising"],
    ["_fbp", ".example.com", "advertising"],
    ["_clck", ".example.com", "analytics"],
    ["_clsk", ".example.com", "analytics"],
    ["MUID", ".example.com", "advertising"],
    ["UserMatchHistory", ".example.com", "advertising"],
    ["AnalyticsSyncHistory", ".example.com", "advertising"],
    ["_ttp", ".example.com", "advertising"],
    ["ttwid", ".example.com", "advertising"],
    ["__qca", ".example.com", "advertising"],
    ["vuid", ".example.com", "analytics"],
    ["_hjid", ".example.com", "analytics"],
    ["VISITOR_INFO1_LIVE", ".example.com", "social"],
    ["guest_id", ".example.com", "social"],
    ["_ga_AB12CD34EF", ".example.com", "analytics"],
    ["_gac_UA-123-45", ".example.com", "advertising"],
    ["_gac_gb_UA-123-45", ".example.com", "advertising"],
    ["_gcl_aw", ".example.com", "advertising"],
    ["_gcl_dc", ".example.com", "advertising"],
    ["_gcl_gb", ".example.com", "advertising"],
    ["_gcl_gf", ".example.com", "advertising"],
    ["_gcl_gs", ".example.com", "advertising"],
    ["_gcl_ha", ".example.com", "advertising"],
    ["_hjSession_1", ".example.com", "analytics"],
    ["_hjSessionUser_12", ".example.com", "analytics"],
    ["_uetsid", ".example.com", "advertising"],
    ["_uetvid", ".example.com", "advertising"],
    ["_uetmsclkid", ".example.com", "advertising"],
    ["_pk_id.1.91db", ".example.com", "analytics"],
    ["_pk_ses.12.abcd", ".example.com", "analytics"],
    ["_pk_ref.7.0f0f", ".example.com", "analytics"],
    ["_pk_cvar.3.ffff", ".example.com", "analytics"],
    ["_pk_hsr.99.1234", ".example.com", "analytics"],
    ["mp_0123456789abcdef0123456789abcdef_mixpanel", ".example.com", "analytics"],
    ["AMP_0123456789", ".example.com", "analytics"],
    ["amplitude_id_0123456789abcdef0123456789abcdef.example.com", ".example.com", "analytics"],
    ["_pin_unauth", ".example.com", "social"],
    ["_pinterest_ct_rt", ".example.com", "social"],
    ["_pinterest_ct_ua", ".example.com", "social"],
    ["li_sugr", ".linkedin.com", "advertising"],
    ["li_fat_id", ".example.com", "advertising"],
  ];
  for (const [name, domain, category] of trackers) {
    const info = classify(cookie(name, domain));
    assert.equal(info.category, category, `${name}@${domain}`);
  }
});

// ── Step 4a1: site keys, cookie keys and covers ─────────────────────────────
test("step 4a1 siteKeys follows the key table and rejects unusable hosts", () => {
  const table = [
    ["www.example.com", ["www.example.com", ".www.example.com", ".example.com"]],
    ["example.com", ["example.com", ".example.com"]],
    [
      "a.b.example.com",
      ["a.b.example.com", ".a.b.example.com", ".b.example.com", ".example.com"],
    ],
    ["me.github.io", ["me.github.io", ".me.github.io", ".github.io"]],
    ["example.com.", ["example.com.", ".example.com."]],
    [
      "xn--bcher-kva.example",
      ["xn--bcher-kva.example", ".xn--bcher-kva.example"],
    ],
    ["localhost", ["localhost"]],
    ["127.0.0.1", ["127.0.0.1"]],
    ["[::1]", ["[::1]"]],
  ];
  for (const [host, keys] of table) {
    assert.deepEqual(storage.siteKeys(host), keys, host);
  }
  for (const bad of [
    "",
    "EXAMPLE.com",
    "a..example.com",
    "example.com:80",
    "127.0.0.1.",
    null,
    undefined,
    42,
  ]) {
    assert.deepEqual(storage.siteKeys(bad), [], JSON.stringify(bad));
  }
});

test("step 4a1 cookieKey handles host-only, shared, missing hostOnly and unusable domains", () => {
  assert.equal(storage.cookieKey(baseCookie("a", "example.com", { hostOnly: true })), "example.com");
  assert.equal(storage.cookieKey(baseCookie("a", ".example.com", { hostOnly: false })), ".example.com");
  assert.equal(storage.cookieKey(baseCookie("a", "example.com", { hostOnly: false })), ".example.com");
  assert.equal(storage.cookieKey(baseCookie("a", ".example.com")), ".example.com");
  assert.equal(storage.cookieKey(baseCookie("a", "example.com")), "example.com");
  assert.equal(
    storage.cookieKey(baseCookie("a", ".example.com.", { hostOnly: false })),
    ".example.com."
  );
  assert.equal(storage.cookieKey(baseCookie("a", "", { hostOnly: true })), null);
  assert.equal(storage.cookieKey(baseCookie("a", "EXAMPLE.com", { hostOnly: true })), null);
  assert.equal(storage.cookieKey(baseCookie("a", "a..example.com", { hostOnly: true })), null);
  assert.equal(storage.cookieKey(baseCookie("a", ".127.0.0.1", { hostOnly: false })), null);
  assert.equal(storage.cookieKey(baseCookie("a", "127.0.0.1", { hostOnly: true })), "127.0.0.1");
  assert.equal(storage.cookieKey(baseCookie("a", ".localhost", { hostOnly: false })), null);
  assert.equal(storage.cookieKey({}) , null);
});

test("step 4a1 covers matches the key rule and agrees with siteKeys for every case", () => {
  const cookieOf = (domain, hostOnly) =>
    baseCookie("c", domain, hostOnly === undefined ? {} : { hostOnly });
  const cases = [
    ["www.example.com", cookieOf("www.example.com", true), true],
    ["www.example.com", cookieOf(".www.example.com", false), true],
    ["www.example.com", cookieOf(".example.com", false), true],
    ["www.example.com", cookieOf("example.com", true), false],
    ["www.example.com", cookieOf(".notexample.com", false), false],
    ["www.example.com", cookieOf(".shop.example.com", false), false],
    ["www.example.com", cookieOf(".example.com", true), false],
    ["example.com", cookieOf("example.com", true), true],
    ["example.com", cookieOf(".example.com", false), true],
    ["example.com", cookieOf(".www.example.com", false), false],
    ["a.b.example.com", cookieOf(".b.example.com", false), true],
    ["a.b.example.com", cookieOf(".a.b.example.com", false), true],
    ["a.b.example.com", cookieOf(".b.example.com", true), false],
    ["me.github.io", cookieOf(".github.io", false), true],
    ["me.github.io", cookieOf(".other.github.io", false), false],
    ["example.com.", cookieOf(".example.com.", false), true],
    ["example.com.", cookieOf(".example.com", false), false],
    ["xn--bcher-kva.example", cookieOf(".xn--bcher-kva.example", false), true],
    ["127.0.0.1", cookieOf("127.0.0.1", true), true],
    ["127.0.0.1", cookieOf(".127.0.0.1", false), false],
    ["[::1]", cookieOf("[::1]", true), true],
    ["[::1]", cookieOf(".[::1]", false), false],
    ["localhost", cookieOf("localhost", true), true],
    ["localhost", cookieOf(".localhost", false), false],
    ["example.com", cookieOf(".notexample.com", false), false],
    ["example.com", cookieOf("example.com", true), true],
  ];
  for (const [host, c, expected] of cases) {
    const label = `${host} vs ${c.domain}/${c.hostOnly}`;
    assert.equal(storage.covers(host, c), expected, label);
    assert.equal(
      storage.covers(host, c),
      storage.siteKeys(host).includes(storage.cookieKey(c)),
      `${label} agrees with siteKeys`
    );
  }
});

// ── Step 4a1: per-key choices, stores, sweeps and worker events ──────────────
test("step 4a1 Refuse on www and Allow on shop keep separate keys", async () => {
  reset();
  await setSitePolicy(place("www.example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  await setSitePolicy(place("shop.example.com"), "analytics", "allow");
  const state = await getState();
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor(".example.com")), "analytics").decision,
    "allow"
  );
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor(".www.example.com")), "analytics").decision,
    "refuse"
  );
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor("www.example.com")), "analytics").decision,
    "refuse"
  );
  const parent = classify(cookie("_ga", ".example.com"));
  const hostOnly = classify(cookie("_ga", "www.example.com"));
  assert.equal(
    storage.decide(state, keyPlace(keyFor(".example.com")), parent).action,
    "keep"
  );
  assert.equal(
    storage.decide(state, keyPlace(keyFor("www.example.com")), hostOnly).action,
    "delete"
  );
  assert.equal(
    storage.decide(state, keyPlace(keyFor(".www.example.com")), hostOnly).action,
    "delete"
  );
});

test("step 4a1 two hosts saving at once keep unrelated choices", async () => {
  reset();
  await Promise.all([
    setSitePolicy(place("www.example.com"), "analytics", "allow"),
    setSitePolicy(place("other.test"), "analytics", "refuse", {
      acknowledge: true,
    }),
  ]);
  const state = await getState();
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor("www.example.com")), "analytics").decision,
    "allow"
  );
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor(".example.com")), "analytics").decision,
    "allow"
  );
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor("other.test")), "analytics").decision,
    "refuse"
  );
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor(".other.test")), "analytics").decision,
    "refuse"
  );
});

test("step 4a1 the same host in two stores stays separate for choices, acks, events and sweeps", async () => {
  reset();
  await setSitePolicy({ storeId: "0", host: "example.com" }, "analytics", "refuse", {
    acknowledge: true,
  });
  await setSitePolicy({ storeId: "1", host: "example.com" }, "analytics", "allow");
  let state = await getState();
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor("example.com"), "0"), "analytics").decision,
    "refuse"
  );
  assert.equal(
    storage.choiceFor(state, keyPlace(keyFor("example.com"), "1"), "analytics").decision,
    "allow"
  );
  assert.equal(state.siteChoiceAcks["0"][".example.com"].analytics, true);
  assert.equal(state.siteChoiceAcks["1"], undefined);

  const event0 = cookie("_ga", ".example.com", { storeId: "0" });
  const event1 = cookie("_ga", ".example.com", { storeId: "1" });
  mock.cookies = [event0, event1];
  await fireChanged(event1);
  assert.deepEqual(mock.removed, []);
  await fireChanged(event0);
  assert.deepEqual(mock.removed, ["_ga"]);

  reset();
  await setSitePolicy({ storeId: "0", host: "example.com" }, "analytics", "refuse", {
    acknowledge: true,
  });
  await setSitePolicy({ storeId: "1", host: "example.com" }, "analytics", "allow");
  mock.cookies = [
    cookie("_ga", ".example.com", { storeId: "0" }),
    cookie("_ga", ".example.com", { storeId: "1" }),
  ];
  mock.getAllImpl = () => mock.cookies.slice();
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.equal(mock.cookies.length, 1);
  assert.equal(mock.cookies[0].storeId, "1");
});

test("step 4a1 acknowledgement on only some keys still warns", async () => {
  reset();
  mock.store.siteChoices = siteChoiceStore("www.example.com", {
    analytics: "refuse",
  });
  mock.store.siteChoiceAcks = {
    "0": {
      "www.example.com": { analytics: true },
      ".www.example.com": { analytics: true },
    },
  };
  let res = await setSitePolicy(place("www.example.com"), "analytics", "refuse");
  assert.equal(res.ok, false);
  assert.equal(res.needsWarning, true);
  assert.equal(mock.setCalls.length, 0);

  mock.store.siteChoiceAcks["0"][".example.com"] = { analytics: true };
  res = await setSitePolicy(place("www.example.com"), "analytics", "refuse");
  assert.equal(res.ok, true);
  assert.notEqual(res.needsWarning, true);

  reset();
  res = await setSitePolicy(place("www.example.com"), "unknown", "refuse", {
    acknowledge: true,
  });
  assert.equal(res.ok, true);
  const state = await getState();
  for (const key of storage.siteKeys("www.example.com")) {
    assert.equal(
      storage.choiceFor(state, keyPlace(key), "unknown").decision,
      "refuse",
      key
    );
    assert.equal(state.siteChoiceAcks["0"][key].unknown, true, key);
  }
});

test("step 4a1 old sites and siteAcks have no effect", async () => {
  reset();
  mock.store.sites = { "example.com": { analytics: "allow" } };
  mock.store.siteAcks = { "example.com": { analytics: true } };
  const state = await getState();
  assert.deepEqual(state.siteChoices, {});
  assert.deepEqual(state.siteChoiceAcks, {});
  const choice = storage.choiceFor(state, keyPlace(keyFor(".example.com")), "analytics");
  assert.equal(choice.origin, "default");
  assert.equal(choice.decision, "refuse");
  const unknown = storage.decide(state, keyPlace(keyFor(".example.com")), {
    category: "analytics",
    source: "unknown",
  });
  assert.equal(unknown.action, "keep");
  assert.equal(unknown.reason, "unidentified");
});

test("step 4a1 hosts constructor and __proto__ are safe", async () => {
  for (const name of ["constructor", "__proto__"]) {
    reset();
    const res = await setSitePolicy(place(name), "analytics", "allow");
    assert.equal(res.ok, true, name);
    let state = await getState();
    assert.equal(
      decisionFor(state, keyPlace(keyFor(name)), "analytics"),
      "allow",
      name
    );
    assert.equal(
      decisionFor(state, keyPlace(keyFor(name)), "toString"),
      undefined,
      `${name}: no inherited category`
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(mock.store.siteChoices["0"], name),
      true,
      `${name}: own site key`
    );
    await clearSitePolicy(place(name));
    state = await getState();
    assert.equal(
      decisionFor(state, keyPlace(keyFor(name)), "analytics"),
      "refuse",
      name
    );
  }
});

test("step 4a1 decide and choiceFor with a null key keep unknown-site", async () => {
  reset();
  await setSitePolicy(place("example.com"), "analytics", "allow");
  const state = await getState();
  const info = classify(cookie("_ga", ".example.com"));
  const result = storage.decide(state, keyPlace(null), info);
  assert.equal(result.action, "keep");
  assert.equal(result.reason, "unknown-site");
  assert.equal(storage.decide(state, null, info).reason, "unknown-site");
  const choice = storage.choiceFor(state, keyPlace(null), "analytics");
  assert.equal(choice.origin, "default");
});

test("step 4a1 an invalid place writes nothing and returns invalid-site", async () => {
  reset();
  const bads = [
    null,
    {},
    { storeId: "", host: "example.com" },
    { storeId: "0", host: "" },
    { storeId: "0", host: "EXAMPLE.com" },
    { storeId: "0", host: "a..example.com" },
    { storeId: "0", host: "example.com:80" },
  ];
  for (const bad of bads) {
    const res = await setSitePolicy(bad, "analytics", "allow");
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(res.error, "invalid-site", JSON.stringify(bad));
    const cleared = await clearSitePolicy(bad);
    assert.equal(cleared.ok, false, JSON.stringify(bad));
    assert.equal(cleared.error, "invalid-site", JSON.stringify(bad));
  }
  assert.equal(mock.setCalls.length, 0);

  for (const storeId of [1]) {
    reset();
    await setSitePolicy(
      { storeId: "1", host: "example.com" },
      "analytics",
      "allow"
    );
    const beforeChoices = JSON.stringify(mock.store.siteChoices);
    const beforeAcks = JSON.stringify(mock.store.siteChoiceAcks);
    mock.setCalls.length = 0;
    const bad = { storeId, host: "example.com" };
    const res = await setSitePolicy(bad, "analytics", "refuse", {
      acknowledge: true,
    });
    assert.equal(res.ok, false, "numeric store save");
    assert.equal(res.error, "invalid-site", "numeric store save error");
    const cleared = await clearSitePolicy(bad);
    assert.equal(cleared.ok, false, "numeric store clear");
    assert.equal(cleared.error, "invalid-site", "numeric store clear error");
    assert.equal(mock.setCalls.length, 0, "numeric store writes nothing");
    assert.equal(JSON.stringify(mock.store.siteChoices), beforeChoices);
    assert.equal(JSON.stringify(mock.store.siteChoiceAcks), beforeAcks);
    for (const keys of mock.storageGetCalls) {
      const list = Array.isArray(keys) ? keys : [keys];
      assert.equal(list.includes("sites"), false, JSON.stringify(keys));
      assert.equal(list.includes("siteAcks"), false, JSON.stringify(keys));
    }
  }

  reset();
  await setSitePolicy(place("example.com"), "analytics", "allow");
  await clearSitePolicy(place("example.com"));
  assert.equal(mock.storageGetCalls.length, 2);
  for (const keys of mock.storageGetCalls) {
    const list = Array.isArray(keys) ? keys : [keys];
    assert.equal(list.includes("sites"), false, "save or clear read sites");
    assert.equal(list.includes("siteAcks"), false, "save or clear read siteAcks");
  }
});

test("step 4a1 sweep answers zero and reads no cookies for allowed, default or invalid sites", async () => {
  reset();
  let reads = 0;
  mock.getAllImpl = () => {
    reads++;
    return [];
  };
  await setSitePolicy(place("example.com"), "analytics", "allow");
  let res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.equal(reads, 0);
  assert.equal(mock.setCalls.length, 1);

  reset();
  reads = 0;
  mock.getAllImpl = () => {
    reads++;
    return [];
  };
  res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.equal(reads, 0);

  reset();
  reads = 0;
  mock.getAllImpl = () => {
    reads++;
    return [];
  };
  for (const msg of [
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      storeId: "",
      host: "example.com",
      category: "analytics",
    },
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      storeId: "0",
      host: "",
      category: "analytics",
    },
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      storeId: "0",
      host: "bad..host",
      category: "analytics",
    },
  ]) {
    res = await sendSweep(msg);
    assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 }, JSON.stringify(msg));
    assert.equal(reads, 0, JSON.stringify(msg));
    assert.equal(mock.getAllCookieStoresCalls.length, 0, JSON.stringify(msg));
    assert.equal(mock.tabsGetCalls.length, 0, JSON.stringify(msg));
    assert.equal(mock.storageGetCalls.length, 0, JSON.stringify(msg));
    assert.equal(mock.cookieGetAllCalls.length, 0, JSON.stringify(msg));
  }
});

test("step 4a1 sweep leaves a sibling host-only cookie and ignores forged key lists", async () => {
  reset();
  await setSitePolicy(place("www.example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".www.example.com"),
    cookie("_gid", "shop.example.com", { hostOnly: true }),
    cookie("_ga", ".shop.example.com"),
    cookie("_ga", ".example.com"),
  ];
  const res = await sendSweep(
    sweepMsg("www.example.com", "analytics", {
      keys: ["shop.example.com"],
      key: "shop.example.com",
    })
  );
  assert.deepEqual(res, { removed: 2, kept: 0, failed: 0 });
  const left = mock.cookies.map((c) => `${c.name}@${c.domain}`).sort();
  assert.deepEqual(left, ["_ga@.shop.example.com", "_gid@shop.example.com"]);
});

test("step 4a1 a default refusal never deletes anything in a sweep", async () => {
  reset();
  mock.store.siteChoices = {
    "0": { "example.com": { analytics: "refuse" } },
  };
  mock.store.siteChoiceAcks = {
    "0": { "example.com": { analytics: true } },
  };
  mock.cookies = [cookie("_ga", ".example.com")];
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 0, kept: 1, failed: 0 });
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);
});

test("step 4a1 sweep stops when the host's own key is no longer refused", async () => {
  reset();
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("_gid", ".example.com"),
  ];
  let removals = 0;
  mock.removeImpl = async (details) => {
    removals++;
    mock.store.siteChoices = {
      "0": {
        ...mock.store.siteChoices["0"],
        "example.com": { analytics: "allow" },
      },
    };
    const host = new URL(details.url).hostname;
    const index = mock.cookies.findIndex(
      (c) => c.name === details.name && c.domain.replace(/^\./, "") === host
    );
    if (index !== -1) mock.cookies.splice(index, 1);
    return { name: details.name, url: details.url, storeId: details.storeId };
  };
  const res = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.equal(removals, 1);
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.equal(mock.cookies.length, 1);
});

// ── Step 4a1 · Fix round 1: groups A and B ──────────────────────────────────
test("step 4a1 round 1 group A final-dot keys and covers stay separate", async () => {
  const table = [
    [
      "www.example.com.",
      ["www.example.com.", ".www.example.com.", ".example.com."],
    ],
    [
      "a.b.example.com.",
      [
        "a.b.example.com.",
        ".a.b.example.com.",
        ".b.example.com.",
        ".example.com.",
      ],
    ],
    ["example.com.", ["example.com.", ".example.com."]],
    ["localhost.", ["localhost."]],
  ];
  for (const [host, keys] of table) {
    assert.deepEqual(storage.siteKeys(host), keys, host);
  }
  for (const key of storage.siteKeys("www.example.com.")) {
    assert.equal(key.endsWith("."), true, key);
  }
  const sharedDot = baseCookie("_clsk", ".example.com.", {
    hostOnly: false,
    storeId: "0",
  });
  const sharedNoDot = baseCookie("_clsk", ".example.com", {
    hostOnly: false,
    storeId: "0",
  });
  assert.equal(storage.covers("www.example.com.", sharedDot), true);
  assert.equal(storage.covers("www.example.com.", sharedNoDot), false);
  assert.equal(storage.covers("www.example.com", sharedDot), false);
  assert.equal(storage.covers("www.example.com", sharedNoDot), true);

  reset();
  await setSitePolicy(
    place("www.example.com."),
    "analytics",
    "allow"
  );
  const allowed = cookie("_clsk", ".example.com.", {
    hostOnly: false,
    storeId: "0",
  });
  mock.cookies = [allowed];
  await fireChanged(allowed);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.cookies.length, 1);

  reset();
  await setSitePolicy(
    place("www.example.com."),
    "analytics",
    "refuse",
    { acknowledge: true }
  );
  mock.cookies = [
    cookie("_clsk", ".example.com.", {
      hostOnly: false,
      storeId: "0",
    }),
  ];
  const res = await sendSweep(sweepMsg("www.example.com.", "analytics"));
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, ["_clsk"]);
  assert.equal(mock.cookies.length, 0);
});

test("step 4a1 round 1 group B arrays are never valid maps", async () => {
  const validChoices = {
    "0": {
      "example.com": { unknown: "refuse" },
      ".example.com": { unknown: "refuse" },
    },
  };
  const validAcks = {
    "0": {
      "example.com": { unknown: true },
      ".example.com": { unknown: true },
    },
  };
  const arrayChoices = () => [
    {
      "example.com": { unknown: "refuse" },
      ".example.com": { unknown: "refuse" },
    },
  ];
  const arrayAcks = () => [
    {
      "example.com": { unknown: true },
      ".example.com": { unknown: true },
    },
  ];
  const variants = [
    [
      "acks array",
      () => {
        mock.store.siteChoices = validChoices;
        mock.store.siteChoiceAcks = arrayAcks();
      },
    ],
    [
      "choices array",
      () => {
        mock.store.siteChoices = arrayChoices();
        mock.store.siteChoiceAcks = validAcks;
      },
    ],
    [
      "both arrays",
      () => {
        mock.store.siteChoices = arrayChoices();
        mock.store.siteChoiceAcks = arrayAcks();
      },
    ],
  ];
  for (const [label, setup] of variants) {
    reset();
    setup();
    const state = await getState();
    const choicesAreArray = label === "choices array" || label === "both arrays";
    const acksAreArray = label === "acks array" || label === "both arrays";
    assert.deepEqual(
      state.siteChoices,
      choicesAreArray ? {} : validChoices,
      `${label}: choices read from non-arrays only`
    );
    assert.deepEqual(
      state.siteChoiceAcks,
      acksAreArray ? {} : validAcks,
      `${label}: acks read from non-arrays only`
    );

    const eventCookie = cookie("madeUpName", ".example.com", {
      hostOnly: false,
      storeId: "0",
    });
    mock.cookies = [eventCookie];
    await fireChanged(eventCookie);
    assert.deepEqual(mock.removed, [], `${label}: event keeps unidentified`);
    assert.equal(mock.cookies.length, 1, `${label}: event cookie stays`);

    mock.cookies = [
      cookie("madeUpName", ".example.com", {
        hostOnly: false,
        storeId: "0",
      }),
    ];
    const res = await sendSweep(sweepMsg("example.com", "unknown"));
    assert.equal(res.removed, 0, `${label}: sweep removes none`);
    assert.deepEqual(mock.removed, [], `${label}: sweep keeps unidentified`);
    assert.equal(mock.cookies.length, 1, `${label}: sweep cookie stays`);

    const beforeSets = mock.setCalls.length;
    const refused = await setSitePolicy(place("example.com"), "unknown", "refuse");
    assert.equal(refused.ok, false, `${label}: Refuse needs warning`);
    assert.equal(refused.needsWarning, true, `${label}: Refuse asks warning`);
    assert.equal(mock.setCalls.length, beforeSets, `${label}: no write`);
  }
});

// ── Step 4a1 · Fix round 1: groups C to H ───────────────────────────────────
test("step 4a1 round 1 group C covers respects dot boundaries and ignores path", () => {
  const make = (domain, extra = {}) =>
    baseCookie("c", domain, { hostOnly: false, ...extra });
  assert.equal(storage.covers("example.com", make(".notexample.com")), false);
  assert.equal(storage.covers("notexample.com", make(".example.com")), false);
  assert.equal(
    storage.covers("www.example.com", make(".example.com", { path: "/shop/cart" })),
    true
  );
  assert.equal(
    storage.covers(
      "www.example.com",
      baseCookie("_ga", "www.example.com", {
        hostOnly: true,
        path: "/shop/cart",
      })
    ),
    true
  );
});

test("step 4a1 round 1 group D two stores keep unrelated data and save at once", async () => {
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const wwwKeys = storage.siteKeys("www.example.com");
  const www = (storeId = "0") => ({ storeId, host: "www.example.com" });
  const shop = (storeId = "0") => ({ storeId, host: "shop.example.com" });

  for (const order of ["allow", "refuse", "clear"]) {
    reset();
    await setSitePolicy(www("0"), "analytics", "refuse", { acknowledge: true });
    await setSitePolicy(www("0"), "unknown", "refuse", { acknowledge: true });
    await setSitePolicy(www("1"), "analytics", "allow");
    await setSitePolicy(www("1"), "advertising", "refuse", {
      acknowledge: true,
    });
    await setSitePolicy(shop("0"), "analytics", "allow");
    assert.equal(
      mock.store.siteChoiceAcks["1"][".example.com"].advertising,
      true,
      "store 1 flag stays after Allow on shop"
    );
    await setSitePolicy(shop("1"), "social", "refuse", { acknowledge: true });
    await setSitePolicy(shop("0"), "social", "refuse", { acknowledge: true });
    await setSitePolicy(shop("1"), "unknown", "allow");
    assert.equal(
      mock.store.siteChoiceAcks["1"][".example.com"].social,
      true,
      "store 1 flag is present before the snapshot"
    );

    const beforeChoices = clone(mock.store.siteChoices);
    const beforeAcks = clone(mock.store.siteChoiceAcks);
    const expectedChoices = clone(beforeChoices);
    const expectedAcks = clone(beforeAcks);

    if (order === "allow") {
      for (const key of wwwKeys) {
        expectedChoices["0"][key].analytics = "allow";
        delete expectedAcks["0"][key].analytics;
      }
      const res = await setSitePolicy(www("0"), "analytics", "allow");
      assert.equal(res.ok, true);
    } else if (order === "refuse") {
      for (const key of wwwKeys) {
        expectedChoices["0"][key].advertising = "refuse";
        expectedAcks["0"][key].advertising = true;
      }
      const res = await setSitePolicy(www("0"), "advertising", "refuse", {
        acknowledge: true,
      });
      assert.equal(res.ok, true);
    } else {
      for (const key of wwwKeys) {
        delete expectedChoices["0"][key];
        delete expectedAcks["0"][key];
      }
      const res = await clearSitePolicy(www("0"));
      assert.equal(res.ok, true);
    }

    assert.deepEqual(mock.store.siteChoices, expectedChoices, `${order}: choices`);
    assert.deepEqual(
      mock.store.siteChoiceAcks,
      expectedAcks,
      `${order}: acks`
    );
  }

  for (const sequence of ["www-then-shop", "shop-then-www"]) {
    reset();
    const ops = {
      www: () => setSitePolicy(www("0"), "analytics", "allow"),
      shop: () =>
        setSitePolicy(shop("0"), "analytics", "refuse", {
          acknowledge: true,
        }),
    };
    if (sequence === "www-then-shop") {
      await Promise.all([ops.www(), ops.shop()]);
    } else {
      await Promise.all([ops.shop(), ops.www()]);
    }
    const state = await getState();
    const last = sequence === "www-then-shop" ? "refuse" : "allow";
    for (const key of wwwKeys) {
      const expected = key === ".example.com" ? last : "allow";
      assert.equal(
        decisionFor(state, keyPlace(key), "analytics"),
        expected,
        `${sequence}: www ${key}`
      );
    }
    for (const key of storage.siteKeys("shop.example.com")) {
      const expected = key === ".example.com" ? last : "refuse";
      assert.equal(
        decisionFor(state, keyPlace(key), "analytics"),
        expected,
        `${sequence}: shop ${key}`
      );
    }
    assert.equal(
      decisionFor(state, keyPlace(".example.com"), "analytics"),
      last,
      `${sequence}: shared key has last choice`
    );
    assert.equal(
      state.siteChoiceAcks["0"][".example.com"]?.analytics,
      sequence === "www-then-shop" ? true : undefined,
      `${sequence}: shared ack matches last write`
    );
  }
});

test("step 4a1 round 1 group E partial and inherited acknowledgements warn and keep", async () => {
  const keys = storage.siteKeys("www.example.com");
  const categories = ["unknown", "social"];
  const probes = [
    { name: "madeUpName", category: "unknown" },
    { name: "guest_id", category: "social" },
  ];
  const all = (fn) =>
    Object.fromEntries(keys.map((key) => [key, fn(key)]));
  const flags = () => ({ unknown: true, social: true });
  const choices = (decide) =>
    all((key) => ({ unknown: decide(key), social: decide(key) }));
  const acks = (acked) => all((key) => (acked(key) ? flags() : {}));
  const cookieOnKey = (name, key, storeId = "0") =>
    cookie(name, key, {
      hostOnly: !key.startsWith("."),
      storeId,
    });

  async function expectWarnsAndKeeps(label, setup, probeKey, storeId = "0") {
    reset();
    setup();
    for (const category of categories) {
      const refused = await setSitePolicy(
        place("www.example.com", storeId),
        category,
        "refuse"
      );
      assert.equal(refused.ok, false, `${label}: ${category} warns`);
      assert.equal(refused.needsWarning, true, `${label}: ${category} needs warning`);
    }
    assert.equal(mock.setCalls.length, 0, `${label}: Refuse writes nothing`);
    for (const { name, category } of probes) {
      const eventCookie = cookieOnKey(name, probeKey, storeId);
      mock.cookies = [eventCookie];
      await fireChanged(eventCookie);
      assert.deepEqual(mock.removed, [], `${label}: event keeps ${name}`);
      assert.equal(mock.cookies.length, 1, `${label}: event cookie stays`);

      mock.cookies = [cookieOnKey(name, probeKey, storeId)];
      mock.removed = [];
      mock.removeAttempts = [];
      const res = await sendSweep(
        sweepMsg("www.example.com", category, { storeId })
      );
      assert.equal(res.removed, 0, `${label}: sweep removes no ${name}`);
      assert.deepEqual(mock.removed, [], `${label}: sweep keeps ${name}`);
      assert.equal(mock.cookies.length, 1, `${label}: sweep cookie stays`);
    }
  }

  await expectWarnsAndKeeps(
    "flag only in another store",
    () => {
      mock.store.siteChoices = { "0": choices(() => "refuse") };
      mock.store.siteChoiceAcks = { "1": acks(() => true) };
    },
    ".example.com"
  );

  await expectWarnsAndKeeps(
    "flag missing in the other store",
    () => {
      mock.store.siteChoices = {
        "0": choices(() => "refuse"),
        "1": choices(() => "refuse"),
      };
      mock.store.siteChoiceAcks = { "0": acks(() => true) };
    },
    ".example.com",
    "1"
  );

  for (const missing of keys) {
    await expectWarnsAndKeeps(
      `flag missing for ${missing}`,
      () => {
        mock.store.siteChoices = { "0": choices(() => "refuse") };
        mock.store.siteChoiceAcks = {
          "0": acks((key) => key !== missing),
        };
      },
      missing
    );
  }

  await expectWarnsAndKeeps(
    "one key Allow with a leftover flag",
    () => {
      const allowedKey = ".example.com";
      mock.store.siteChoices = {
        "0": choices((key) => (key === allowedKey ? "allow" : "refuse")),
      };
      mock.store.siteChoiceAcks = { "0": acks(() => true) };
    },
    ".example.com"
  );

  await expectWarnsAndKeeps(
    "inherited choices at key level",
    () => {
      const store = Object.create(choices(() => "refuse"));
      mock.store.siteChoices = { "0": store };
      mock.store.siteChoiceAcks = { "0": acks(() => true) };
    },
    ".example.com"
  );

  await expectWarnsAndKeeps(
    "inherited choices at category level",
    () => {
      const store = Object.fromEntries(
        keys.map((key) => [
          key,
          Object.create({ unknown: "refuse", social: "refuse" }),
        ])
      );
      mock.store.siteChoices = { "0": store };
      mock.store.siteChoiceAcks = { "0": acks(() => true) };
    },
    ".example.com"
  );

  await expectWarnsAndKeeps(
    "inherited flags at key level",
    () => {
      mock.store.siteChoices = { "0": choices(() => "refuse") };
      mock.store.siteChoiceAcks = { "0": Object.create(acks(() => true)) };
    },
    ".example.com"
  );

  await expectWarnsAndKeeps(
    "inherited flags at category level",
    () => {
      const ackStore = Object.fromEntries(
        keys.map((key) => [
          key,
          Object.create({ unknown: true, social: true }),
        ])
      );
      mock.store.siteChoices = { "0": choices(() => "refuse") };
      mock.store.siteChoiceAcks = { "0": ackStore };
    },
    ".example.com"
  );
});

test("step 4a1 round 1 group F events use cookie store and cookie key", async () => {
  reset();
  await setSitePolicy({ storeId: "1", host: "example.com" }, "analytics", "refuse", {
    acknowledge: true,
  });
  await setSitePolicy({ storeId: "0", host: "example.com" }, "analytics", "allow");
  const inStore1 = cookie("_ga", ".example.com", { storeId: "1" });
  const inStore0 = cookie("_ga", ".example.com", { storeId: "0" });
  mock.cookies = [inStore1, inStore0];
  await fireChanged(inStore1);
  assert.deepEqual(mock.removed, ["_ga"]);
  assert.equal(mock.removeAttempts.length, 1);
  assert.equal(mock.removeAttempts[0].storeId, "1");
  assert.equal(mock.cookies.length, 1);
  assert.equal(mock.cookies[0].storeId, "0");
  await fireChanged(inStore0);
  assert.equal(mock.removeAttempts.length, 1);
  assert.equal(mock.cookies.length, 1);
  assert.equal(mock.cookies[0].storeId, "0");

  reset();
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const noStore = cookie("_ga", ".example.com", { storeId: undefined });
  mock.cookies = [noStore];
  await fireChanged(noStore);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.removeAttempts.length, 0);
  assert.equal(mock.cookies.length, 1);

  const hostOnlyKey = "www.example.com";
  const sharedKey = ".www.example.com";
  const directions = [
    {
      label: "host-only allowed, shared refused",
      allowedKey: hostOnlyKey,
      refusedKey: sharedKey,
      stay: [
        cookie("_ga", hostOnlyKey, { hostOnly: true, storeId: "0" }),
      ],
      remove: [
        cookie("_gid", ".www.example.com", {
          hostOnly: false,
          storeId: "0",
        }),
        cookie("_gid", "www.example.com", {
          hostOnly: false,
          storeId: "0",
        }),
      ],
    },
    {
      label: "shared allowed, host-only refused",
      allowedKey: sharedKey,
      refusedKey: hostOnlyKey,
      stay: [
        cookie("_gid", ".www.example.com", {
          hostOnly: false,
          storeId: "0",
        }),
        cookie("_gid", "www.example.com", {
          hostOnly: false,
          storeId: "0",
        }),
      ],
      remove: [
        cookie("_ga", hostOnlyKey, { hostOnly: true, storeId: "0" }),
      ],
    },
  ];
  for (const direction of directions) {
    reset();
    mock.store.siteChoices = {
      "0": {
        [hostOnlyKey]: {
          analytics:
            direction.allowedKey === hostOnlyKey ? "allow" : "refuse",
        },
        [sharedKey]: {
          analytics: direction.allowedKey === sharedKey ? "allow" : "refuse",
        },
      },
    };
    mock.store.siteChoiceAcks = {
      "0": { [direction.refusedKey]: { analytics: true } },
    };
    for (const allowed of direction.stay) {
      mock.cookies = [allowed];
      mock.removed = [];
      mock.removeAttempts = [];
      await fireChanged(allowed);
      assert.deepEqual(mock.removeAttempts, [], `${direction.label}: allowed stays`);
      assert.equal(mock.cookies.length, 1, `${direction.label}: allowed cookie stays`);
    }
    for (const refused of direction.remove) {
      mock.cookies = [refused];
      mock.removed = [];
      mock.removeAttempts = [];
      await fireChanged(refused);
      assert.deepEqual(mock.removed, [refused.name], `${direction.label}: refused removed`);
      assert.equal(mock.removeAttempts.length, 1, `${direction.label}: one removal`);
      assert.equal(mock.removeAttempts[0].storeId, "0");
      assert.equal(mock.cookies.length, 0, `${direction.label}: refused cookie gone`);
    }
  }

  reset();
  mock.store.siteChoices = {
    "0": {
      "www.example.com": { analytics: "refuse" },
      ".www.example.com": { analytics: "allow" },
    },
  };
  mock.store.siteChoiceAcks = {
    "0": { "www.example.com": { analytics: true } },
  };
  const undottedShared = cookie("_gid", "www.example.com", {
    hostOnly: false,
    storeId: "0",
  });
  mock.cookies = [undottedShared];
  await fireChanged(undottedShared);
  assert.deepEqual(mock.removed, [], "undotted shared stays");
  assert.equal(mock.removeAttempts.length, 0);
  mock.cookies = [undottedShared];
  mock.removeAttempts = [];
  const sweepRes = await sendSweep(
    sweepMsg("www.example.com", "analytics")
  );
  assert.deepEqual(sweepRes, { removed: 0, kept: 1, failed: 0 });
  assert.equal(mock.removeAttempts.length, 0, "undotted shared sweep keeps");
  assert.equal(mock.cookies.length, 1);
});

test("step 4a1 round 1 group G sweep input checks store and old storage keys", async () => {
  reset();
  await setGlobalPolicy("analytics", "refuse", { acknowledge: true });
  await setSitePolicy({ storeId: "1", host: "example.com" }, "analytics", "refuse", {
    acknowledge: true,
  });
  assert.ok(mock.store.siteChoices["1"], "store 1 choices saved");
  mock.cookies = [cookie("_ga", ".example.com", { storeId: "0" })];
  const invalid = [
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      storeId: 0,
      host: "example.com",
      category: "analytics",
    },
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      storeId: 1,
      host: "example.com",
      category: "analytics",
    },
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      host: "example.com",
      category: "analytics",
    },
    {
      type: "sweep",
      tabId: 1,
      scheme: "https",
      storeId: "0",
      host: "WWW.EXAMPLE.COM",
      category: "analytics",
    },
  ];
  mock.getAllCookieStoresCalls.length = 0;
  mock.tabsGetCalls.length = 0;
  mock.storageGetCalls.length = 0;
  mock.cookieGetAllCalls.length = 0;
  mock.removeAttempts.length = 0;
  for (const msg of invalid) {
    const res = await sendSweep(msg);
    assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 }, JSON.stringify(msg));
    assert.equal(mock.getAllCookieStoresCalls.length, 0, JSON.stringify(msg));
    assert.equal(mock.tabsGetCalls.length, 0, JSON.stringify(msg));
    assert.equal(mock.storageGetCalls.length, 0, JSON.stringify(msg));
    assert.equal(mock.cookieGetAllCalls.length, 0, JSON.stringify(msg));
    assert.deepEqual(mock.removeAttempts, [], JSON.stringify(msg));
  }
  assert.deepEqual(mock.removed, []);

  const valid = await sendSweep(sweepMsg("example.com", "analytics"));
  assert.deepEqual(valid, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
    {
      url: "https://example.com/",
      name: "_ga",
      storeId: "0",
    },
    { storeId: "0", partitionKey: {} },
  ]);
  for (const keys of mock.storageGetCalls) {
    const list = Array.isArray(keys) ? keys : [keys];
    assert.equal(list.includes("sites"), false, JSON.stringify(keys));
    assert.equal(list.includes("siteAcks"), false, JSON.stringify(keys));
  }

  reset();
  await getState();
  assert.deepEqual(mock.storageGetCalls, [
    ["policy", "siteChoices", "siteChoiceAcks", "policyAcks", "autoReject"],
  ]);
  assert.equal(mock.storageGetCalls[0].includes("sites"), false);
  assert.equal(mock.storageGetCalls[0].includes("siteAcks"), false);
});

test("step 4a1 round 1 group H sweep keeps shared cookie after mid-sweep shared-key change", async () => {
  const sharedKey = ".example.com";
  const scenarios = [
    {
      label: "shared key to Allow",
      category: "analytics",
      names: ["_ga", "_gid", "_clsk"],
      change: () => {
        const store = { ...mock.store.siteChoices["0"] };
        store[sharedKey] = { ...store[sharedKey], analytics: "allow" };
        mock.store.siteChoices = { ...mock.store.siteChoices, "0": store };
      },
    },
    {
      label: "shared key back to default",
      category: "analytics",
      names: ["_ga", "_gid", "_clsk"],
      change: () => {
        const store = { ...mock.store.siteChoices["0"] };
        delete store[sharedKey];
        mock.store.siteChoices = { ...mock.store.siteChoices, "0": store };
      },
    },
    {
      label: "shared key without its acknowledgement",
      category: "unknown",
      names: ["madeUpOne", "madeUpTwo", "madeUpThree"],
      change: () => {
        const acks = { ...mock.store.siteChoiceAcks["0"] };
        acks[sharedKey] = { ...acks[sharedKey] };
        delete acks[sharedKey].unknown;
        mock.store.siteChoiceAcks = {
          ...mock.store.siteChoiceAcks,
          "0": acks,
        };
      },
    },
    {
      label: "undotted shared cookie after shared-key Allow",
      category: "analytics",
      names: ["_ga", "_gid", "_clsk"],
      undottedShared: true,
      change: () => {
        const store = { ...mock.store.siteChoices["0"] };
        store[sharedKey] = { ...store[sharedKey], analytics: "allow" };
        mock.store.siteChoices = { ...mock.store.siteChoices, "0": store };
      },
    },
  ];
  for (const { label, category, names, change, undottedShared } of scenarios) {
    reset();
    await setSitePolicy(place("example.com"), category, "refuse", {
      acknowledge: true,
    });
    const [firstName, sharedName, thirdName] = names;
    mock.cookies = [
      cookie(firstName, "example.com", { hostOnly: true, storeId: "0" }),
      cookie(sharedName, undottedShared ? "example.com" : ".example.com", {
        hostOnly: false,
        storeId: "0",
      }),
      cookie(thirdName, "example.com", { hostOnly: true, storeId: "0" }),
    ];
    let removals = 0;
    mock.removeImpl = async (details) => {
      removals++;
      if (removals === 1) change();
      const index = mock.cookies.findIndex(
        (c) => c.name === details.name && c.storeId === details.storeId
      );
      if (index !== -1) {
        mock.removed.push(details.name);
        mock.cookies.splice(index, 1);
      }
      return { name: details.name, url: details.url, storeId: details.storeId };
    };
    const res = await sendSweep(sweepMsg("example.com", category));
    assert.deepEqual(res, { removed: 2, kept: 1, failed: 0 }, label);
    assert.deepEqual(mock.cookies.map((c) => c.name), [sharedName], label);
    assert.deepEqual(
      mock.removed.slice().sort(),
      [firstName, thirdName].sort(),
      label
    );
    assert.equal(removals, 2, label);
  }
});

// ── Step 4a2: worker page check, choose and sweeps ──────────────────────────
test("step 4a2 page check rejects a changed page for save and sweep and reads no choice or cookie", async () => {
  const page = mockPage();
  const cases = [
    { label: "tab gone", setup: () => { mock.tabsGet = () => undefined; } },
    { label: "tab not active", setup: () => { mockPage({ active: false }); } },
    { label: "private tab", setup: () => { mockPage({ incognito: true }); } },
    { label: "missing incognito", setup: () => { mockPage({ omittedIncognito: true }); } },
    {
      label: "other host",
      setup: () => {
        mockPage({ url: "https://other.example.com/page" });
      },
    },
    {
      label: "parent host",
      target: { ...page, host: "www.example.com" },
      setup: () => {
        mockPage({ host: "example.com", url: "https://example.com/page" });
      },
    },
    { label: "other scheme", setup: () => { mockPage({ scheme: "http" }); } },
    {
      label: "other store",
      setup: () => {
        mockPage({ stores: [{ id: "1", tabIds: [1] }] });
      },
    },
    {
      label: "two stores",
      setup: () => {
        mockPage({
          stores: [
            { id: "0", tabIds: [1] },
            { id: "1", tabIds: [1] },
          ],
        });
      },
    },
    {
      label: "tab id as text",
      target: { ...page, tabId: "1" },
      setup: () => {
        mockPage({ tabId: "1" });
      },
    },
    {
      label: "not HTTP(S)",
      setup: () => {
        mockPage({ url: "chrome://extensions" });
      },
    },
    {
      label: "failed store lookup",
      error: true,
      setup: () => {
        mockPage({ storesThrow: true });
      },
    },
  ];
  for (const c of cases) {
    const target = c.target ?? page;
    reset();
    c.setup();
    const saved = await sendMessage(chooseMsg(target));
    assert.deepEqual(
      saved,
      { ok: false, error: c.error ? "error" : "page-changed" },
      `${c.label}: save answer`
    );
    assert.equal(mock.storageGetCalls.length, 0, `${c.label}: save reads no choice`);
    assert.equal(mock.setCalls.length, 0, `${c.label}: save writes nothing`);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${c.label}: save reads no cookies`);
    assert.deepEqual(mock.removeAttempts, [], `${c.label}: save removes nothing`);
    if (c.error) {
      assert.equal(mock.tabsGetCalls.length, 0, `${c.label}: tabs.get not reached`);
    }

    reset();
    c.setup();
    const swept = await sendMessage(
      sweepMsg(target.host, "analytics", {
        tabId: target.tabId,
        storeId: target.storeId,
        scheme: target.scheme,
      })
    );
    const expected = c.error
      ? { removed: 0, kept: 0, failed: 0, error: true }
      : { removed: 0, kept: 0, failed: 0, pageChanged: true };
    assert.deepEqual(swept, expected, `${c.label}: sweep answer`);
    assert.equal(mock.storageGetCalls.length, 0, `${c.label}: sweep reads no choice`);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${c.label}: sweep reads no cookies`);
    assert.equal(mock.setCalls.length, 0, `${c.label}: sweep writes nothing`);
    assert.deepEqual(mock.removeAttempts, [], `${c.label}: sweep removes nothing`);
  }
});

test("step 4a2 page check allows another path and port on the same host", async () => {
  reset();
  let page = mockPage({ url: "https://example.com/other/path?x=1#frag" });
  let res = await sendMessage(
    chooseMsg(page, { category: "analytics", decision: "allow" })
  );
  assert.deepEqual(res, { ok: true });
  assert.equal(
    decisionFor(await getState(), keyPlace(keyFor("example.com")), "analytics"),
    "allow"
  );

  reset();
  page = mockPage({ url: "https://example.com:8443/shop" });
  mock.cookies = [cookie("_ga", ".example.com")];
  res = await sendMessage(
    chooseMsg(page, {
      category: "analytics",
      decision: "refuse",
      acknowledge: true,
    })
  );
  assert.equal(res.ok, true);
  res = await sendMessage(sweepMsg("example.com"));
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("step 4a2 choose checks the sender and ignores forged fields", async () => {
  for (const sender of [
    { id: mock.runtimeId, url: "https://example.com/page" },
    { id: "other-extension", url: mock.popupUrl },
    { id: mock.runtimeId, url: `chrome-extension://${mock.runtimeId}/src/other.html` },
  ]) {
    reset();
    const page = mockPage();
    const res = await sendMessage(chooseMsg(page), sender);
    assert.deepEqual(res, { ok: false, error: "not-allowed" });
    assert.equal(mock.storageGetCalls.length, 0, "no storage read");
    assert.equal(mock.setCalls.length, 0, "no write");
    assert.equal(mock.cookieGetAllCalls.length, 0, "no cookie read");
    assert.equal(mock.getAllCookieStoresCalls.length, 0, "no store read");
    assert.equal(mock.tabsGetCalls.length, 0, "no tab read");
  }

  reset();
  const page = mockPage({ host: "www.example.com" });
  let res = await sendMessage(
    chooseMsg(page, {
      category: "analytics",
      decision: "allow",
      keys: ["other.com"],
      key: "other.com",
    })
  );
  assert.deepEqual(res, { ok: true });
  const state = await getState();
  assert.deepEqual(
    Object.keys(mock.store.siteChoices["0"]).sort(),
    storage.siteKeys("www.example.com").slice().sort()
  );
  assert.equal(
    decisionFor(state, keyPlace(keyFor("other.com")), "analytics"),
    "refuse"
  );

  reset();
  const plain = mockPage();
  res = await sendMessage(
    chooseMsg(plain, {
      category: "unknown",
      decision: "refuse",
      acknowledge: "true",
    })
  );
  assert.equal(res.ok, false);
  assert.equal(res.needsWarning, true);
  assert.equal(mock.setCalls.length, 0);
  assert.deepEqual(mock.store, {});

  for (const [extra, error] of [
    [{ category: "necessary", decision: "refuse", acknowledge: true }, "necessary"],
    [{ category: "bogus", decision: "refuse", acknowledge: true }, "unknown-category"],
    [{ category: "analytics", decision: "maybe", acknowledge: true }, "invalid-decision"],
  ]) {
    reset();
    const target = mockPage();
    res = await sendMessage(chooseMsg(target, extra));
    assert.deepEqual(res, { ok: false, error }, error);
    assert.equal(mock.setCalls.length, 0, `${error}: no write`);
    assert.deepEqual(mock.store, {}, `${error}: storage untouched`);
  }
});

test("step 4a2 concurrent choose messages keep categories and sites", async () => {
  reset();
  const page = mockPage({ host: "example.com" });
  const [a, b] = await Promise.all([
    sendMessage(chooseMsg(page, { category: "analytics", decision: "allow" })),
    sendMessage(chooseMsg(page, { category: "social", decision: "allow" })),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  let state = await getState();
  assert.equal(
    decisionFor(state, keyPlace(keyFor("example.com")), "analytics"),
    "allow"
  );
  assert.equal(
    decisionFor(state, keyPlace(keyFor("example.com")), "social"),
    "allow"
  );

  reset();
  const wwwPage = {
    tabId: 1,
    storeId: "0",
    scheme: "https",
    host: "www.example.com",
  };
  const shopPage = {
    tabId: 2,
    storeId: "0",
    scheme: "https",
    host: "shop.example.com",
  };
  mock.tabsGet = (id) =>
    id === 1
      ? {
          id: 1,
          url: "https://www.example.com/page",
          incognito: false,
          active: true,
        }
      : id === 2
        ? {
            id: 2,
            url: "https://shop.example.com/page",
            incognito: false,
            active: true,
          }
        : undefined;
  mock.getAllCookieStoresImpl = () => [{ id: "0", tabIds: [1, 2] }];
  const results = await Promise.all([
    sendMessage(chooseMsg(wwwPage, { category: "analytics", decision: "allow" })),
    sendMessage(
      chooseMsg(shopPage, {
        category: "analytics",
        decision: "refuse",
        acknowledge: true,
      })
    ),
  ]);
  assert.ok(results.every((r) => r.ok === true));
  state = await getState();
  assert.equal(decisionFor(state, keyPlace("www.example.com"), "analytics"), "allow");
  assert.equal(decisionFor(state, keyPlace(".www.example.com"), "analytics"), "allow");
  assert.equal(decisionFor(state, keyPlace("shop.example.com"), "analytics"), "refuse");
  assert.equal(decisionFor(state, keyPlace(".shop.example.com"), "analytics"), "refuse");
  assert.ok(
    ["allow", "refuse"].includes(
      decisionFor(state, keyPlace(".example.com"), "analytics")
    )
  );
});

// ── Step 4a2 round 1: own fields, one answer and clear save replies ─────────
async function sendAndCollect(msg, sender) {
  const responses = [];
  for (const fn of mock.listeners.message) {
    fn(msg, sender, (res) => responses.push(res));
  }
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return responses;
}

test("step 4a2 round 1 group A own fields strip inherited acknowledge and sender", async () => {
  reset();
  let page = mockPage();
  const msg = Object.create({ acknowledge: true });
  Object.assign(
    msg,
    chooseMsg(page, { category: "unknown", decision: "refuse", acknowledge: false })
  );
  delete msg.acknowledge;
  assert.equal(Object.hasOwn(msg, "acknowledge"), false);
  let res = await sendMessage(msg);
  assert.deepEqual(res, { ok: false, needsWarning: true });
  assert.equal(mock.setCalls.length, 0);
  assert.deepEqual(mock.store, {});

  reset();
  page = mockPage();
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("_ga", ".example.com")];
  mock.setCalls.length = 0;
  mock.storageGetCalls.length = 0;
  const inheritedSender = Object.create({
    id: mock.runtimeId,
    url: mock.popupUrl,
  });
  res = await sendMessage(
    chooseMsg(page, { category: "analytics", decision: "allow" }),
    inheritedSender
  );
  assert.deepEqual(res, { ok: false, error: "not-allowed" });
  assert.equal(mock.setCalls.length, 0);
  const swept = await sendMessage(
    sweepMsg("example.com", "analytics"),
    inheritedSender
  );
  assert.deepEqual(swept, { removed: 0, kept: 0, failed: 0 });
  assert.equal(mock.storageGetCalls.length, 0);
  assert.equal(mock.getAllCookieStoresCalls.length, 0);
  assert.equal(mock.tabsGetCalls.length, 0);
  assert.equal(mock.cookieGetAllCalls.length, 0);
  assert.deepEqual(mock.removeAttempts, []);
  assert.equal(mock.cookies.length, 1);
});

test("step 4a2 round 1 group A a throwing runtime.getURL answers each message once", async () => {
  const runtime = globalThis.chrome.runtime;
  const originalGetURL = runtime.getURL;
  try {
    reset();
    const page = mockPage();
    runtime.getURL = () => {
      throw new Error("invented failure");
    };
    const sender = { id: mock.runtimeId, url: mock.popupUrl };
    let responses = await sendAndCollect(chooseMsg(page), sender);
    assert.deepEqual(responses, [{ ok: false, error: "error" }]);
    responses = await sendAndCollect(sweepMsg("example.com", "analytics"), sender);
    assert.deepEqual(responses, [
      { removed: 0, kept: 0, failed: 0, error: true },
    ]);
  } finally {
    runtime.getURL = originalGetURL;
  }
});

test("step 4a2 round 1 group B consent values and extra fields", async () => {
  for (const [label, has, ack] of [
    ["1", true, 1],
    ["[1]", true, [1]],
    ["null", true, null],
    ["missing", false, undefined],
  ]) {
    reset();
    const page = mockPage();
    const msg = chooseMsg(page, {
      category: "unknown",
      decision: "refuse",
      acknowledge: false,
    });
    if (has) msg.acknowledge = ack;
    else delete msg.acknowledge;
    const res = await sendMessage(msg);
    assert.deepEqual(res, { ok: false, needsWarning: true }, `ack ${label}`);
    assert.equal(mock.setCalls.length, 0, `ack ${label}: no write`);
    assert.deepEqual(mock.store, {}, `ack ${label}: storage untouched`);
  }

  reset();
  const page = mockPage();
  const res = await sendMessage(
    chooseMsg(page, {
      category: "analytics",
      decision: "allow",
      choice: "refuse",
    })
  );
  assert.deepEqual(res, { ok: true });
  const state = await getState();
  assert.equal(
    decisionFor(state, keyPlace(keyFor("example.com")), "analytics"),
    "allow"
  );
});

test("step 4a2 round 1 group B bad fields read and write nothing", async () => {
  const badValues = [
    ["array", ["x"]],
    ["null", null],
    ["object", {}],
  ];
  for (const field of [
    "type",
    "tabId",
    "storeId",
    "scheme",
    "host",
    "category",
    "decision",
    "acknowledge",
  ]) {
    for (const [kind, bad] of badValues) {
      reset();
      const page = mockPage();
      mock.cookies = [cookie("_ga", ".example.com")];
      const msg = chooseMsg(page, {
        category: "unknown",
        decision: "refuse",
        acknowledge: true,
      });
      msg[field] = bad;
      await sendMessage(msg);
      const label = `choose ${field} ${kind}`;
      assert.equal(mock.setCalls.length, 0, `${label}: no write`);
      assert.equal(mock.cookieGetAllCalls.length, 0, `${label}: no cookie read`);
      assert.deepEqual(mock.removeAttempts, [], `${label}: no removal`);
      assert.equal(mock.cookies.length, 1, `${label}: cookie stays`);
    }
  }

  for (const field of ["type", "tabId", "storeId", "scheme", "host", "category"]) {
    for (const [kind, bad] of badValues) {
      reset();
      await setSitePolicy(place("example.com"), "analytics", "refuse", {
        acknowledge: true,
      });
      mock.cookies = [cookie("_ga", ".example.com")];
      mock.setCalls.length = 0;
      mock.cookieGetAllCalls.length = 0;
      mock.removeAttempts.length = 0;
      const msg = sweepMsg("example.com", "analytics");
      msg[field] = bad;
      await sendMessage(msg);
      const label = `sweep ${field} ${kind}`;
      assert.equal(mock.setCalls.length, 0, `${label}: no write`);
      assert.equal(mock.cookieGetAllCalls.length, 0, `${label}: no cookie read`);
      assert.deepEqual(mock.removeAttempts, [], `${label}: no removal`);
      assert.equal(mock.cookies.length, 1, `${label}: cookie stays`);
    }
  }
});

test("step 4a2 round 1 group C page table rejects bad stores, active flags, ids and lookups", async () => {
  const basePage = {
    tabId: 1,
    storeId: "0",
    scheme: "https",
    host: "example.com",
  };
  const cases = [
    { label: "no store", setup: () => mockPage({ stores: [] }) },
    {
      label: "final dot on tab",
      setup: () =>
        mockPage({ host: "example.com.", url: "https://example.com./page" }),
    },
    {
      label: "final dot on message",
      target: { ...basePage, host: "example.com." },
      setup: () => mockPage(),
    },
    {
      label: "active missing",
      setup: () => {
        mockPage();
        mock.tabsGet = (id) =>
          id === 1
            ? { id: 1, url: "https://example.com/page", incognito: false }
            : undefined;
      },
    },
    {
      label: "active one",
      setup: () => {
        mockPage();
        mock.tabsGet = (id) =>
          id === 1
            ? {
                id: 1,
                url: "https://example.com/page",
                incognito: false,
                active: 1,
              }
            : undefined;
      },
    },
    {
      label: "tab id differs",
      setup: () => {
        mockPage();
        mock.tabsGet = (id) =>
          id === 1
            ? {
                id: 2,
                url: "https://example.com/page",
                incognito: false,
                active: true,
              }
            : undefined;
      },
    },
    {
      label: "tabs.get rejects",
      setup: () => {
        mockPage();
        mock.tabsGet = async () => {
          throw new Error("invented failure");
        };
      },
    },
  ];
  for (const c of cases) {
    const target = c.target ?? basePage;
    reset();
    c.setup();
    const saved = await sendMessage(chooseMsg(target));
    assert.deepEqual(
      saved,
      { ok: false, error: "page-changed" },
      `${c.label}: save answer`
    );
    assert.equal(mock.storageGetCalls.length, 0, `${c.label}: save reads no choice`);
    assert.equal(mock.setCalls.length, 0, `${c.label}: save writes nothing`);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${c.label}: save reads no cookie`);
    assert.deepEqual(mock.removeAttempts, [], `${c.label}: save removes nothing`);

    reset();
    c.setup();
    const swept = await sendMessage(
      sweepMsg(target.host, "analytics", {
        tabId: target.tabId,
        storeId: target.storeId,
        scheme: target.scheme,
      })
    );
    assert.deepEqual(
      swept,
      { removed: 0, kept: 0, failed: 0, pageChanged: true },
      `${c.label}: sweep answer`
    );
    assert.equal(mock.storageGetCalls.length, 0, `${c.label}: sweep reads no choice`);
    assert.equal(mock.setCalls.length, 0, `${c.label}: sweep writes nothing`);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${c.label}: sweep reads no cookie`);
    assert.deepEqual(mock.removeAttempts, [], `${c.label}: sweep removes nothing`);
  }

  for (const tabId of ["1", 1.5]) {
    for (const kind of ["choose", "sweep"]) {
      reset();
      mockPage({ tabId: 1 });
      const target = { ...basePage, tabId };
      const msg =
        kind === "choose"
          ? chooseMsg(target)
          : sweepMsg(target.host, "analytics", {
              tabId,
              storeId: target.storeId,
              scheme: target.scheme,
            });
      const res = await sendMessage(msg);
      assert.deepEqual(
        res,
        kind === "choose"
          ? { ok: false, error: "page-changed" }
          : { removed: 0, kept: 0, failed: 0, pageChanged: true },
        `${kind} tabId ${String(tabId)}`
      );
      assert.equal(mock.getAllCookieStoresCalls.length, 0, `${kind} ${tabId}: no store`);
      assert.equal(mock.tabsGetCalls.length, 0, `${kind} ${tabId}: no tab`);
      assert.equal(mock.storageGetCalls.length, 0, `${kind} ${tabId}: no choice`);
      assert.equal(mock.cookieGetAllCalls.length, 0, `${kind} ${tabId}: no cookie`);
      assert.equal(mock.setCalls.length, 0, `${kind} ${tabId}: no write`);
      assert.deepEqual(mock.removeAttempts, [], `${kind} ${tabId}: no removal`);
    }
  }
});

test("step 4a2 round 1 group D content-script sender refused and valid senders and pages work", async () => {
  const contentSender = {
    id: mock.runtimeId,
    url: "https://example.com/page",
    tab: {
      id: 1,
      url: "https://example.com/page",
      active: true,
      incognito: false,
    },
  };
  reset();
  const page = mockPage();
  let res = await sendMessage(chooseMsg(page), contentSender);
  assert.deepEqual(res, { ok: false, error: "not-allowed" });
  res = await sendMessage(sweepMsg("example.com", "analytics"), contentSender);
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
  assert.equal(mock.storageGetCalls.length, 0);
  assert.equal(mock.getAllCookieStoresCalls.length, 0);
  assert.equal(mock.tabsGetCalls.length, 0);
  assert.equal(mock.setCalls.length, 0);
  assert.equal(mock.cookieGetAllCalls.length, 0);
  assert.deepEqual(mock.removeAttempts, []);

  const popupSender = {
    id: mock.runtimeId,
    url: `${mock.popupUrl}?view=1`,
    tab: {
      id: 1,
      url: "https://example.com/page",
      active: true,
      incognito: false,
    },
  };
  reset();
  const popupPage = mockPage();
  res = await sendMessage(
    chooseMsg(popupPage, {
      category: "analytics",
      decision: "refuse",
      acknowledge: true,
    }),
    popupSender
  );
  assert.deepEqual(res, { ok: true });
  mock.cookies = [cookie("_ga", ".example.com")];
  res = await sendMessage(
    sweepMsg("example.com", "analytics"),
    popupSender
  );
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(mock.removed, ["_ga"]);

  reset();
  const order = [];
  const httpPage = {
    tabId: 1,
    storeId: "0",
    scheme: "http",
    host: "example.com",
  };
  const httpUrl = "http://example.com:8080/shop/item?x=1#frag";
  mock.getAllCookieStoresImpl = () => {
    order.push("stores");
    return [{ id: "0", tabIds: [1] }];
  };
  mock.tabsGet = (id) => {
    order.push("tab");
    return id === 1
      ? {
          id: 1,
          url: httpUrl,
          incognito: false,
          active: true,
        }
      : undefined;
  };
  mock.cookies = [cookie("_ga", ".example.com")];
  res = await sendMessage(
    chooseMsg(httpPage, {
      category: "analytics",
      decision: "refuse",
      acknowledge: true,
    })
  );
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(order, ["stores", "tab"]);
  assert.equal(mock.getAllCookieStoresCalls.length, 1);
  assert.deepEqual(mock.tabsGetCalls, [1]);
  order.length = 0;
  res = await sendMessage(
    sweepMsg("example.com", "analytics", {
      tabId: 1,
      storeId: "0",
      scheme: "http",
    })
  );
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 });
  assert.deepEqual(order, ["stores", "tab"]);
  assert.equal(mock.getAllCookieStoresCalls.length, 2);
  assert.deepEqual(mock.tabsGetCalls, [1, 1]);
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("step 4a2 round 1 group G pageOf, storeOf and ownFields direct", async () => {
  const { pageOf, storeOf, ownFields } = await import("../dist/src/page.js");
  assert.equal(pageOf(), null);
  assert.equal(pageOf(null), null);
  assert.equal(pageOf({}), null);
  assert.equal(pageOf({ id: "1", url: "https://example.com/" }), null);
  assert.equal(pageOf({ id: 1.5, url: "https://example.com/" }), null);
  assert.deepEqual(pageOf({ id: 0, url: "https://example.com/" }), {
    tabId: 0,
    scheme: "https",
    host: "example.com",
  });
  assert.equal(pageOf({ id: 1, url: ["https://example.com/"] }), null);
  assert.equal(pageOf({ id: 1, url: "chrome://extensions" }), null);

  assert.equal(storeOf(null, 1), null);
  assert.equal(storeOf({}, 1), null);
  assert.equal(storeOf("stores", 1), null);
  assert.equal(storeOf([{ id: "0", tabIds: [1] }], 1), "0");
  assert.equal(storeOf([{ id: "0", tabIds: ["1"] }], 1), null);
  assert.equal(storeOf([{ id: "0", tabIds: [0] }], 0), "0");

  const empty = ownFields([1, 2]);
  assert.equal(Object.getPrototypeOf(empty), null);
  assert.deepEqual(Object.keys(empty), []);
  for (const value of [null, undefined, 1, "text", true]) {
    const out = ownFields(value);
    assert.equal(Object.getPrototypeOf(out), null);
    assert.deepEqual(Object.keys(out), []);
  }
  const source = Object.create({ inherited: "no" });
  source.own = "yes";
  source.ok = true;
  const copied = ownFields(source);
  assert.equal(Object.getPrototypeOf(copied), null);
  assert.deepEqual(Object.keys(copied).sort(), ["ok", "own"]);
  assert.equal(copied.own, "yes");
  assert.equal(copied.ok, true);
  assert.equal("inherited" in copied, false);
});

// ── Step 4b part 1: leftover checks from the 4a2 review ─────────────────────
test("step 4b part 1 choose one-item array fields get no write or removal", async () => {
  for (const field of [
    "type",
    "category",
    "decision",
    "scheme",
    "host",
    "storeId",
  ]) {
    reset();
    const page = mockPage();
    mock.cookies = [cookie("_ga", ".example.com")];
    const msg = chooseMsg(page, {
      category: "unknown",
      decision: "refuse",
      acknowledge: true,
    });
    msg[field] = [msg[field]];
    if (field === "type") {
      const responses = await sendAndCollect(msg);
      assert.deepEqual(responses, [], "array type: no answer");
    } else {
      await sendMessage(msg);
    }
    assert.equal(mock.setCalls.length, 0, `${field}: no write`);
    assert.deepEqual(mock.store, {}, `${field}: storage untouched`);
    assert.deepEqual(mock.removeAttempts, [], `${field}: no removal`);
    assert.equal(mock.cookies.length, 1, `${field}: cookie stays`);
  }

  reset();
  const page = mockPage();
  const res = await sendMessage(
    chooseMsg(page, {
      category: "unknown",
      decision: "refuse",
      acknowledge: true,
    })
  );
  assert.deepEqual(res, { ok: true }, "control choose saves");
  assert.equal(mock.setCalls.length, 1, "control writes once");
});

test("step 4b part 1 sweep one-item array fields get no cookie read or removal", async () => {
  for (const field of ["type", "category", "scheme", "host", "storeId"]) {
    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    mock.cookies = [cookie("_ga", ".example.com")];
    mock.setCalls.length = 0;
    mock.storageGetCalls.length = 0;
    mock.cookieGetAllCalls.length = 0;
    mock.removeAttempts.length = 0;
    const msg = sweepMsg("example.com", "analytics");
    msg[field] = [msg[field]];
    if (field === "type") {
      const responses = await sendAndCollect(msg);
      assert.deepEqual(responses, [], "array type: no answer");
    } else {
      await sendMessage(msg);
    }
    assert.equal(mock.setCalls.length, 0, `${field}: no write`);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${field}: no cookie read`);
    assert.deepEqual(mock.removeAttempts, [], `${field}: no removal`);
    assert.equal(mock.cookies.length, 1, `${field}: cookie stays`);
  }

  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("_ga", ".example.com")];
  const res = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 1, kept: 0, failed: 0 }, "control sweep removes");
  assert.deepEqual(mock.removed, ["_ga"]);
});

test("step 4b part 1 choose that only inherits type gets no answer", async () => {
  reset();
  const page = mockPage();
  mock.cookies = [cookie("_ga", ".example.com")];
  const msg = Object.create({ type: "choose" });
  Object.assign(
    msg,
    chooseMsg(page, {
      category: "unknown",
      decision: "refuse",
      acknowledge: true,
    })
  );
  delete msg.type;
  assert.equal(Object.hasOwn(msg, "type"), false);
  const responses = await sendAndCollect(msg);
  assert.deepEqual(responses, [], "no answer");
  assert.equal(mock.setCalls.length, 0, "no write");
  assert.deepEqual(mock.store, {}, "storage untouched");
  assert.deepEqual(mock.removeAttempts, [], "no removal");
  assert.equal(mock.cookies.length, 1, "cookie stays");
});

test("step 4b part 1 sweep that only inherits type gets no answer", async () => {
  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.cookies = [cookie("_ga", ".example.com")];
  mock.setCalls.length = 0;
  mock.storageGetCalls.length = 0;
  mock.cookieGetAllCalls.length = 0;
  mock.removeAttempts.length = 0;
  const msg = Object.create({ type: "sweep" });
  Object.assign(msg, sweepMsg("example.com", "analytics"));
  delete msg.type;
  assert.equal(Object.hasOwn(msg, "type"), false);
  const responses = await sendAndCollect(msg);
  assert.deepEqual(responses, [], "no answer");
  assert.equal(mock.storageGetCalls.length, 0, "no choice read");
  assert.equal(mock.cookieGetAllCalls.length, 0, "no cookie read");
  assert.deepEqual(mock.removeAttempts, [], "no removal");
  assert.equal(mock.cookies.length, 1, "cookie stays");
});

test("step 4b part 1 sweep that only inherits one field reads no cookie and removes nothing", async () => {
  for (const field of ["tabId", "storeId", "scheme", "host", "category"]) {
    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    mock.cookies = [cookie("_ga", ".example.com")];
    mock.setCalls.length = 0;
    mock.cookieGetAllCalls.length = 0;
    mock.removeAttempts.length = 0;
    const base = sweepMsg("example.com", "analytics");
    const msg = Object.create({ [field]: base[field] });
    Object.assign(msg, base);
    delete msg[field];
    assert.equal(Object.hasOwn(msg, field), false, `${field}: inherited only`);
    await sendMessage(msg);
    assert.equal(mock.cookieGetAllCalls.length, 0, `${field}: no cookie read`);
    assert.deepEqual(mock.removeAttempts, [], `${field}: no removal`);
    assert.equal(mock.cookies.length, 1, `${field}: cookie stays`);
  }
});

test("step 4b part 1 choose sees a returned tab with another id as a changed page", async () => {
  reset();
  const page = mockPage({ tabId: 1, storeId: "0" });
  mock.tabsGet = () => ({
    id: 2,
    url: "https://example.com/page",
    incognito: false,
    active: true,
  });
  mock.getAllCookieStoresImpl = () => [{ id: "0", tabIds: [1, 2] }];
  mock.cookies = [cookie("_ga", ".example.com")];
  const res = await sendMessage(chooseMsg(page));
  assert.deepEqual(res, { ok: false, error: "page-changed" });
  assert.equal(mock.setCalls.length, 0);
  assert.deepEqual(mock.store, {});
  assert.deepEqual(mock.removeAttempts, []);
  assert.equal(mock.cookies.length, 1);
});

test("step 4b part 1 sweep sees a returned tab with another id as a changed page", async () => {
  reset();
  const page = mockPage({ tabId: 1, storeId: "0" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  mock.setCalls.length = 0;
  mock.storageGetCalls.length = 0;
  mock.cookieGetAllCalls.length = 0;
  mock.removeAttempts.length = 0;
  mock.tabsGet = () => ({
    id: 2,
    url: "https://example.com/page",
    incognito: false,
    active: true,
  });
  mock.getAllCookieStoresImpl = () => [{ id: "0", tabIds: [1, 2] }];
  mock.cookies = [cookie("_ga", ".example.com")];
  const res = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 0, kept: 0, failed: 0, pageChanged: true });
  assert.equal(page.tabId, 1);
  assert.equal(mock.cookieGetAllCalls.length, 0);
  assert.deepEqual(mock.removeAttempts, []);
  assert.equal(mock.cookies.length, 1);
});

test("step 4b part 1 storeOf with text tabIds '21' and tab 1 is null", async () => {
  const { storeOf } = await import("../dist/src/page.js");
  assert.equal(storeOf([{ id: "0", tabIds: ["21"] }], 1), null);
  assert.equal(storeOf([{ id: "0", tabIds: "21" }], 1), null);
});

// ── Step 4b part 3: separately kept cookies ─────────────────────────────────
test("step 4b isPartitioned and isOwnPartition follow the key rules", async () => {
  const page = await import("../dist/src/page.js");
  assert.equal(typeof page.isPartitioned, "function", "isPartitioned exported");
  assert.equal(typeof page.isOwnPartition, "function", "isOwnPartition exported");
  const { isPartitioned, isOwnPartition } = page;
  const view = {
    tabId: 1,
    scheme: "https",
    host: "www.example.com",
  };
  const withKey = (key) => cookie("_ga", ".example.com", { partitionKey: key });

  assert.equal(isPartitioned({ name: "_ga", domain: ".example.com" }), false);
  assert.equal(isPartitioned(withKey(undefined)), false);
  assert.equal(isPartitioned(withKey(null)), false);
  assert.equal(isPartitioned(withKey({})), true);
  assert.equal(
    isPartitioned(
      withKey({ topLevelSite: "https://example.com", hasCrossSiteAncestor: false })
    ),
    true
  );

  for (const topLevelSite of ["https://example.com", "https://www.example.com"]) {
    assert.equal(
      isOwnPartition(
        view,
        withKey({ topLevelSite, hasCrossSiteAncestor: false })
      ),
      true,
      topLevelSite
    );
  }

  const falses = [
    ["ancestor true", { topLevelSite: "https://example.com", hasCrossSiteAncestor: true }],
    ["ancestor missing", { topLevelSite: "https://example.com" }],
    ["ancestor text", { topLevelSite: "https://example.com", hasCrossSiteAncestor: "false" }],
    ["ancestor zero", { topLevelSite: "https://example.com", hasCrossSiteAncestor: 0 }],
    ["http site", { topLevelSite: "http://example.com", hasCrossSiteAncestor: false }],
    ["other site", { topLevelSite: "https://other.test", hasCrossSiteAncestor: false }],
    ["not parent", { topLevelSite: "https://notexample.com", hasCrossSiteAncestor: false }],
    ["dot boundary w", { topLevelSite: "https://w.example.com", hasCrossSiteAncestor: false }],
    ["dot boundary suffix", { topLevelSite: "https://ample.com", hasCrossSiteAncestor: false }],
    ["sibling", { topLevelSite: "https://shop.example.com", hasCrossSiteAncestor: false }],
    ["port", { topLevelSite: "https://example.com:8443", hasCrossSiteAncestor: false }],
    ["path", { topLevelSite: "https://example.com/a", hasCrossSiteAncestor: false }],
    ["final slash", { topLevelSite: "https://example.com/", hasCrossSiteAncestor: false }],
    ["empty key", {}],
    ["array", []],
    ["text", "https://example.com"],
    ["site missing", { hasCrossSiteAncestor: false }],
    ["site array", { topLevelSite: ["https://example.com"], hasCrossSiteAncestor: false }],
  ];
  for (const [label, key] of falses) {
    assert.equal(isOwnPartition(view, withKey(key)), false, label);
  }

  const inheritedBoth = Object.create({
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  });
  assert.equal(isOwnPartition(view, withKey(inheritedBoth)), false, "inherited fields");
  const inheritedAncestor = { topLevelSite: "https://example.com" };
  Object.setPrototypeOf(inheritedAncestor, { hasCrossSiteAncestor: false });
  assert.equal(isOwnPartition(view, withKey(inheritedAncestor)), false, "inherited ancestor");
  const inheritedSite = { hasCrossSiteAncestor: false };
  Object.setPrototypeOf(inheritedSite, { topLevelSite: "https://example.com" });
  assert.equal(isOwnPartition(view, withKey(inheritedSite)), false, "inherited site");
});

test("step 4c K fake cookie API follows the measured Chrome reach", async () => {
  const own = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  const ownTrue = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: true,
  };
  const other = {
    topLevelSite: "https://other.test",
    hasCrossSiteAncestor: false,
  };
  reset();
  const ordinaryParent = cookie("_ga", ".example.com", { secure: false });
  const ordinaryPath = cookie("_ga", "www.example.com", {
    hostOnly: true,
    path: "/account",
  });
  const accounting = cookie("_ga", "www.example.com", {
    hostOnly: true,
    path: "/accounting",
  });
  const sibling = cookie("_ga", ".example.com", { path: "/other" });
  const hostParent = cookie("_ga", "example.com", { hostOnly: true });
  const secure = cookie("_ga", ".example.com", {
    path: "/account",
    secure: true,
  });
  const ownSeparate = cookie("_ga", ".example.com", { partitionKey: own });
  const ownSeparateTrue = cookie("_ga", ".example.com", {
    partitionKey: ownTrue,
  });
  const otherSeparate = cookie("_ga", ".example.com", { partitionKey: other });
  const otherStore = cookie("_ga", ".example.com", { storeId: "1" });
  mock.cookies = [
    ordinaryParent,
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ];

  const ordinaryReach = await globalThis.chrome.cookies.getAll({
    url: "https://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
  });
  assert.deepEqual(ordinaryReach, [ordinaryParent, ordinaryPath, secure]);

  const keyedReach = await globalThis.chrome.cookies.getAll({
    url: "https://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
    partitionKey: own,
  });
  assert.deepEqual(keyedReach, [ownSeparate]);
  const topSiteReach = await globalThis.chrome.cookies.getAll({
    url: "https://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
    partitionKey: { topLevelSite: "https://example.com" },
  });
  assert.deepEqual(topSiteReach, [ownSeparate, ownSeparateTrue]);

  const accountingReach = await globalThis.chrome.cookies.getAll({
    url: "https://www.example.com/accounting/login",
    name: "_ga",
    storeId: "0",
  });
  assert.deepEqual(accountingReach, [ordinaryParent, accounting]);

  const insecure = await globalThis.chrome.cookies.getAll({
    url: "http://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
  });
  assert.deepEqual(insecure, [ordinaryParent]);
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const local = cookie("_ga", host, { hostOnly: true, secure: true });
    mock.cookies = [local];
    assert.deepEqual(
      await globalThis.chrome.cookies.getAll({
        url: `http://${host}/`,
        name: "_ga",
        storeId: "0",
      }),
      [local],
      host
    );
    await globalThis.chrome.cookies.remove({
      url: `http://${host}/`,
      name: "_ga",
      storeId: "0",
    });
    assert.deepEqual(mock.cookies, [], host);
  }
  mock.cookies = [
    ordinaryParent,
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ];

  await globalThis.chrome.cookies.remove({
    url: "https://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
  });
  assert.deepEqual(mock.cookies, [
    accounting,
    sibling,
    hostParent,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ]);

  const noMatch = await globalThis.chrome.cookies.remove({
    url: "https://www.example.com/missing",
    name: "_ga",
    storeId: "0",
  });
  assert.ok(noMatch);

  mock.cookies = [
    ordinaryParent,
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ];
  await globalThis.chrome.cookies.remove({
    url: "https://www.example.com/accounting/login",
    name: "_ga",
    storeId: "0",
  });
  assert.deepEqual(mock.cookies, [
    ordinaryPath,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ]);

  mock.cookies = [
    ordinaryParent,
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ];
  await globalThis.chrome.cookies.remove({
    url: "http://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
  });
  assert.deepEqual(mock.cookies, [
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ]);

  mock.cookies = [
    ordinaryParent,
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ];
  const topSiteKey = { topLevelSite: "https://example.com" };
  await globalThis.chrome.cookies.remove({
    url: "https://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
    partitionKey: topSiteKey,
  });
  assert.deepEqual(mock.cookies, [
    accounting,
    sibling,
    hostParent,
    ownSeparate,
    otherSeparate,
    otherStore,
  ]);
  assert.deepEqual(mock.removeAttempts.at(-1).partitionKey, topSiteKey);

  mock.cookies = [
    ordinaryParent,
    ordinaryPath,
    accounting,
    sibling,
    hostParent,
    secure,
    ownSeparate,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ];
  await globalThis.chrome.cookies.remove({
    url: "https://www.example.com/account/login",
    name: "_ga",
    storeId: "0",
    partitionKey: own,
  });
  assert.deepEqual(mock.cookies, [
    accounting,
    sibling,
    hostParent,
    ownSeparateTrue,
    otherSeparate,
    otherStore,
  ]);
  assert.deepEqual(mock.removeAttempts.at(-1).partitionKey, own);
});

test("step 4c A event checks every cookie one removal would delete", async () => {
  for (const [pathValue, sharedPath] of [
    ["/", "/"],
    ["/account", "/"],
  ]) {
    for (const reverse of [false, true]) {
      reset();
      const hostOnly = cookie("_ga", "www.example.com", {
        hostOnly: true,
        path: pathValue,
      });
      const shared = cookie("_ga", ".example.com", { path: sharedPath });
      mock.store.siteChoices = {
        "0": {
          "www.example.com": { analytics: "refuse" },
          ".example.com": { analytics: "allow" },
        },
      };
      mock.cookies = reverse ? [shared, hostOnly] : [hostOnly, shared];
      await fireChanged(hostOnly);
      assert.deepEqual(
        mock.removeAttempts,
        [],
        `${pathValue}/${sharedPath}, mixed, reverse=${reverse}`
      );
      assert.deepEqual(
        new Set(mock.cookies),
        new Set([hostOnly, shared]),
        `${pathValue}/${sharedPath}, mixed, reverse=${reverse}`
      );

      reset();
      mock.store.siteChoices = {
        "0": {
          "www.example.com": { analytics: "refuse" },
          ".example.com": { analytics: "refuse" },
        },
      };
      mock.cookies = reverse ? [shared, hostOnly] : [hostOnly, shared];
      await fireChanged(hostOnly);
      assert.equal(
        mock.removeAttempts.length,
        1,
        `${pathValue}/${sharedPath}, refused, reverse=${reverse}`
      );
      assert.deepEqual(
        mock.cookies,
        [],
        `${pathValue}/${sharedPath}, refused, reverse=${reverse}`
      );
    }
    reset();
    const kept = cookie("_ga", ".example.com");
    mock.store.siteChoices = {
      "0": { ".example.com": { analytics: "allow" } },
    };
    mock.cookies = [kept];
    await fireChanged(kept);
    assert.equal(mock.cookieGetAllCalls.length, 0, "a kept event reads no jar");
    assert.deepEqual(mock.removeAttempts, []);
    assert.deepEqual(mock.cookies, [kept]);
  }
});

test("step 4c B event uses own and foreign partition scopes safely", async () => {
  const ownKey = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  const foreignKey = {
    topLevelSite: "https://other.test",
    hasCrossSiteAncestor: false,
  };

  reset();
  const own = cookie("_ga", ".example.com", { partitionKey: ownKey });
  mock.cookies = [own];
  await fireChanged(own);
  assert.deepEqual(mock.cookies, [], "own tracker goes by the default Refuse");
  assert.equal(mock.removeAttempts.length, 1);
  assert.deepEqual(mock.removeAttempts[0].partitionKey, ownKey);

  reset();
  mock.store.siteChoices = {
    "0": { ".example.com": { analytics: "allow" } },
  };
  const foreign = cookie("_ga", ".example.com", { partitionKey: foreignKey });
  mock.cookies = [foreign];
  await fireChanged(foreign);
  assert.deepEqual(mock.cookies, [], "site Allow does not cover a foreign site");
  assert.deepEqual(mock.removeAttempts[0].partitionKey, foreignKey);

  reset();
  mock.store.siteChoices = {
    "0": { ".example.com": { analytics: "allow" } },
  };
  const ordinaryTwin = cookie("_ga", ".example.com");
  const foreignWithTwin = cookie("_ga", ".example.com", {
    partitionKey: foreignKey,
  });
  mock.cookies = [ordinaryTwin, foreignWithTwin];
  await fireChanged(foreignWithTwin);
  assert.deepEqual(mock.removeAttempts, [], "allowed ordinary twin blocks");
  assert.equal(mock.cookies.length, 2);

  reset();
  mock.store.siteChoices = {
    "0": {
      "www.example.com": { analytics: "refuse" },
      ".example.com": { analytics: "allow" },
    },
  };
  const keyedHost = cookie("_ga", "www.example.com", {
    hostOnly: true,
    partitionKey: ownKey,
  });
  const keyedParent = cookie("_ga", ".example.com", { partitionKey: ownKey });
  mock.cookies = [keyedHost, keyedParent];
  await fireChanged(keyedHost);
  assert.deepEqual(
    mock.removeAttempts,
    [],
    "allowed parent in the separate read blocks"
  );
  assert.deepEqual(mock.cookies, [keyedHost, keyedParent]);

  for (const [label, store, expected] of [
    [
      "site Allow beats default Refuse",
      { siteChoices: { "0": { ".example.com": { analytics: "allow" } } } },
      false,
    ],
    [
      "site Refuse beats global Allow",
      {
        policy: { analytics: "allow" },
        siteChoices: { "0": { ".example.com": { analytics: "refuse" } } },
      },
      true,
    ],
    [
      "site Allow beats acknowledged global Refuse",
      {
        policy: { analytics: "refuse" },
        policyAcks: { analytics: true },
        siteChoices: { "0": { ".example.com": { analytics: "allow" } } },
      },
      false,
    ],
  ]) {
    reset();
    Object.assign(mock.store, store);
    const ownChoice = cookie("_ga", ".example.com", { partitionKey: ownKey });
    mock.cookies = [ownChoice];
    await fireChanged(ownChoice);
    assert.equal(
      mock.removeAttempts.length,
      expected ? 1 : 0,
      label
    );
    assert.equal(mock.cookies.length, expected ? 0 : 1, label);
  }

  reset();
  await setSitePolicy(place("example.com"), "unknown", "refuse", {
    acknowledge: true,
  });
  const unknownForeign = cookie("mystery_cookie", ".example.com", {
    partitionKey: foreignKey,
  });
  mock.cookies = [unknownForeign];
  await fireChanged(unknownForeign);
  assert.deepEqual(mock.removeAttempts, [], "foreign site does not get site Refuse");
  assert.deepEqual(mock.cookies, [unknownForeign]);
});

test("step 4c2 B true ancestors keep the right policy scope", async () => {
  const ownKey = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  const trueKey = { ...ownKey, hasCrossSiteAncestor: true };

  reset();
  mock.store.siteChoices = {
    "0": { ".example.com": { analytics: "allow" } },
  };
  const allowed = cookie("_ga", ".example.com");
  const foreign = cookie("_ga", ".example.com", {
    partitionKey: trueKey,
  });
  mock.cookies = [allowed, foreign];
  await fireChanged(foreign);
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [allowed, foreign]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { url: "https://example.com/", name: "_ga", storeId: "0" },
    {
      url: "https://example.com/",
      name: "_ga",
      storeId: "0",
      partitionKey: trueKey,
    },
  ]);

  reset();
  mock.store.siteChoices = {
    "0": { ".example.com": { analytics: "allow" } },
  };
  const own = cookie("_ga", ".example.com", { partitionKey: ownKey });
  const sameSiteForeign = cookie("_ga", ".example.com", {
    partitionKey: trueKey,
  });
  mock.cookies = [own, sameSiteForeign];
  await fireChanged(sameSiteForeign);
  assert.deepEqual(mock.removeAttempts, [
    {
      url: "https://example.com/",
      name: "_ga",
      storeId: "0",
      partitionKey: trueKey,
    },
  ]);
  assert.deepEqual(mock.cookies, [own]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { url: "https://example.com/", name: "_ga", storeId: "0" },
    {
      url: "https://example.com/",
      name: "_ga",
      storeId: "0",
      partitionKey: trueKey,
    },
  ]);

  for (const [label, store, expectedCount] of [
    [
      "global Refuse beats site Allow",
      {
        policy: { unknown: "refuse" },
        policyAcks: { unknown: true },
        siteChoices: { "0": { ".example.com": { unknown: "allow" } } },
      },
      1,
    ],
    [
      "global Allow beats site Refuse",
      {
        policy: { unknown: "allow" },
        siteChoices: { "0": { ".example.com": { unknown: "refuse" } } },
        siteChoiceAcks: { "0": { ".example.com": { unknown: true } } },
      },
      0,
    ],
  ]) {
    reset();
    Object.assign(mock.store, store);
    const mystery = cookie("mystery_cookie", ".example.com", {
      partitionKey: trueKey,
    });
    mock.cookies = [mystery];
    await fireChanged(mystery);
    assert.equal(mock.removeAttempts.length, expectedCount, label);
    assert.deepEqual(
      mock.cookies,
      expectedCount === 1 ? [] : [mystery],
      label
    );
    assert.deepEqual(
      mock.cookieGetAllCalls,
      expectedCount === 1
        ? [
            {
              url: "https://example.com/",
              name: "mystery_cookie",
              storeId: "0",
            },
            {
              url: "https://example.com/",
              name: "mystery_cookie",
              storeId: "0",
              partitionKey: trueKey,
            },
          ]
        : [],
      label
    );
  }

  reset();
  mock.store.siteChoices = {
    "0": { ".example.com": { analytics: "allow" } },
  };
  const httpOwn = cookie("_ga", ".example.com", {
    partitionKey: {
      topLevelSite: "http://example.com",
      hasCrossSiteAncestor: false,
    },
  });
  mock.cookies = [httpOwn];
  await fireChanged(httpOwn);
  assert.deepEqual(mock.removeAttempts, [], "HTTP own partition stays allowed");
  assert.deepEqual(mock.cookieGetAllCalls, []);
  assert.deepEqual(mock.cookies, [httpOwn]);

  reset();
  const insecure = cookie("_ga", ".example.com", {
    path: "/account",
    secure: false,
  });
  const secureParent = cookie("_ga", ".example.com", {
    path: "/account",
    secure: true,
  });
  mock.cookies = [secureParent, insecure];
  await fireChanged(insecure);
  assert.deepEqual(mock.removeAttempts, [
    {
      url: "http://example.com/account",
      name: "_ga",
      storeId: "0",
    },
  ]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    {
      url: "http://example.com/account",
      name: "_ga",
      storeId: "0",
    },
  ]);
  assert.deepEqual(mock.cookies, [secureParent]);
});

test("step 4c B event and sweep preserve the complete partition key on rejection", async () => {
  const key = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  for (const kind of ["event", "sweep"]) {
    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    const separate = cookie("_ga", ".example.com", { partitionKey: key });
    mock.cookies = [separate];
    mock.removeImpl = async () => {
      throw new Error("removal rejected");
    };

    const result =
      kind === "event"
        ? await fireChanged(separate)
        : await sendMessage(sweepMsg("example.com", "analytics"));
    assert.equal(
      mock.removeAttempts.length,
      1,
      `${kind}: no keyless retry`
    );
    assert.deepEqual(mock.removeAttempts[0].partitionKey, key, kind);
    const namedReads = mock.cookieGetAllCalls.filter((call) => call.name);
    assert.deepEqual(namedReads, [
      {
        url: "https://example.com/",
        name: "_ga",
        storeId: "0",
      },
      {
        url: "https://example.com/",
        name: "_ga",
        storeId: "0",
        partitionKey: key,
      },
    ]);
    assert.deepEqual(mock.cookies, [separate], kind);
    if (kind === "sweep") {
      assert.deepEqual(result, { removed: 0, kept: 0, failed: 1 });
    }
  }
});

test("step 4c C incomplete and odd partition keys never permit removal", async () => {
  const inherited = Object.create({
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  });
  const keys = [
    {},
    { topLevelSite: "https://example.com" },
    {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: "false",
    },
    inherited,
  ];
  const page = await import("../dist/src/page.js");
  for (const partitionKey of keys) {
    reset();
    const malformed = cookie("_ga", ".example.com", { partitionKey });
    mock.cookies = [malformed];
    await fireChanged(malformed);
    assert.deepEqual(mock.removeAttempts, [], "event keeps malformed key");
    assert.equal(page.hasWholeKey(malformed), false);

    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    mock.cookies = [malformed];
    const res = await sendMessage(sweepMsg("example.com", "analytics"));
    assert.deepEqual(res, { removed: 0, kept: 0, failed: 0 });
    assert.deepEqual(mock.removeAttempts, [], "sweep keeps malformed key");
  }
});

test("step 4c D sweep removes ordinary and own copies but not a foreign copy", async () => {
  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const ordinary = cookie("_ga", ".example.com");
  const own = cookie("_ga", ".example.com", {
    partitionKey: {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: false,
    },
  });
  const foreign = cookie("_ga", ".example.com", {
    partitionKey: {
      topLevelSite: "https://other.test",
      hasCrossSiteAncestor: false,
    },
  });
  const otherAncestor = cookie("_ga", ".example.com", {
    partitionKey: {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: true,
    },
  });
  mock.cookies = [ordinary, own, foreign, otherAncestor];

  const result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, { removed: 2, kept: 0, failed: 0 });
  assert.deepEqual(mock.cookies, [foreign, otherAncestor]);
  assert.equal(mock.removeAttempts.length, 2);
  assert.deepEqual(
    mock.removeAttempts[1].partitionKey,
    own.partitionKey
  );
});

test("step 4c E sweep blocks a reach that contains a cookie that stays", async () => {
  reset();
  mockPage({ host: "www.example.com" });
  mock.store.siteChoices = {
    "0": {
      "www.example.com": { analytics: "refuse" },
      ".example.com": { analytics: "allow" },
    },
  };
  const target = cookie("_ga", "www.example.com", { hostOnly: true });
  const parent = cookie("_ga", ".example.com");
  for (const cookies of [[target, parent], [parent, target]]) {
    mock.cookies = cookies.slice();
    const result = await sendMessage(
      sweepMsg("www.example.com", "analytics")
    );
    assert.deepEqual(result, {
      removed: 0,
      kept: 1,
      failed: 0,
      blocked: 1,
    });
    assert.deepEqual(mock.removeAttempts, []);
    mock.removeAttempts.length = 0;
  }

  for (const reverse of [false, true]) {
    reset();
    mockPage({ host: "www.example.com" });
    mock.store.siteChoices = {
      "0": {
        "www.example.com": { analytics: "refuse" },
        ".example.com": { analytics: "refuse" },
      },
    };
    const apex = cookie("_ga", "example.com", { hostOnly: true });
    const shared = cookie("_ga", ".example.com");
    mock.cookies = [apex, shared];
    const blocked = await sendMessage(
      sweepMsg("www.example.com", "analytics")
    );
    assert.deepEqual(
      blocked,
      { removed: 0, kept: 0, failed: 0, blocked: 1 },
      `without www, reverse=${reverse}`
    );
    assert.deepEqual(mock.cookies, [apex, shared]);

    const www = cookie("_ga", "www.example.com", { hostOnly: true });
    mock.cookies = reverse ? [apex, shared, www] : [www, shared, apex];
    const result = await sendMessage(
      sweepMsg("www.example.com", "analytics")
    );
    assert.deepEqual(
      result,
      { removed: 2, kept: 0, failed: 0 },
      `with www, reverse=${reverse}`
    );
    assert.deepEqual(mock.cookies, [apex]);
  }
});

test("step 4c2 E keyed sweeps protect an allowed ordinary parent", async () => {
  for (const reverse of [false, true]) {
    reset();
    mockPage({ host: "www.example.com" });
    mock.store.siteChoices = {
      "0": {
        "www.example.com": { analytics: "refuse" },
        ".example.com": { analytics: "allow" },
      },
    };
    const target = cookie("_ga", "www.example.com", {
      hostOnly: true,
      partitionKey: {
        topLevelSite: "https://example.com",
        hasCrossSiteAncestor: false,
      },
    });
    const parent = cookie("_ga", ".example.com");
    mock.cookies = reverse ? [parent, target] : [target, parent];

    const result = await within(
      sendMessage(sweepMsg("www.example.com", "analytics")),
      `reverse=${reverse}: sweep`
    );
    assert.deepEqual(
      result,
      { removed: 0, kept: 1, failed: 0, blocked: 1 },
      `reverse=${reverse}`
    );
    assert.deepEqual(mock.removeAttempts, [], `reverse=${reverse}`);
    assert.deepEqual(
      mock.cookies,
      reverse ? [parent, target] : [target, parent],
      `reverse=${reverse}`
    );
    assert.deepEqual(
      mock.cookieGetAllCalls,
      [
        { storeId: "0", partitionKey: {} },
        {
          url: "https://www.example.com/",
          name: "_ga",
          storeId: "0",
        },
        {
          url: "https://www.example.com/",
          name: "_ga",
          storeId: "0",
          partitionKey: target.partitionKey,
        },
      ],
      `reverse=${reverse}`
    );
  }

  reset();
  mockPage({ host: "www.example.com" });
  mock.store.siteChoices = {
    "0": {
      "www.example.com": { analytics: "refuse" },
      ".example.com": { analytics: "allow" },
    },
  };
  const allowed = cookie("_ga", ".example.com");
  mock.cookies = [allowed];
  mock.getAllImpl = (details) => {
    if (details.name) throw new Error("allowed cookie was looked up");
    return mock.cookies.slice();
  };
  let result = await within(
    sendMessage(sweepMsg("www.example.com", "analytics")),
    "allowed lookup: sweep"
  );
  assert.deepEqual(result, { removed: 0, kept: 1, failed: 0 });
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [allowed]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
  ]);

  reset();
  mockPage({ host: "example.com" });
  mock.store.policy = { analytics: "refuse" };
  const wrongStore = cookie("_ga", ".example.com", { storeId: "1" });
  mock.cookies = [wrongStore];
  mock.getAllImpl = () => [wrongStore];
  result = await within(
    sendMessage(sweepMsg("example.com", "analytics")),
    "wrong store: sweep"
  );
  assert.deepEqual(result, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [wrongStore]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
  ]);
});

test("step 4c F sweep counts from the final cookie jar", async () => {
  async function setup(name = "_ga") {
    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    const target = cookie(name, ".example.com");
    mock.cookies = [target];
    return target;
  }

  let target = await setup();
  mock.removeImpl = async (details) => ({
    name: details.name,
    url: details.url,
    storeId: details.storeId,
  });
  let result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, { removed: 0, kept: 0, failed: 1 });
  assert.deepEqual(mock.cookies, [target]);

  target = await setup();
  mock.removeImpl = async () => {
    mock.cookies = [];
    return null;
  };
  result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, { removed: 1, kept: 0, failed: 0 });

  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const first = cookie("_ga", ".example.com");
  const second = cookie("_gid", ".example.com");
  mock.cookies = [first, second];
  mock.removeImpl = async (details) => {
    if (details.name === "_ga") throw new Error("remove failed");
    mock.cookies = mock.cookies.filter((item) => item !== second);
    return details;
  };
  result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, { removed: 1, kept: 0, failed: 1 });
  assert.deepEqual(mock.cookies, [first]);

  reset();
  mockPage({ host: "www.example.com" });
  mock.store.siteChoices = {
    "0": {
      "www.example.com": { analytics: "refuse" },
      ".example.com": { analytics: "refuse" },
    },
  };
  const retryHost = cookie("_ga", "www.example.com", { hostOnly: true });
  const retryParent = cookie("_ga", ".example.com");
  mock.cookies = [retryHost, retryParent];
  let throws = 0;
  mock.removeImpl = (details) => {
    if (throws++ === 0) throw new Error("first removal failed");
    mock.cookies = [];
    return details;
  };
  result = await sendMessage(sweepMsg("www.example.com", "analytics"));
  assert.deepEqual(result, { removed: 2, kept: 0, failed: 0 });
  assert.equal(throws, 2);

  target = await setup();
  let reads = 0;
  mock.getAllImpl = (details) => {
    reads++;
    if (reads === 3) throw new Error("last read failed");
    if (details.name) return [target];
    return mock.cookies.slice();
  };
  result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, {
    removed: 0,
    kept: 0,
    failed: 0,
    error: true,
  });

  target = await setup();
  reads = 0;
  mock.getAllImpl = (details) => {
    reads++;
    if (details.name) {
      mock.cookies = [];
      return [];
    }
    return mock.cookies.slice();
  };
  result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, { removed: 0, kept: 0, failed: 0 });
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, []);
});

test("step 4c G a changed choice keeps the cookie and a reach error does not stop the sweep", async () => {
  const stateSnapshot = (keys) => {
    const out = {};
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      if (Object.prototype.hasOwnProperty.call(mock.store, key)) {
        out[key] = deepCopy(mock.store[key]);
      }
    }
    return out;
  };
  const run = async (kind, twin) => {
    reset();
    const target = cookie("_ga", "www.example.com", { hostOnly: true });
    const parent = twin ? cookie("_ga", ".example.com") : null;
    mock.store.siteChoices = {
      "0": {
        "www.example.com": { analytics: "refuse" },
        ...(twin ? { ".example.com": { analytics: "refuse" } } : {}),
      },
    };
    mock.cookies = twin ? [target, parent] : [target];
    let reads = 0;
    mock.getImpl = (keys) => {
      reads++;
      if (reads === 2) {
        if (twin) mock.store.siteChoices["0"][".example.com"].analytics = "allow";
        else mock.store.siteChoices["0"]["www.example.com"].analytics = "allow";
      }
      return stateSnapshot(keys);
    };
    if (kind === "event") {
      await fireChanged(target);
      return { target, parent, result: null };
    }
    mockPage({ host: "www.example.com" });
    const result = await sendMessage(
      sweepMsg("www.example.com", "analytics")
    );
    return { target, parent, result };
  };

  for (const kind of ["event", "sweep"]) {
    for (const twin of [false, true]) {
      const { target, parent, result } = await run(kind, twin);
      assert.deepEqual(mock.removeAttempts, [], `${kind}, twin=${twin}`);
      assert.ok(mock.cookies.includes(target));
      if (parent) assert.ok(mock.cookies.includes(parent));
      if (result) {
        assert.deepEqual(
          result,
          twin
            ? { removed: 0, kept: 1, failed: 0, blocked: 1 }
            : { removed: 0, kept: 0, failed: 0 }
        );
      }
    }
  }

  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const unreadable = cookie("_ga", ".example.com");
  const good = cookie("_gid", ".example.com");
  mock.cookies = [unreadable, good];
  mock.getAllImpl = (details) => {
    if (details.name === "_ga") throw new Error("reach failed");
    if (details.name === "_gid") return [good];
    return mock.cookies.slice();
  };
  const result = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(result, { removed: 1, kept: 0, failed: 1 });
  assert.deepEqual(mock.cookies, [unreadable]);

  reset();
  const eventTarget = cookie("_ga", ".example.com");
  mock.cookies = [eventTarget];
  mock.getAllImpl = () => {
    throw new Error("event reach failed");
  };
  await fireChanged(eventTarget);
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [eventTarget]);
});

test("step 4c fix 1 sweep checks twins in the requested category", async () => {
  const name = "amplitude_id_" + "a".repeat(32) + ".www.example.com";
  for (const reverse of [false, true]) {
    reset();
    mockPage({ host: "www.example.com" });
    mock.store.siteChoices = {
      "0": {
        "www.example.com": { analytics: "refuse", unknown: "refuse" },
        ".example.com": { analytics: "refuse", unknown: "refuse" },
      },
    };
    mock.store.siteChoiceAcks = {
      "0": {
        "www.example.com": { analytics: true, unknown: true },
        ".example.com": { analytics: true, unknown: true },
      },
    };
    const analytics = cookie(name, "www.example.com", { hostOnly: true });
    const unknown = cookie(name, ".example.com");
    mock.cookies = reverse ? [unknown, analytics] : [analytics, unknown];

    const result = await sendMessage(
      sweepMsg("www.example.com", "analytics")
    );
    assert.deepEqual(
      result,
      { removed: 0, kept: 0, failed: 0, blocked: 1 },
      `reverse=${reverse}`
    );
    assert.deepEqual(mock.removeAttempts, [], `reverse=${reverse}`);
    assert.deepEqual(
      new Set(mock.cookies),
      new Set([analytics, unknown]),
      `reverse=${reverse}`
    );
  }
});

test("step 4c2 fix 1 sweep rejects unexpected lock answers", async () => {
  for (const unexpected of [undefined, "unexpected"]) {
    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    const removed = cookie("_ga", ".example.com");
    const kept = cookie("_gid", ".example.com");
    mock.cookies = [removed, kept];
    let lockCalls = 0;
    mock.lockImpl = (_name, callback) => {
      lockCalls++;
      return lockCalls === 1 ? callback() : Promise.resolve(unexpected);
    };

    const label = String(unexpected);
    const result = await within(
      sendMessage(sweepMsg("example.com", "analytics")),
      `${label}: sweep`
    );
    assert.deepEqual(
      result,
      { removed: 1, kept: 0, failed: 0, error: true },
      label
    );
    assert.deepEqual(mock.cookies, [kept], label);
    assert.deepEqual(
      mock.removeAttempts,
      [{ url: "https://example.com/", name: "_ga", storeId: "0" }],
      label
    );
    assert.deepEqual(
      mock.cookieGetAllCalls,
      [
        { storeId: "0", partitionKey: {} },
        { url: "https://example.com/", name: "_ga", storeId: "0" },
        { url: "https://example.com/", name: "_gid", storeId: "0" },
        { storeId: "0", partitionKey: {} },
      ],
      label
    );
  }
});

test("step 4c fix 2 event and sweep serialize the final checks with choice writes", async () => {
  for (const kind of ["event", "sweep"]) {
    reset();
    const host = kind === "event" ? ".example.com" : "example.com";
    mockPage({ host });
    mock.store.siteChoices = {
      "0": {
        "example.com": { analytics: "refuse" },
        ".example.com": { analytics: "refuse" },
      },
    };
    const target = cookie("_ga", ".example.com");
    mock.cookies = [target];
    const oldState = deepCopy({
      siteChoices: mock.store.siteChoices,
    });
    const oldRead = deferred();
    const readingOld = deferred();
    let reads = 0;
    mock.getImpl = (keys) => {
      reads++;
      if (reads === 2) {
        readingOld.resolve();
        return oldRead.promise;
      }
      const out = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (key in mock.store) out[key] = deepCopy(mock.store[key]);
      }
      return out;
    };

    const operation =
      kind === "event"
        ? fireChanged(target)
        : sendMessage(sweepMsg("example.com", "analytics"));
    await readingOld.promise;
    const saving = setSitePolicy(
      place("example.com"),
      "analytics",
      "allow"
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      mock.setCalls.length,
      0,
      `${kind}: a choice write waits for the protected check`
    );

    oldRead.resolve(oldState);
    await operation;
    assert.deepEqual(await saving, { ok: true }, kind);
  }
});

test("step 4c2 fix 2 choice writes wait for removal to settle", async () => {
  for (const kind of ["event", "sweep"]) {
    for (const removalWorks of [true, false]) {
      reset();
      mockPage({ host: "example.com" });
      await setSitePolicy(place("example.com"), "analytics", "refuse", {
        acknowledge: true,
      });
      mock.setCalls = [];
      const target = cookie("_ga", ".example.com");
      mock.cookies = [target];
      const removalStarted = deferred();
      const releaseRemoval = deferred();
      mock.removeImpl = (details) => {
        removalStarted.resolve();
        return releaseRemoval.promise.then(() => {
          if (!removalWorks) throw new Error("removal rejected");
          mock.cookies = [];
          return details;
        });
      };
      const operation =
        kind === "event"
          ? fireChanged(target)
          : sendMessage(sweepMsg("example.com", "analytics"));
      const label = `${kind}, success=${removalWorks}`;
      await within(removalStarted.promise, `${label}: removal start`);

      let saveDone = false;
      const saving = setSitePolicy(
        place("example.com"),
        "analytics",
        "allow"
      ).then((answer) => {
        saveDone = true;
        return answer;
      });
      try {
        await within(
          new Promise((resolve) => setTimeout(resolve, 0)),
          `${label}: save turn`
        );
        assert.equal(saveDone, false, `${label}: save waits`);
        assert.deepEqual(mock.setCalls, [], `${label}: no early write`);
      } finally {
        releaseRemoval.resolve();
      }
      const result = await within(operation, `${label}: operation`);
      assert.deepEqual(await within(saving, `${label}: save`), { ok: true }, label);
      assert.equal(mock.removeAttempts.length, 1, label);
      assert.deepEqual(
        mock.removeAttempts[0],
        {
          url: "https://example.com/",
          name: "_ga",
          storeId: "0",
        },
        label
      );
      assert.deepEqual(
        mock.cookies,
        removalWorks ? [] : [target],
        label
      );
      if (kind === "sweep") {
        assert.deepEqual(
          result,
          removalWorks
            ? { removed: 1, kept: 0, failed: 0 }
            : { removed: 0, kept: 0, failed: 1 },
          label
        );
      } else {
        assert.equal(result, undefined, label);
      }
    }
  }
});

test("step 4c fix 2 an Allow saved before the protected read protects the reach", async () => {
  for (const kind of ["event", "sweep"]) {
    for (const partitioned of [false, true]) {
      reset();
      mockPage({ host: "example.com" });
      await setSitePolicy(place("example.com"), "analytics", "refuse", {
        acknowledge: true,
      });
      const partitionKey = partitioned
        ? {
            topLevelSite: "https://example.com",
            hasCrossSiteAncestor: false,
          }
        : undefined;
      const target = cookie("_ga", ".example.com", { partitionKey });
      const twin = cookie("_ga", "example.com", { hostOnly: true });
      mock.cookies = [target, twin];
      const readingReach = deferred();
      const releaseReach = deferred();
      let held = false;
      mock.getAllImpl = async (details) => {
        if (
          details.name &&
          !details.partitionKey &&
          !held
        ) {
          held = true;
          readingReach.resolve();
          await releaseReach.promise;
        }
        const rows = mock.cookies;
        return rows.filter((row) => {
          if (details.name) {
            if (details.partitionKey) {
              return row.partitionKey === partitionKey;
            }
            return !row.partitionKey;
          }
          return true;
        });
      };

      const operation =
        kind === "event"
          ? fireChanged(target)
          : sendMessage(sweepMsg("example.com", "analytics"));
      await readingReach.promise;
      assert.deepEqual(
        await setSitePolicy(place("example.com"), "analytics", "allow"),
        { ok: true }
      );
      releaseReach.resolve();
      const result = await operation;

      assert.deepEqual(mock.removeAttempts, [], `${kind}, partitioned=${partitioned}`);
      assert.deepEqual(mock.cookies, [target, twin]);
      if (kind === "sweep") {
        assert.deepEqual(
          result,
          { removed: 0, kept: 0, failed: 0 },
          `partitioned=${partitioned}`
        );
      }
    }
  }
});

test("step 4c fix 3 unchecked sweep rows fail while they are still present", async () => {
  for (const lookup of ["error", "missing"]) {
    reset();
    mockPage({ host: "example.com" });
    await setSitePolicy(place("example.com"), "analytics", "refuse", {
      acknowledge: true,
    });
    const target = cookie("_ga", ".example.com");
    mock.cookies = [target];
    let reads = 0;
    mock.getAllImpl = (details) => {
      if (details.name) {
        reads++;
        if (lookup === "error") throw new Error("reach failed");
        return [];
      }
      return mock.cookies.slice();
    };

    const result = await sendMessage(
      sweepMsg("example.com", "analytics")
    );
    assert.deepEqual(
      result,
      { removed: 0, kept: 0, failed: 1 },
      lookup
    );
    assert.equal(reads, 1, lookup);
    assert.equal(
      mock.cookieGetAllCalls.at(-1).partitionKey &&
        Object.keys(mock.cookieGetAllCalls.at(-1).partitionKey).length,
      0,
      `${lookup}: final jar read`
    );
    assert.deepEqual(mock.removeAttempts, [], lookup);
    assert.deepEqual(mock.cookies, [target], lookup);
  }
});

test("step 4c fix 4 overlapping sweep reaches count each identity once", async () => {
  for (const reverse of [false, true]) {
    for (const removalWorks of [true, false]) {
      reset();
      mockPage({ host: "www.example.com" });
      mock.store.siteChoices = {
        "0": {
          "www.example.com": { analytics: "refuse" },
          ".example.com": { analytics: "allow" },
        },
      };
      const host = cookie("_ga", "www.example.com", { hostOnly: true });
      const parent = cookie("_ga", ".example.com");
      mock.cookies = reverse ? [parent, host] : [host, parent];
      let reads = 0;
      mock.getImpl = (keys) => {
        reads++;
        if (reads === 2) {
          mock.store.siteChoices["0"][".example.com"].analytics = "refuse";
        }
        const out = {};
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (key in mock.store) out[key] = deepCopy(mock.store[key]);
        }
        return out;
      };
      if (!removalWorks) {
        mock.removeImpl = async (details) => details;
      }

      const result = await sendMessage(
        sweepMsg("www.example.com", "analytics")
      );
      assert.deepEqual(
        result,
        removalWorks
          ? { removed: 2, kept: 0, failed: 0 }
          : { removed: 0, kept: 0, failed: 2 },
        `reverse=${reverse}, removalWorks=${removalWorks}`
      );
      assert.deepEqual(
        mock.cookies,
        removalWorks ? [] : reverse ? [parent, host] : [host, parent],
        `reverse=${reverse}, removalWorks=${removalWorks}`
      );
    }
  }
});

test("step 4c I a missing target or foreign store in reach never removes", async () => {
  reset();
  const target = cookie("_ga", ".example.com", { path: "/account" });
  mock.cookies = [target];
  mock.getAllImpl = () => [];
  await fireChanged(target);
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [target]);

  reset();
  const otherStore = cookie("_ga", ".example.com", { storeId: "1" });
  const current = cookie("_ga", ".example.com");
  mock.cookies = [current];
  mock.getAllImpl = () => [otherStore];
  await fireChanged(current);
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [current]);

  reset();
  const synthetic = cookie("_ga", ".example.com", { path: "/a/../b" });
  const visible = cookie("_ga", ".example.com");
  mock.cookies = [synthetic, visible];
  await fireChanged(synthetic);
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [synthetic, visible]);
});

test("step 4c M event read errors and a wrong key type always keep", async () => {
  reset();
  const target = cookie("_ga", ".example.com");
  mock.cookies = [target];
  mock.getImpl = () => {
    throw new Error("choices unavailable");
  };
  await fireChanged(target);
  assert.deepEqual(mock.removeAttempts, []);
  assert.deepEqual(mock.cookies, [target]);

  mock.getImpl = null;
  const state = await getState();
  const info = classify(cookie("_ga", ".example.com"));
  assert.equal(
    storage.decide(state, { storeId: "0", key: 42 }, info).action,
    "keep"
  );
});

test("step 4c J random jars keep safe cookies and count the real removals", async () => {
  let seed = 0x4c4c4c4c;
  const random = (limit) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
  const cookieId = (item) =>
    JSON.stringify([
      item.storeId,
      item.name,
      item.domain,
      item.hostOnly,
      item.path,
      item.partitionKey?.topLevelSite,
      item.partitionKey?.hasCrossSiteAncestor,
    ]);
  const ownKey = {
    topLevelSite: "https://example.com",
    hasCrossSiteAncestor: false,
  };
  const foreignKey = {
    topLevelSite: "https://other.test",
    hasCrossSiteAncestor: false,
  };
  const paths = ["/", "/account", "/account/profile"];
  const domains = [
    ["www.example.com", true],
    [".www.example.com", false],
    [".example.com", false],
    ["example.com", true],
  ];
  const seenHosts = new Set();
  const seenChoices = new Set();
  const seenCases = new Set();
  const run = async (items, parentChoice) => {
    reset();
    mockPage({ host: "www.example.com" });
    const own = { "www.example.com": { analytics: "refuse" } };
    if (parentChoice !== "default") {
      own[".example.com"] = { analytics: parentChoice };
    }
    mock.store.siteChoices = { "0": own };
    mock.cookies = items.slice();
    const result = await sendMessage(
      sweepMsg("www.example.com", "analytics")
    );
    return {
      result,
      remaining: mock.cookies.map(cookieId).sort(),
      attempts: mock.removeAttempts.length,
    };
  };

  const start = performance.now();
  for (let index = 0; index < 2000; index++) {
    const [domain, hostOnly] = domains[random(domains.length)];
    seenHosts.add(domain);
    const trigger = cookie("_ga", domain, {
      hostOnly,
      path: paths[random(paths.length)],
    });
    let parentPath = paths[random(paths.length)];
    if (
      domain === ".example.com" &&
      hostOnly === false &&
      parentPath === trigger.path
    ) {
      parentPath =
        paths[(paths.indexOf(parentPath) + 1) % paths.length];
    }
    const parent = cookie("_ga", ".example.com", {
      hostOnly: false,
      path: parentPath,
    });
    const own = cookie("_gid", ".example.com", {
      hostOnly: false,
      path: paths[random(paths.length)],
      partitionKey: ownKey,
    });
    const foreign = cookie("_gid", ".example.com", {
      hostOnly: false,
      path: paths[random(paths.length)],
      partitionKey: foreignKey,
    });
    const malformed = cookie("_clsk", ".example.com", {
      hostOnly: false,
      partitionKey: { topLevelSite: "https://www.example.com" },
    });
    const outside = cookie("_ga", "other.test", { hostOnly: true });
    const items = [trigger, parent, own, foreign, malformed, outside];
    assert.equal(
      new Set(items.map(cookieId)).size,
      items.length,
      `unique identities ${index}`
    );
    const parentChoice = ["allow", "refuse", "default"][random(3)];
    seenChoices.add(parentChoice);
    const forward = await run(items, parentChoice);
    const reverse = await run(items.slice().reverse(), parentChoice);
    assert.deepEqual(reverse.result, forward.result, `result ${index}`);
    assert.deepEqual(reverse.remaining, forward.remaining, `jar ${index}`);
    assert.equal(
      forward.result.removed,
      items.length - forward.remaining.length,
      `count ${index}`
    );
    assert.equal(
      forward.result.failed,
      0,
      `unexpected failure ${index}`
    );
    assert.ok(
      forward.remaining.includes(cookieId(foreign)),
      `foreign ${index}`
    );
    assert.ok(
      forward.remaining.includes(cookieId(malformed)),
      `malformed ${index}`
    );
    assert.ok(
      forward.remaining.includes(cookieId(outside)),
      `outside ${index}`
    );
    if (parentChoice === "allow") {
      assert.ok(
        forward.remaining.includes(cookieId(parent)),
        `allowed parent ${index}`
      );
    }
    if (parentChoice !== "refuse") {
      assert.ok(
        forward.remaining.includes(cookieId(parent)),
        `${parentChoice} parent ${index}`
      );
      assert.ok(
        forward.remaining.includes(cookieId(own)),
        `${parentChoice} own ${index}`
      );
    }
    if (
      domain === ".www.example.com" ||
      domain === "example.com" ||
      (domain === ".example.com" && parentChoice !== "refuse")
    ) {
      assert.ok(
        forward.remaining.includes(cookieId(trigger)),
        `${domain}/${parentChoice} trigger ${index}`
      );
    }
    seenCases.add(`${domain}/${parentChoice}`);
  }
  assert.deepEqual(
    [...seenHosts].sort(),
    domains.map(([domain]) => domain).sort()
  );
  assert.deepEqual([...seenChoices].sort(), ["allow", "default", "refuse"]);
  assert.deepEqual(
    [...seenCases].sort(),
    domains
      .flatMap(([domain]) =>
        ["allow", "default", "refuse"].map((choice) => `${domain}/${choice}`)
      )
      .sort()
  );
  assert.ok(performance.now() - start < 5000, "random jars stay under five seconds");
});

test("step 4b worker removes whole-key partitioned writes and still keeps an ordinary-only removal scoped", async () => {
  for (const [label, partitionKey] of [
    ["own", { topLevelSite: "https://example.com", hasCrossSiteAncestor: false }],
    ["foreign", { topLevelSite: "https://other.test", hasCrossSiteAncestor: false }],
  ]) {
    reset();
    const ordinary = cookie("_ga", ".example.com");
    const separate = cookie("_ga", ".example.com", { partitionKey });
    mock.cookies = [ordinary, separate];
    await fireChanged(separate);
    assert.deepEqual(mock.cookies, [], `${label}: whole reach goes`);
    assert.equal(mock.removeAttempts.length, 1, `${label}: one removal`);
    assert.deepEqual(
      mock.removeAttempts[0].partitionKey,
      partitionKey,
      `${label}: key kept`
    );
  }

  reset();
  const ordinaryWithOdd = cookie("_ga", ".example.com");
  const odd = cookie("_ga", ".example.com", { partitionKey: {} });
  mock.cookies = [ordinaryWithOdd, odd];
  await fireChanged(odd);
  assert.deepEqual(mock.removeAttempts, [], "empty key: no removal");
  assert.equal(mock.cookies.length, 2, "empty key: both stay");

  reset();
  const ordinary = cookie("_ga", ".example.com");
  const separate = cookie("_ga", ".example.com", {
    partitionKey: {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: false,
    },
  });
  mock.cookies = [ordinary, separate];
  await fireChanged(ordinary);
  assert.deepEqual(mock.removed, ["_ga"]);
  assert.equal(mock.cookies.length, 1);
  assert.equal(mock.cookies[0], separate);
});

test("step 4b sweep reads ordinary and whole-key reaches in order", async () => {
  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const ordinary = cookie("_ga", ".example.com");
  const separate = cookie("_gid", ".example.com", {
    partitionKey: {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: false,
    },
  });
  mock.cookies = [ordinary, separate];
  let res = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 2, kept: 0, failed: 0 });
  assert.deepEqual(mock.cookies, []);
  assert.equal(
    mock.removeAttempts.some(
      (attempt) =>
        attempt.partitionKey?.topLevelSite === "https://example.com"
    ),
    true
  );

  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const ordinary2 = cookie("_ga", ".example.com");
  const separate2 = cookie("_gid", ".example.com", {
    partitionKey: {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: false,
    },
  });
  mock.cookies = [ordinary2, separate2];
  res = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 2, kept: 0, failed: 0 });
  assert.deepEqual(mock.cookies, []);
  assert.deepEqual(mock.removeAttempts, [
    { url: "https://example.com/", name: "_ga", storeId: "0" },
    {
      url: "https://example.com/",
      name: "_gid",
      storeId: "0",
      partitionKey: separate2.partitionKey,
    },
  ]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
    { url: "https://example.com/", name: "_ga", storeId: "0" },
    { url: "https://example.com/", name: "_gid", storeId: "0" },
    {
      url: "https://example.com/",
      name: "_gid",
      storeId: "0",
      partitionKey: separate2.partitionKey,
    },
    { storeId: "0", partitionKey: {} },
  ]);

  reset();
  mockPage({ host: "example.com" });
  await setSitePolicy(place("example.com"), "analytics", "refuse", {
    acknowledge: true,
  });
  const foreign = cookie("_gid", ".example.com", {
    partitionKey: {
      topLevelSite: "https://other.test",
      hasCrossSiteAncestor: false,
    },
  });
  const keyedFirst = cookie("_gid", ".example.com", {
    partitionKey: {
      topLevelSite: "https://example.com",
      hasCrossSiteAncestor: false,
    },
  });
  const ordinaryLast = cookie("_ga", ".example.com");
  mock.cookies = [foreign, keyedFirst, ordinaryLast];
  res = await sendMessage(sweepMsg("example.com", "analytics"));
  assert.deepEqual(res, { removed: 2, kept: 0, failed: 0 });
  assert.deepEqual(mock.cookies, [foreign]);
  assert.deepEqual(mock.cookieGetAllCalls, [
    { storeId: "0", partitionKey: {} },
    { url: "https://example.com/", name: "_gid", storeId: "0" },
    {
      url: "https://example.com/",
      name: "_gid",
      storeId: "0",
      partitionKey: keyedFirst.partitionKey,
    },
    { url: "https://example.com/", name: "_ga", storeId: "0" },
    { storeId: "0", partitionKey: {} },
  ]);
});

test("secondary sign-in name and unrelated Microsoft lookalike",()=>{
  for(const [name,host] of [["HSID","unrelated.example"],["ESTSAUTH","login.microsoftonline.tenant-1.example.com"]]){
    const v=classify(cookie(name,host));assert.equal(v.owner,null);assert.match(v.desc,/Here it may/);
    assert.deepEqual([v.category,v.source,v.inferred],["necessary","exact",false]);
  }
});
