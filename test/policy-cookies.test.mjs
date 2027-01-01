// Cookie names in the text of a policy. All names and texts here are invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findCookieNames } from "../dist/src/policy-cookies.js";

const P = (text) => ({ kind: "paragraph", text });
const H = (text) => ({ kind: "heading", text });
const row = (number, ...cells) => cells.map((text, at) => ({ kind: "cell", text, row: number, ...(at ? {} : { first: true }) }));
const one = (name, ...blocks) => findCookieNames([name], blocks.flat().map((b) => (typeof b === "string" ? P(b) : b)))[0];

test("step 8d a whole name is found, a part of another name is not", () => {
  for (const [name, found, text] of [
    ["_ga", "name", "We set _ga."],
    ["_ga", "name", "We set “_ga”, (_gid) and more."],
    ["_ga", "name", "_ga: counts visits"],
    ["_ga", "name", "_ga-"],
    ["_ga", "none", "We set _gat and _ga_ABC."],
    ["_ga", "none", "We set my_ga and x-_ga."],
    ["_ga", "none", "We load _ga.js and _ga-id."],
    ["_ga", "none", "We set _GA."],
    ["_ga", "name", "We set _gat, then _ga too."],
    ["visitor7", "name", "The cookie visitor7 keeps you signed in."],
    ["_ga", "name", "See _ga[1] and cookies/_ga."],
    ["OptanonConsent", "name", "OptanonConsent saves your answer."],
    ["a+b(c)*_$", "name", "We set a+b(c)*_$ here."],
    ["a.c_", "none", "We set abc_ here."],
    ["constructor_", "none", "We build things."],
    ["long_name", "name", "We set long\u00AD_\u200Bname here."],
    ["_gé", "none", "We set _géo."],
  ]) assert.equal(one(name, text).found, found, `${name}: ${text}`);
});

test("step 8d a form with a placeholder fits only a longer name", () => {
  for (const [name, found, text] of [
    ["_ga_AB12", "pattern", "We set _ga_*."],
    ["_ga_AB12", "pattern", "_ga_#"],
    ["_ga_AB12", "pattern", "_ga_XXXX keeps the state"],
    ["_ga_AB12", "pattern", "_ga_xxx"],
    ["_ga_AB12", "pattern", "_ga_<container id>"],
    ["_ga_AB12", "pattern", "_ga_{id}"],
    ["_ga_AB12", "pattern", "_ga_[id]"],
    ["_pk_id.1.ab", "pattern", "_pk_id.*"],
    ["_ga_AB12", "none", "_ga_[…]"],
    ["_ga_AB12", "none", "_ga_x"],
    ["_ga_AB12", "none", "_ga_xxl is a size"],
    ["_ga_AB12", "none", "_ga_*_old"],
    ["_ga_AB12", "none", "my_ga_*"],
    ["_ga_AB12", "none", "_ga_CD34"],
    ["x".repeat(57) + "_ga_AB12", "none", "x".repeat(90) + "_ga_*"],
    ["x".repeat(56) + "_ga_AB12", "pattern", "x".repeat(56) + "_ga_*"],
    ["_ga_AB12", "none", "_ga*"],
    ["ab_cd", "none", "ab_*"],
    ["_ga_", "none", "_ga_*"],
    ["_ga_AB12", "name", "We set _ga_* and _ga_AB12."],
  ]) assert.equal(one(name, text).found, found, `${name}: ${text}`);
});

test("step 8d a name that can be a word counts only alone at the start of a row", () => {
  for (const name of ["session", "Consent", "CONSENT", "opt-out", "id", "24", "_a"]) {
    assert.equal(one(name, row(1, name, "Keeps something")).found, "name", name);
    assert.equal(one(name, `Here ${name} is a word.`).found, "word", name);
    assert.equal(one(name, row(1, "_ga", name)).found, "word", `${name} in the second cell`);
    assert.equal(one(name, H(name)).found, "word", `${name} as a heading`);
    assert.equal(one(name, row(1, `${name} cookies`, "x")).found, "word", `${name} with other words`);
    assert.equal(one(name, "Nothing at all.").found, "none", name);
  }
  assert.equal(one("session", "The Session ends.").found, "word");
  assert.equal(one("session", "Sessions end.").found, "none");
  assert.deepEqual(one("session", "Cookies are small. A session ends."), { name: "session", found: "word", quote: ["A session ends."] });
});

test("step 8d the quote is the row, the heading with its text, or one sentence", () => {
  const table = [...row(1, "Name", "Purpose"), ...row(2, "_ga", "Counts visits", "2 years"), ...row(3, "_fbp", "Shows ads")];
  assert.deepEqual(one("_ga", "We use _ga for statistics.", table).quote, ["_ga", "Counts visits", "2 years"], "a table comes first");
  assert.deepEqual(one("_fbp", table).quote, ["_fbp", "Shows ads"]);
  assert.deepEqual(one("_ga", "We like visits. We set _ga. We rest.").quote, ["We set _ga."]);
  assert.deepEqual(one("_ga_AB12", "We like visits. We set _ga_*. We rest.").quote, ["We set _ga_*."]);
  assert.deepEqual(one("_ga", H("_ga"), "Counts visits.", "More.").quote, ["_ga", "Counts visits."]);
  assert.deepEqual(one("_ga", H("_ga"), H("_gid")).quote, ["_ga"]);
  assert.deepEqual(one("_ga", { kind: "cell", text: "_ga" }, { kind: "cell", text: "Other table" }).quote, ["_ga"], "cells without a row");
  assert.deepEqual(one("_ga", row(1, "a", "b", "c", "d", "e", "We rest. We set _ga.")).quote, ["We set _ga."], "a page in one row");
  const long = "_ga " + "x".repeat(500);
  assert.deepEqual(one("_ga", long).quote, [long.slice(0, 400) + "… (longer on the page)"]);
  assert.deepEqual(one("_ga", row(1, "_ga", "1", "2", "3", "4")).quote, ["_ga", "1", "2", "3", "4"]);
  assert.deepEqual(one("_ga", row(1, "_ga", "1", "2", "3", "4", "5")).quote, ["_ga", "1", "2", "3", "4", "… (longer on the page)"]);
});

test("step 8d each name is answered once, in order, also on a very long page", () => {
  assert.deepEqual(findCookieNames(["b_1", "a_1", "b_1", ""], [P("a_1")]).map(({ name, found }) => [name, found]), [["b_1", "none"], ["a_1", "name"]]);
  assert.deepEqual(findCookieNames([], [P("a_1")]), []);
  const names = Array.from({ length: 180 }, (_, i) => (i % 3 ? `_a_-_-_-_-_-_-_-_-_${i}` : "word".repeat(i % 5 + 1)));
  const blocks = Array.from({ length: 1000 }, () => P("_a_-_-_-_-_-_-_-_- word ".repeat(21)));
  blocks.push(P("_".repeat(20_000)), P("a_".repeat(10_000) + "*"), P("<".repeat(20_000)));
  const start = performance.now();
  findCookieNames(names, blocks);
  const time = performance.now() - start;
  assert.ok(time < 5000, `${Math.round(time)} ms`);
});

test("step 8d review a name inside a longer name is never called named", () => {
  for (const text of ["_ga--old", "x.._ga", "_ga+beta", "_ga\u200DX", "_ga\u{10400}", "_ga\u0301", "_gaé", "é_ga", "x*_ga", "_ga.-js"]) {
    assert.equal(one("_ga", `We set ${text} here.`).found, "none", text);
  }
  for (const text of ["_ga*", "_ga+", "*_ga", "#_ga"]) assert.equal(one("_ga", `We set ${text} here.`).found, "word", text);
  for (const text of ["_ga", "_ga.", "_ga...", "_\uFEFFga", "(_ga)", "_ga/_gid"]) assert.equal(one("_ga", `We set ${text} here.`).found, "name", text);
  assert.equal(one("_ga", "We set _ga* and _ga.").found, "name");
});

test("step 8d review ordinary and well-known words are not called named", () => {
  for (const [name, text] of [
    ["3rd", "We share data with 3rd parties."], ["iPhone", "Open your iPhone settings."], ["JavaScript", "Turn on JavaScript."],
    ["sid7", "The cookie sid7 is short."], ["YouTube", "We show YouTube videos."],
  ]) assert.equal(one(name, text).found, "word", name);
  const cells = [{ kind: "cell", text: "session", row: 1 }, { kind: "cell", text: "Length", row: 1 }];
  assert.equal(one("session", cells).found, "word", "the reader did not mark it as a first cell");
  assert.equal(one("session", row(1, "Session", "x")).found, "word", "other capitals");
});

test("step 8d review a placeholder must be one", () => {
  for (const [found, text] of [
    ["none", "_ga_[ ]"], ["none", "_ga_[see our policy]"], ["none", "_ga_[1]"], ["none", "_ga_*+old"], ["none", "_ga_<br>"],
    ["none", "x_ga_*"], ["none", "_ga_<paid>"],
    ["pattern", "_ga_<your container id>"], ["pattern", "_ga_{UUID}"], ["pattern", "other_*, _ga_*"], ["pattern", "_ga_[property-id]."],
  ]) assert.equal(one("_ga_AB12", `We set ${text} here.`).found, found, text);
});

test("step 8d review a quote has the name and only its own row", () => {
  const sixth = [...row(1, "a", "b", "c", "d", "e"), { kind: "heading", text: "_sixth", row: 1 }];
  assert.deepEqual(one("_sixth", sixth, "_fifth stores email.").quote, ["_sixth"]);
  assert.deepEqual(one("_ga", H("_ga"), [{ kind: "paragraph", text: "In a table.", row: 2 }]).quote, ["_ga"]);
  const long = "We set " + "your data and our records ".repeat(17) + " then _tail. " + "More.";
  const late = one("_tail", long).quote;
  assert.equal(late.length, 1);
  assert.match(late[0], /^… .*then _tail\.$/);
  const cell = one("_tail", row(1, "x ".repeat(300) + "_tail " + "y ".repeat(300), "2 years")).quote;
  assert.match(cell[0], /^… .*_tail .*… \(longer on the page\)$/);
  const form = one("_ga_AB12", "word ".repeat(100) + "_ga_* fits").quote;
  assert.match(form[0], /^… .*_ga_\* fits$/);
  const huge = "_" + "n".repeat(600);
  assert.ok(one(huge, `We set ${huge} here.`).quote[0].includes(huge));
});

test("step 9a review a name joined to other letters by any sign is not called named", () => {
  for (const text of ["_key!old", "_key^beta", "_key|new", "old|_key", "x!_key"]) assert.equal(one("_key", `We set ${text} here.`).found, "word", text);
  for (const text of ["_key!", "_key | _other", "_key, _other", "“_key”", "_key/_other", "_key…", "_key — one year"]) assert.equal(one("_key", `We set ${text} here.`).found, "name", text);
});

test("step 9a review a placeholder with something joined to it is another one", () => {
  for (const [found, text] of [
    ["none", "other+_name_*"], ["none", "other|_name_*"], ["none", "_name_*|old"], ["none", "my_name_*"], ["none", "x!_name_<id>"],
    ["pattern", "_name_*"], ["pattern", "“_name_*”"], ["pattern", "+ _name_*"], ["pattern", "_name_*!"],
  ]) assert.equal(one("_name_AB", `We set ${text} here.`).found, found, text);
  assert.equal(one("x_ga_AB", "We set _ga_* here.").found, "none", "the form must fit from the start");
  const cells = row(1, "a", "b", "c", "d", "_fifth");
  assert.deepEqual(one("_fifth", cells).quote, ["a", "b", "c", "d", "_fifth"]);
});
