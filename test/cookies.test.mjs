// Behavioural tests for the cookie layer, driving the REAL src modules against
// a mock browser API. Covers the four requirements:
//   1. The user is told, in clear terms, what each cookie / CMP does.
//   2. Intrusive cookies (and the intrusive categories) are refused by default.
//   3. When the user accepts (allow), the cookie is kept.
//   4. When the user rejects, the cookie is deleted.
import test from "node:test";
import assert from "node:assert/strict";
import { mock, reset, fireChanged, sendMessage, cookie } from "./helpers.mjs";

// Import after helpers.mjs has installed globalThis.chrome. Importing
// background.js also registers its cookies.onChanged + runtime.onMessage
// listeners against the mock (a one-time side effect).
const { classify, CATEGORIES } = await import("../src/cookie-db.js");
const { decisionFor, getState, setSitePolicy, DEFAULT_POLICY } = await import(
  "../src/storage.js"
);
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
  // Spelled out: the four intrusive buckets are refused.
  assert.equal(DEFAULT_POLICY.analytics, "refuse");
  assert.equal(DEFAULT_POLICY.advertising, "refuse");
  assert.equal(DEFAULT_POLICY.social, "refuse");
  assert.equal(DEFAULT_POLICY.unknown, "refuse");
  // ...and the non-intrusive ones (incl. consent cookies) are allowed.
  assert.equal(DEFAULT_POLICY.necessary, "allow");
  assert.equal(DEFAULT_POLICY.functional, "allow");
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
