// What is saved after "Follow", and how it is deleted. All texts are invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mock, reset } from "./helpers.mjs";
import { addressToFollow, deleteEverything, findFollowed, follow, getFollowed, getVersions, saveVersion, unfollow } from "../dist/src/follow.js";

const reading = (text = "We keep data.") => ({
  ok: true, url: "https://a.test/p", title: "Policy", lang: "en", hiddenText: false, gaps: true, blocks: [{ kind: "paragraph", text }],
});
const A = "https://a.test/p";
const KB = 1024;

test("step 9a only a plain address can be followed", () => {
  for (const [url, address] of [
    ["https://a.test/privacy", "https://a.test/privacy"],
    ["http://a.test:8080/p/#top", "http://a.test:8080/p/"],
    ["https://A.test", "https://a.test/"],
    ["https://a.test/p?x=1", null], ["https://a.test/p?", null], ["https://a.test/p#x?y", "https://a.test/p"],
    ["https://a.test/#/privacy", null], ["https://a.test/#!privacy", null],
    ["https://me:pw@a.test/p", null], ["https://me@a.test/p", null],
    ["file:///p", null], ["chrome://settings/", null], ["no address", null],
    ["https://a.test/" + "x".repeat(1985), "https://a.test/" + "x".repeat(1985)], ["https://a.test/" + "x".repeat(1986), null],
  ]) assert.equal(addressToFollow(url), address, url.slice(0, 40));
});

test("step 9a a policy is saved once, in one record, and never replaced", async () => {
  reset();
  mock.store = { autoReject: false, other: 1 };
  assert.equal(await findFollowed(A), null);
  assert.deepEqual(await follow(A, reading(), 5), { ok: true });
  assert.deepEqual(mock.store, {
    autoReject: false, other: 1,
    ["followed:" + A]: { title: "Policy", versions: [{ at: 5, blocks: reading().blocks, hiddenText: false, gaps: true }] },
  });
  assert.equal(mock.setCalls.length, 1);
  assert.deepEqual(await follow(A, reading("New text."), 6), { ok: false, error: "already" });
  assert.equal(mock.setCalls.length, 1);
  assert.deepEqual(await findFollowed(A), { address: A, title: "Policy", at: 5 });
  assert.equal(await findFollowed(A + "2"), null);
  assert.deepEqual(await unfollow(A), { ok: true });
  assert.deepEqual(mock.store, { autoReject: false, other: 1 });
});

test("step 9a two saves at the same time keep both, or only the first of one address", async () => {
  reset();
  assert.deepEqual(await Promise.all([follow(A, reading(), 1), follow("https://b.test/", reading(), 2), follow(A, reading(), 3)]), [
    { ok: true }, { ok: true }, { ok: false, error: "already" },
  ]);
  assert.deepEqual((await getFollowed()).map(({ address, at }) => [address, at]), [[A, 1], ["https://b.test/", 2]]);
});

test("step 9a the limits count bytes, and nothing is cut or thrown out", async () => {
  reset();
  const size = (record) => new TextEncoder().encode(JSON.stringify(["followed:" + A, record])).length;
  await follow(A, reading(""), 1);
  const empty = size(mock.store["followed:" + A]);
  await unfollow(A);
  // "€" has three bytes and one character.
  const euros = Math.floor((256 * KB - empty) / 3);
  const fits = "€".repeat(euros) + "x".repeat(256 * KB - empty - euros * 3);
  assert.deepEqual(await follow(A, reading(fits + "x"), 1), { ok: false, error: "too-big" });
  assert.deepEqual(mock.store, {});
  assert.deepEqual(await follow(A, reading(fits), 1), { ok: true });
  assert.equal(size(mock.store["followed:" + A]), 256 * KB);
  for (let i = 1; i < 20; i++) assert.deepEqual(await follow(`https://${String.fromCharCode(97 + i)}.test/p`, reading(fits), 1), { ok: true });
  const before = Object.keys(mock.store).length;
  assert.deepEqual(await follow("https://z.test/", reading("x"), 1), { ok: false, error: "full" });
  assert.equal(Object.keys(mock.store).length, before);
});

test("step 9a without a lock nothing is saved or deleted", async () => {
  reset();
  await follow(A, reading(), 1);
  const { navigator } = globalThis;
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true });
  try {
    for (const run of [() => follow(A + "2", reading(), 1), () => unfollow(A), deleteEverything]) {
      assert.deepEqual(await run(), { ok: false, error: "lock-unavailable" });
    }
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true, writable: true });
  }
  assert.deepEqual(Object.keys(mock.store), ["followed:" + A]);
  assert.deepEqual(await deleteEverything(), { ok: true });
  assert.deepEqual(mock.store, {});
});

test("step 9a review an address with a session, a mail address or a code cannot be followed", () => {
  for (const path of [
    "privacy;jsessionid=DEMO4711", "members/jo%40example.test/privacy", "members/jo@example.test/privacy", "privacy%3Fid%3Ddemo", "privacy&id=7", "id=7/privacy",
    "privacy%", "privacy%E0%A4", "a%2525b", "s/a8f3k2m9q7x1z5w4/privacy", "s/0123456789abcdef0123456789abcdef/p", "u/123e4567-e89b-12d3-a456-426614174000/p", "privacy%0Ax",
  ]) assert.equal(addressToFollow("https://a.test/" + path), null, path);
  for (const path of [
    "en-us/legal/privacy-policy-2024", "hc/en-us/articles/360012345678-Privacy-Policy", "wiki/Policy:Privacy_policy", "pol%C3%ADtica-de-privacidade",
    "privacy.html", "a%20b/", "internationalisation/privacystatement",
  ]) assert.equal(addressToFollow("https://a.test/" + path), "https://a.test/" + path, path);
  assert.equal(addressToFollow("https://:demo@a.test/p"), null, "only a password");
  assert.equal(addressToFollow("https://a.test/p#top?visitor=7"), A);
});

test("step 9a review a damaged record is never replaced, and a wrong date is said to be unknown", async () => {
  reset();
  mock.store = { ["followed:" + A]: null };
  assert.deepEqual(await follow(A, reading(), 1), { ok: false, error: "already" });
  assert.deepEqual(mock.store, { ["followed:" + A]: null });
  mock.store = { ["followed:" + A]: { title: "P", versions: [{ at: 1e20 }] } };
  assert.deepEqual(await findFollowed(A), { address: A, title: "P", at: null });
});

test("step 9a review the limit for all counts every byte of every key, and saves one of two last ones", async () => {
  reset();
  const size = (key, record) => new TextEncoder().encode(JSON.stringify([key, record])).length;
  // Many small records with long keys: a wrong key length would show.
  for (let i = 0; i < 20; i++) mock.store[`followed:https://a.test/${"k".repeat(1900)}${i}`] = "x".repeat(200 * KB);
  const key = "followed:https://b.test/p";
  const used = Object.entries(mock.store).reduce((sum, [one, record]) => sum + size(one, record), 0);
  await follow("https://b.test/p", reading(""), 1);
  const empty = size(key, mock.store[key]);
  await unfollow("https://b.test/p");
  let left = 5 * KB * KB - used - empty;
  for (let i = 0; left > 200 * KB; i++) {
    const name = `followed:https://c.test/${i}`;
    mock.store[name] = "y".repeat(100 * KB);
    left -= size(name, mock.store[name]);
  }
  const before = JSON.stringify(mock.store);
  assert.deepEqual(await follow("https://b.test/p", reading("z".repeat(left + 1)), 1), { ok: false, error: "full" });
  assert.equal(JSON.stringify(mock.store), before);
  const last = await Promise.all(["b", "d"].map((host) => follow(`https://${host}.test/p`, reading("z".repeat(left)), 1)));
  assert.deepEqual(last, [{ ok: true }, { ok: false, error: "full" }]);
  delete mock.store[key];
  assert.equal(JSON.stringify(mock.store), before, "the others are as they were");
});

test("step 9b a new version keeps the one before it and nothing older", async () => {
  reset();
  const textsOf = async () => (await getVersions(A)).map(({ at, blocks }) => [at, blocks[0].text]);
  assert.deepEqual(await getVersions(A), []);
  assert.deepEqual(await saveVersion(A, reading("One."), 1, 1), { ok: false, error: "other-version" }, "not followed");
  assert.deepEqual(mock.store, {});
  await follow(A, reading("One."), 1);
  assert.deepEqual(await saveVersion(A, { ...reading("Two."), title: "New title", hiddenText: true }, 2, 1), { ok: true });
  assert.deepEqual(await textsOf(), [[1, "One."], [2, "Two."]]);
  assert.deepEqual(await findFollowed(A), { address: A, title: "New title", at: 2 });
  assert.equal((await getVersions(A))[1].hiddenText, true);
  assert.deepEqual(await saveVersion(A, reading("Three."), 3, 2), { ok: true });
  assert.deepEqual(await textsOf(), [[2, "Two."], [3, "Three."]]);
  assert.deepEqual(await saveVersion(A, reading("Old popup."), 4, 2), { ok: false, error: "other-version" });
  assert.deepEqual(await textsOf(), [[2, "Two."], [3, "Three."]]);
  const both = await Promise.all([saveVersion(A, reading("Left."), 5, 3), saveVersion(A, reading("Right."), 6, 3)]);
  assert.deepEqual(both, [{ ok: true }, { ok: false, error: "other-version" }]);
  assert.deepEqual(await textsOf(), [[3, "Three."], [5, "Left."]]);
});

test("step 9b a version that does not fit changes nothing", async () => {
  reset();
  await follow(A, reading("One."), 1);
  const before = JSON.stringify(mock.store);
  assert.deepEqual(await saveVersion(A, reading("x".repeat(256 * KB)), 2, 1), { ok: false, error: "too-big" });
  assert.equal(JSON.stringify(mock.store), before);
  assert.deepEqual(await saveVersion(A, reading("x".repeat(250 * KB)), 2, 1), { ok: true });
  assert.deepEqual(await saveVersion(A, reading("y".repeat(250 * KB)), 3, 2), { ok: true }, "two big versions fit");
  for (let i = 0; i < 18; i++) mock.store[`followed:https://b.test/${i}`] = "z".repeat(250 * KB);
  const full = JSON.stringify(mock.store);
  assert.deepEqual(await saveVersion(A, reading("w".repeat(255 * KB)), 4, 3), { ok: true }, "its own old size does not count");
  mock.store["followed:https://b.test/18"] = "z".repeat(120 * KB);
  const fuller = JSON.stringify(mock.store);
  assert.notEqual(full, fuller);
  assert.deepEqual(await saveVersion(A, reading("v".repeat(255 * KB)), 5, 4), { ok: false, error: "full" });
  assert.equal(JSON.stringify(mock.store), fuller);
});

test("step 9b a damaged copy is not compared and not replaced", async () => {
  const good = { at: 1, blocks: [{ kind: "paragraph", text: "x" }] };
  for (const record of [
    null, "x", {}, { versions: [] }, { versions: [null] }, { versions: [{ at: "1", blocks: [] }] }, { versions: [{ at: 1e20, blocks: [] }] },
    { versions: [{ at: 1, blocks: "x" }] }, { versions: [{ at: 1, blocks: [null] }] }, { versions: [{ at: 1, blocks: [{ kind: "x", text: "x" }] }] },
    { versions: [{ at: 1, blocks: [{ kind: "item", text: 1 }] }] }, { versions: [good, good, good] },
  ]) {
    reset();
    mock.store = { ["followed:" + A]: record };
    assert.deepEqual(await getVersions(A), [], JSON.stringify(record));
    assert.deepEqual(await saveVersion(A, reading(), 2, 1), { ok: false, error: "other-version" });
    assert.deepEqual(mock.store, { ["followed:" + A]: record });
  }
});
