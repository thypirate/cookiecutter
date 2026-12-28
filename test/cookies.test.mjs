// Behavioural tests for the cookie layer, driving the REAL src modules against
// a mock browser API. Covers the four requirements:
//   1. The user is told, in clear terms, what each cookie / CMP does.
//   2. Intrusive cookies (and the intrusive categories) are refused by default.
//   3. When the user accepts (allow), the cookie is kept.
//   4. When the user rejects, the cookie is deleted.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mock,
  reset,
  fireChanged,
  sendMessage,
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
const { classify, CATEGORIES } = await import("../src/cookie-db.js");
const {
  decisionFor,
  getState,
  setSitePolicy,
  setGlobalPolicy,
  clearSitePolicy,
  DEFAULT_POLICY,
} = await import("../src/storage.js");
await import("../src/background.js");

test.beforeEach(() => reset());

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
  await setSitePolicy("example.com", "analytics", "allow");
  await setSitePolicy("example.com", "social", "allow");
  const state = await getState();
  assert.equal(decisionFor(state, "example.com", "analytics"), "allow");
  assert.equal(decisionFor(state, "example.com", "social"), "allow");
  assert.equal(decisionFor(state, "example.com", "advertising"), "refuse");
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
  assert.equal(decisionFor(state, "example.com", "analytics"), "allow");
  assert.equal(decisionFor(state, "example.com", "social"), "allow");
  assert.equal(decisionFor(state, "example.com", "advertising"), "refuse");
});

test("site names constructor, __proto__ and toString are stored as own properties", async () => {
  for (const name of ["constructor", "__proto__", "toString"]) {
    await setSitePolicy(name, "analytics", "allow");
    const state = await getState();
    assert.equal(decisionFor(state, name, "analytics"), "allow", name);
    assert.equal(decisionFor(state, name, "advertising"), "refuse", name);
    assert.equal(
      decisionFor(state, name, "toString"),
      undefined,
      `${name}: no inherited category`
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(mock.store.sites, name),
      true,
      `${name}: own site key`
    );
  }
  const state = await getState();
  assert.equal(decisionFor(state, "example.com", "analytics"), "refuse");
  await clearSitePolicy("__proto__");
  const after = await getState();
  assert.equal(decisionFor(after, "__proto__", "analytics"), "refuse");
  assert.equal(decisionFor(after, "constructor", "analytics"), "allow");
});

test("worker defaults: known vendor tracker deleted; login, li_at and unknown kept", async () => {
  await fireChanged(cookie("_ga_AB12CD34EF", ".example.com"));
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
  await fireChanged(cookie("_ga", ".news.example.com"));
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
  await setSitePolicy("example.com", "analytics", "allow");
  const state = await getState();
  assert.equal(decisionFor(state, "example.com", "analytics"), "allow");

  await fireChanged(cookie("_ga", ".example.com"));
  assert.deepEqual(mock.removed, [], "allowed analytics cookie survives");
});

test("a per-site allow does not leak to other sites", async () => {
  await setSitePolicy("example.com", "analytics", "allow");
  const state = await getState();
  assert.equal(decisionFor(state, "other.com", "analytics"), "refuse");

  await fireChanged(cookie("_ga", ".other.com"));
  assert.deepEqual(mock.removed, ["_ga"], "other site still rejects");
});

// ── Requirement 4 (retroactive): rejecting sweeps already-stored cookies ────
test("switching a site to Refuse sweeps cookies already in the jar", async () => {
  // User had allowed analytics and a cookie accumulated...
  await setSitePolicy("example.com", "analytics", "allow");
  mock.cookies = [
    cookie("_ga", ".example.com"),
    cookie("_gid", ".example.com"),
    cookie("sessionid", ".example.com"), // necessary — must stay
    cookie("_ga", ".unrelated.com"), // different site — must stay
  ];
  // ...now they change their mind and Refuse.
  await setSitePolicy("example.com", "analytics", "refuse");
  const res = await sendMessage({ type: "sweep", domain: "example.com" });

  assert.equal(res.removed, 2, "both example.com analytics cookies removed");
  assert.deepEqual(mock.removed.sort(), ["_ga", "_gid"]);
  const left = mock.cookies.map((c) => `${c.name}@${c.domain}`).sort();
  assert.deepEqual(left, ["_ga@.unrelated.com", "sessionid@.example.com"]);
});
