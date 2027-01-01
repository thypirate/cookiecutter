// Looks for the names of a site's cookies in the text of its policy page.
// Pure: names and text in, matches out. It says where a name is, never what
// the cookie really does.
import { splitSentences } from "./policy-rules.js";

// name: the whole name is there. pattern: a form such as "_ga_*" fits it.
// word: the letters are there, but they can be an ordinary word. none: not there.
export type CookieMatch = { name: string; found: "name" | "pattern" | "word" | "none"; quote: string[] };

const MAX_QUOTE = 400;
const MAX_CELLS = 5;
// Characters that browsers do not show inside a long name.
const INVISIBLE = /\p{Cf}+/gu;
const ENDS_IN_NAME = /[\p{L}\p{N}\p{M}_]$/u;
const STARTS_AS_NAME = /^[\p{L}\p{N}\p{M}_]/u;
// "_ga_*", "_ga_#", "_ga_xxxx", "_ga_<id>", "_ga_{id}", "_ga_[id]". The part
// before the placeholder ends in "_", "-" or "." and has at least 4 characters.
// Words in brackets must say that they stand for something, such as an id.
const STANDS_FOR =
  "[\\p{L}\\p{N} _-]{0,30}(?<![\\p{L}\\p{N}])(?:id|uid|uuid|guid|ids|name|number|key|hash|code|token|domain|site|host|property|container|measurement|stream|random|string|value|x+|n)";
// A sign that joins two parts. Spaces, brackets, quotes and commas do not.
const JOINS = "[^\\s\\p{L}\\p{N}\\p{M}_,;:()\"'“”‘’«»<>\\[\\]{}/\\\\…—–·•、。]";
const PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}\\p{M}_.-])(?<![\\p{L}\\p{N}\\p{M}_]${JOINS}{1,9})` +
    "([\\p{L}\\p{N}_.-]{3,60}[_.-])" +
    `(?:\\*|#|x{2,}|X{2,}|<${STANDS_FOR}>|\\{${STANDS_FOR}\\}|\\[${STANDS_FOR}\\])` +
    `(?!(?:${JOINS}|[<{\\[]){0,9}` +
    "[\\p{L}\\p{N}\\p{M}_])",
  "giu"
);
// Well-known names that are written like a cookie name.
const BRANDS = /^(?:javascript|typescript|whatsapp|wordpress|doubleclick|cloudflare|tripadvisor|soundcloud|brightcove)$/i;

// "session", "Consent", "iPhone" or "3rd" can be ordinary words. "_ga" cannot.
function isOrdinary(name: string): boolean {
  if (name.length < 3) return true;
  if (name.includes("_")) return false;
  const mixed = (/\p{L}/u.test(name) && /\d/.test(name)) || /\p{Ll}\p{Lu}/u.test(name);
  return !mixed || name.length < 8 || BRANDS.test(name);
}

// Where something is in a text: start and end.
type Place = [start: number, end: number];
type Find = (text: string) => Place | null;

const JOINED_BEFORE = new RegExp(`${JOINS}+$`, "u");
const JOINED_AFTER = new RegExp(`^${JOINS}+`, "u");

// yes: the whole name. maybe: a sign is joined to it, such as a footnote star.
// no: it is a part of a longer name.
function wholeAt(text: string, start: number, end: number): "yes" | "maybe" | "no" {
  const before = text.slice(Math.max(0, start - 20), start);
  const after = text.slice(end, end + 20);
  if (ENDS_IN_NAME.test(before.replace(/[-.+*#~$&%=@]+$/, ""))) return "no";
  if (STARTS_AS_NAME.test(after.replace(/^[-.+*#~$&%=@]+/, ""))) return "no";
  // "_ga|_gid" can be a list, "_ga!old" one name. We cannot tell.
  if (ENDS_IN_NAME.test(before.replace(JOINED_BEFORE, "")) || STARTS_AS_NAME.test(after.replace(JOINED_AFTER, ""))) return "maybe";
  // "_ga_*" stands for longer names than "_ga_".
  if (/^[*#<{[]/.test(after) && /[_.-]$/.test(text.slice(start, end))) return "no";
  if (/^[-.]+[*#<{[]/.test(after)) return "no";
  return /[+*#~$&%=@]$/.test(before) || /^[-.]*[+*#~$&%=@]/.test(after) ? "maybe" : "yes";
}

function placeOf(text: string, name: string, whole: "yes" | "maybe"): Place | null {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (wholeAt(text, at, at + name.length) === whole) return [at, at + name.length];
  }
  return null;
}

const CUT = "… (longer on the page)";

// Cuts a long text around the place that matters.
function shorten(text: string, [start, end]: Place = [0, 0]): string {
  if (text.length <= MAX_QUOTE) return text;
  const from = end <= MAX_QUOTE ? 0 : Math.max(0, start - 100);
  const to = Math.max(from + MAX_QUOTE, end);
  return (from ? "… " : "") + text.slice(from, to) + (to < text.length ? CUT : "");
}

// A table row, a heading with the text below it, or one sentence.
function quoteAt(blocks: TextBlock[], at: number, find: Find): string[] {
  const block = blocks[at]!;
  const around = (text: string) => shorten(text, find(text) ?? undefined);
  const row = block.row ? blocks.filter((one) => one.row === block.row) : [];
  const place = row.indexOf(block);
  // Some pages put all their text in one row. Then the sentence says more.
  if (place >= 0 && place < MAX_CELLS) {
    const cells = row.slice(0, MAX_CELLS).map((cell, index) => (index === place ? around(cell.text) : shorten(cell.text)));
    return row.length > MAX_CELLS ? [...cells, CUT] : cells;
  }
  const next = blocks[at + 1];
  if (!block.row && block.kind === "heading" && next?.kind === "paragraph" && !next.row) {
    return [around(block.text), shorten(next.text)];
  }
  return [around(splitSentences(block.text).find(find) ?? block.text)];
}

function matchOf(name: string, blocks: TextBlock[], patternsIn: (text: string) => Pattern[]): CookieMatch {
  const search = (find: Find, found: CookieMatch["found"]): CookieMatch | null => {
    // A table says the most about a cookie.
    let at = blocks.findIndex(({ row, text }) => row && find(text));
    if (at < 0) at = blocks.findIndex(({ text }) => find(text));
    return at < 0 ? null : { name, found, quote: quoteAt(blocks, at, find) };
  };
  const none: CookieMatch = { name, found: "none", quote: [] };
  if (isOrdinary(name)) {
    // It counts only alone in the first cell of a table row.
    const first = blocks.findIndex((block) => block.first && block.text === name);
    if (first >= 0) return { name, found: "name", quote: quoteAt(blocks, first, () => [0, name.length]) };
    const lower = name.toLowerCase();
    const find: Find = (text) => placeOf(text.toLowerCase(), lower, "yes") ?? placeOf(text.toLowerCase(), lower, "maybe");
    return search(find, "word") ?? none;
  }
  return (
    search((text) => placeOf(text, name, "yes"), "name") ??
    search(
      (text) => patternsIn(text).find(({ prefix }) => name.length > prefix.length && name.startsWith(prefix))?.place ?? null,
      "pattern"
    ) ??
    search((text) => placeOf(text, name, "maybe"), "word") ??
    none
  );
}

type Pattern = { prefix: string; place: Place };

export function findCookieNames(names: string[], blocks: TextBlock[]): CookieMatch[] {
  const clean = blocks.map((block) => ({ ...block, text: block.text.replace(INVISIBLE, "") }));
  // Each text is searched once for placeholders, not once for each cookie.
  const known = new Map<string, Pattern[]>();
  const patternsIn = (text: string) => {
    const before = known.get(text);
    if (before) return before;
    const patterns = [...text.matchAll(PATTERN)].map(
      (match): Pattern => ({ prefix: match[1] ?? "", place: [match.index, match.index + match[0].length] })
    );
    known.set(text, patterns);
    return patterns;
  };
  return [...new Set(names)].filter(Boolean).map((name) => matchOf(name, clean, patternsIn));
}
