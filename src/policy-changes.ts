// Compares two saved texts of one policy, sentence by sentence. Pure: text in,
// text out. It says what differs, never what a company does.
import { splitSentences, type PolicyPart, type Verdict } from "./policy-rules.js";

export type PolicyChanges = {
  changed: { before: string; after: string }[];
  added: string[];
  removed: string[];
  // Sentences that are in both texts.
  same: number;
  // The same sentences, but in another order.
  moved: boolean;
};
// "none": we found no sentence about the topic.
export type TopicChange = { title: string; before: Verdict | "none" | null; after: Verdict | "none" | null };

// Two sentences belong together when they share most of their words, and when no
// other sentence fits almost as well.
const ALIKE = 0.65;
const LEAD = 0.1;
// Above this many pairs we do not look for changed sentences: they are then shown
// as new and as gone.
const MAX_PAIRS = 4_000_000;
const MAX_TEXT = 400;
const CUT = "… (longer on the page)";

function sentencesOf(blocks: TextBlock[]): string[] {
  return blocks.flatMap(({ text }) => splitSentences(text.split(/\s+/).join(" ").trim())).filter(Boolean);
}

// Other quote marks are not a change.
function keyOf(text: string): string {
  return text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
}

function wordsOf(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu));
}

// What is left when each sentence of one text is taken out of the other once.
function without(texts: string[], others: string[]): string[] {
  const count = new Map<string, number>();
  for (const text of others) count.set(keyOf(text), (count.get(keyOf(text)) ?? 0) + 1);
  return texts.filter((text) => {
    const left = count.get(keyOf(text)) ?? 0;
    if (left) count.set(keyOf(text), left - 1);
    return !left;
  });
}

type Best = { at: number; score: number; second: number };

function keepBest(best: Best, at: number, score: number): void {
  if (score > best.score) Object.assign(best, { at, score, second: best.score });
  else if (score > best.second) best.second = score;
}

// For each old sentence the new one that it became, or -1.
function pairUp(old: string[], now: string[]): number[] {
  if (old.length * now.length > MAX_PAIRS) return old.map(() => -1);
  const start = (): Best => ({ at: -1, score: 0, second: 0 });
  const bestNow = old.map(start);
  const bestOld = now.map(start);
  const nowWords = now.map(wordsOf);
  // Which new sentences have a word.
  const places = new Map<string, number[]>();
  nowWords.forEach((words, at) => {
    for (const word of words) {
      const list = places.get(word);
      if (list) list.push(at);
      else places.set(word, [at]);
    }
  });
  old.forEach((text, from) => {
    const words = wordsOf(text);
    const shared = new Map<number, number>();
    for (const word of words) for (const at of places.get(word) ?? []) shared.set(at, (shared.get(at) ?? 0) + 1);
    for (const [at, count] of shared) {
      const score = (2 * count) / (words.size + nowWords[at]!.size);
      keepBest(bestNow[from]!, at, score);
      keepBest(bestOld[at]!, from, score);
    }
  });
  const clear = ({ score, second }: Best) => score >= ALIKE && score - second >= LEAD;
  return bestNow.map((best, from) => {
    const back = bestOld[best.at];
    return back && back.at === from && clear(best) && clear(back) ? best.at : -1;
  });
}

// Shows at least everything from "first" to "last".
function cutAt(text: string, first: number, last: number): string {
  if (text.length <= MAX_TEXT) return text;
  const from = first < MAX_TEXT - 100 ? 0 : first - 100;
  const to = Math.max(from + MAX_TEXT, last + 100);
  return (from ? "… " : "") + text.slice(from, to) + (to < text.length ? CUT : "");
}

// A long sentence is cut before the first and after the last difference, never between.
function cutPair(before: string, after: string): { before: string; after: string } {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { before: cutAt(before, start, before.length - end), after: cutAt(after, start, after.length - end) };
}

export function comparePolicies(before: TextBlock[], after: TextBlock[]): PolicyChanges {
  const old = sentencesOf(before);
  const now = sentencesOf(after);
  const gone = without(old, now);
  const fresh = without(now, old);
  const pairs = pairUp(gone, fresh);
  const used = new Set(pairs);
  return {
    changed: pairs.flatMap((at, from) => (at < 0 ? [] : [cutPair(gone[from]!, fresh[at]!)])),
    added: fresh.filter((_, at) => !used.has(at)).map((text) => cutAt(text, 0, 0)),
    removed: gone.filter((_, from) => pairs[from]! < 0).map((text) => cutAt(text, 0, 0)),
    same: old.length - gone.length,
    moved: !gone.length && !fresh.length && old.some((text, at) => keyOf(text) !== keyOf(now[at]!)),
  };
}

// The topics that sound different now, or that only one of the texts has.
export function compareTopics(before: PolicyPart[], after: PolicyPart[]): TopicChange[] {
  const read = (parts: PolicyPart[]) => new Map(parts.flatMap(({ topics }) => topics.map(({ title, verdict }) => [title, verdict] as const)));
  const [old, now] = [read(before), read(after)];
  return [...new Set([...old.keys(), ...now.keys()])]
    .map((title) => ({ title, before: old.has(title) ? old.get(title)! : "none", after: now.has(title) ? now.get(title)! : "none" }) as const)
    .filter((one) => one.before !== one.after);
}
