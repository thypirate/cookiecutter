// Compares two texts of one policy. All texts are invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { comparePolicies, compareTopics } from "../dist/src/policy-changes.js";

const blocks = (...texts) => texts.map((text) => ({ kind: "paragraph", text }));
const diff = (before, after) => comparePolicies(blocks(...before), blocks(...after));
const SAME = "We keep your data safe.";

test("step 9b the same text has no changes, also with other spaces, quotes or order", () => {
  const text = ["We don't sell your data. We say “no”.", SAME, "Write to us."];
  for (const [other, moved] of [[text, false], [["Write to us.", ...text.slice(0, 2)], true], [["We don’t sell\u00a0 your data.", 'We say "no".  ' + SAME, "Write to us."], false]]) {
    assert.deepEqual(diff(text, other), { changed: [], added: [], removed: [], same: 4, moved });
  }
});

test("step 9b small changes that matter are shown, as before and now", () => {
  for (const [before, after] of [
    ["We share usage data with our partners.", "We share usage data with selected partners."],
    ["We do not sell your personal data to anyone.", "We sell your personal data to anyone."],
    ["We keep your personal data for 12 months after you leave.", "We keep your personal data for 24 months after you leave."],
    ["We may share your data with partners in the EU.", "We may share your data with partners in the US."],
  ]) {
    assert.deepEqual(diff([before, SAME], [SAME, after]), { changed: [{ before, after }], added: [], removed: [], same: 1, moved: false }, after);
  }
  assert.deepEqual(diff(["WE sell it all."], ["We sell it all."]).changed.length, 1, "capitals count");
});

test("step 9b a sentence that fits nothing, or two things, is new and gone", () => {
  const before = "We keep data for 12 months.";
  const after = "We keep data as long as needed.";
  assert.deepEqual(diff([before], [after]), { changed: [], added: [after], removed: [before], same: 0, moved: false });
  const two = ["We share usage data with new partners.", "We share usage data with old partners."];
  const one = "We share usage data with our partners.";
  assert.deepEqual(diff([one], two), { changed: [], added: two, removed: [one], same: 0, moved: false }, "one became two");
  assert.deepEqual(diff(two, [one]), { changed: [], added: [one], removed: two, same: 0, moved: false }, "two became one");
  assert.deepEqual(diff([], [SAME]), { changed: [], added: [SAME], removed: [], same: 0, moved: false });
  assert.deepEqual(diff(["!!! ???"], ["…"]), { changed: [], added: ["…"], removed: ["!!! ???"], same: 0, moved: false }, "no words");
});

test("step 9b a repeated sentence counts as often as it is there", () => {
  assert.deepEqual(diff([SAME, SAME], [SAME]), { changed: [], added: [], removed: [SAME], same: 1, moved: false });
  assert.deepEqual(diff([SAME], [SAME, SAME, SAME]), { changed: [], added: [SAME, SAME], removed: [], same: 1, moved: false });
});

test("step 9b a long sentence is cut around the change", () => {
  const long = (word) => "We use your data " + "for this and that and ".repeat(40) + `for ${word} and ` + "for more things and ".repeat(40) + "no more.";
  const [{ before, after }] = diff([long("games")], [long("ads")]).changed;
  assert.match(before, /^… .*for games and .*… \(longer on the page\)$/);
  assert.match(after, /^… .*for ads and .*… \(longer on the page\)$/);
  assert.ok(before.length < 450);
  const [added] = diff([], [long("ads")]).added;
  assert.match(added, /^We use your data .*… \(longer on the page\)$/);
});

test("step 9b a second change far behind in a long sentence is not cut away", () => {
  const long = (one, two) => `We use ${one} ` + "for this and that and ".repeat(40) + `we ${two} sell it ` + "for more things and ".repeat(40) + "no more.";
  const [{ before, after }] = diff([long("games", "never")], [long("ads", "also")]).changed;
  assert.match(before, /^We use games .*we never sell it .*… \(longer on the page\)$/);
  assert.match(after, /^We use ads .*we also sell it .*… \(longer on the page\)$/);
  assert.ok(before.length < 1100);
});

test("step 9b two big texts are compared fast", () => {
  const big = (word) => Array.from({ length: 1900 }, (_, i) => `We use the data ${word}${i} of you for the ${word} and ${i % 50} our ${word}${i * 7} partners.`);
  const start = performance.now();
  const { changed, added, removed } = diff(big("red"), big("blue"));
  assert.equal(changed.length * 2 + added.length + removed.length, 3800);
  const huge = Array.from({ length: 2500 }, (_, i) => `Alpha${i} beta${i} gamma${i} delta${i}`);
  assert.equal(diff(huge, huge.map((text) => text + " more")).changed.length, 0, "too many pairs: no search");
  assert.equal(diff(huge.slice(0, 1500), huge.slice(0, 1500).map((text) => text + " more")).changed.length, 1500);
  const time = performance.now() - start;
  assert.ok(time < 8000, `${Math.round(time)} ms`);
});

test("step 9b topics that sound different are named", () => {
  const part = (...topics) => [{ title: "P", topics: topics.map(([title, verdict]) => ({ title, verdict })) }];
  assert.deepEqual(compareTopics(part(["A", "no"], ["B", "yes"], ["C", null], ["D", null]), part(["A", "unclear"], ["B", "yes"], ["C", null], ["E", "maybe"])), [
    { title: "A", before: "no", after: "unclear" }, { title: "D", before: null, after: "none" }, { title: "E", before: "none", after: "maybe" },
  ]);
});
