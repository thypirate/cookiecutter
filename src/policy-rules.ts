// Sorts the sentences of a privacy or cookie policy by topic. Pure: text in, text out.
// Fixed rules cannot know what a company does. So this file never says that.
// It says how a sentence sounds, and the popup always shows that sentence.

export type Sound = "yes" | "maybe" | "limited" | "no" | "unclear";
// "partly": a plain no, and other sentences that we cannot tell.
export type Verdict = Sound | "partly";
// Excerpts are exact pieces of the page. Two pieces may have other text between them.
export type PolicySentence = { excerpts: string[]; sound: Sound | null };
export type PolicyTopic = {
  title: string;
  about: string;
  verdict: Verdict | null;
  sentences: PolicySentence[];
  more: number;
};
export type PolicyPart = { title: string; topics: PolicyTopic[] };
export type PolicyExplanation =
  | { ok: false; reason: "language" | "not-a-policy" }
  | { ok: true; parts: PolicyPart[]; notFound: string[] };

type Statement = { text: string; excerpts: string[]; heading: boolean; certain: boolean };
type Patterns = { does: RegExp; denies: RegExp; deniesFully: RegExp };
type Topic = {
  title: string;
  // What the topic means for the reader. True for every site.
  about: string;
  // A sentence belongs to the topic when all of these fit.
  words: RegExp[];
  patterns?: (subject: string) => Patterns;
};

const GAP = "[…]";
const MAX_SENTENCE = 700;
const MAX_SHOWN = 3;
const MAX_LEVEL = 5;

// ---------- Is it English, and is it a policy? ----------

// Without words that Dutch or German also have, such as "we", "of", "in" and "is".
const COMMON_WORDS = new Set(
  "the and to you your are this that with our may not by from it have can how any other about their which these such do sell".split(" ")
);

// The lang attribute can be wrong, so the words decide, sentence by sentence.
function isEnglish(blocks: TextBlock[]): boolean {
  let all = 0;
  let foreign = 0;
  for (const { text } of blocks) {
    for (const sentence of splitSentences(text)) {
      const words = sentence.toLowerCase().match(/\p{L}+/gu) || [];
      const letters = words.join("").length;
      const unspaced = letters > 40 && letters / words.length > 15;
      if (words.length < 8 && !unspaced) continue;
      all += letters;
      const common = words.filter((word) => COMMON_WORDS.has(word)).length;
      if (common / words.length < 0.08) foreign += letters;
    }
  }
  return all > 0 && foreign / all < 0.2;
}

function isPolicy(blocks: TextBlock[]): boolean {
  const sign = /\bprivacy\b|\bpersonal (?:data|information)\b|\bcookie (?:policy|notice|statement|settings)\b|\b(?:use|uses|using) cookies\b/gi;
  let signs = 0;
  for (const { text } of blocks) signs += (text.match(sign) || []).length;
  return signs >= 2;
}

// ---------- Sentences ----------

const ABBREVIATION = /(?:\b(?:e\.g|i\.e|etc|inc|ltd|corp|co|llc|no|vs|approx|art|sec|dr|mr|ms|mrs|st|u\.s|u\.k|e\.u)|\b[A-Z])\.$/i;
// Such a sentence changes the one before it, so both stay together.
const TURN = /^["'“‘([]*(?:however|but|except\w*|unless|that said|nevertheless|otherwise|elsewhere|only|instead|there (?:is|are) (?:\w+ )?exceptions?|(?:the|one|an|our) exceptions?|(?:this|these|that|those|the above) (?:do not|does not|excludes?|statements?|sentences?|claims?|is not|are not|is false|is wrong))\b/i;

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const piece of text.split(/(?<=[.!?]["'”’)\]]{0,2})\s+(?=["'“‘([]{0,2}[\p{Lu}\d])/u)) {
    if (out.length && (open || TURN.test(piece))) out[out.length - 1] += " " + piece;
    else out.push(piece);
    open = ABBREVIATION.test(piece);
  }
  return out;
}

// Straight quotes for the rules. The reader of the popup sees the original.
function plain(text: string): string {
  return text
    .split(/[’‘]/).join("'")
    .split(/[“”"]/).join("")
    .split(/\s+/).join(" ")
    .trim();
}

// What someone else says: “We do not sell your data.”
const QUOTED = /[“"][^“”"]*\s[^“”"]*\s[^“”"]*\s[^“”"]*[”"]/;
// A heading such as "For residents of Vermont only" limits what is below it.
const LIMITING = /\b(?:only|residents?|if|when|unless|except\w*|examples?|exercise|false|children|minors?|not)\b/i;

function unanswered(question: string[]): Statement {
  return { text: plain(question.join(" ")), excerpts: question, heading: false, certain: false };
}

function statementsOf(blocks: TextBlock[]): Statement[] {
  const out: Statement[] = [];
  // leads[0] is the line before the list, leads[1] the item above a list inside it.
  let leads: string[] = [];
  let question: string[] = [];
  let limited = false;
  blocks.forEach(({ kind, text, level: depth = 1 }, at) => {
    const inList = kind === "item";
    const level = Math.min(depth, MAX_LEVEL);
    const next = blocks[at + 1];
    leads = inList ? leads.slice(0, level) : [];
    if (kind === "heading") limited = LIMITING.test(text);
    const sentences = splitSentences(text);
    const opensList = next?.kind === "item" && (inList ? (next.level ?? 1) > level : text.endsWith(":"));
    sentences.forEach((sentence, index) => {
      const before = out[out.length - 1];
      if (index === 0 && before && !leads.length && TURN.test(sentence)) {
        before.excerpts.push(sentence);
        before.text += " " + plain(sentence);
        // It can also open a list: "However, in these cases:".
        if (!opensList || sentences.length > 1) return;
      }
      if (opensList && index === sentences.length - 1 && sentence.length <= MAX_SENTENCE && level < MAX_LEVEL) {
        // Half a sentence: it is read together with each item of its list.
        leads[inList ? level : 0] = sentence;
        return;
      }
      const above = inList && index === 0 ? leads.filter(Boolean) : [];
      const excerpts = [...question, ...above, sentence];
      const asked = question;
      question = [];
      // A question says nothing without its answer.
      if (sentence.endsWith("?")) {
        if (asked.length) out.push(unanswered(asked));
        question = [...above, sentence];
        return;
      }
      const length = excerpts.reduce((sum, one) => sum + one.length, 0);
      const claim = [...above.map((lead) => lead.split(/:$/).join("")), sentence].join(" ");
      out.push({
        text: plain([...asked, claim].join(" ")),
        excerpts,
        heading: kind === "heading",
        // A table cell means little without its row and column.
        certain: kind !== "cell" && !asked.length && !limited && depth <= MAX_LEVEL && length <= MAX_SENTENCE && !QUOTED.test(claim) && !claim.includes(GAP),
      });
    });
  });
  if (question.length) out.push(unanswered(question));
  return out;
}

// ---------- How a sentence sounds ----------

const ADVERBS = "(?:(?:also|always|currently|sometimes|generally|typically|usually|only|then|both|automatically|directly|further|knowingly|intentionally) ){0,2}";
const MODAL = "(?:(?:may|might|can|could|will|would|shall|must|need to|have to|has to) )?";
const NOT = "(?:(?:do|does|will|would|shall|can) (?:not|never)|(?:don|doesn|won|wouldn|can)'t|cannot|never)";
// Other verbs of the same list: "sell, rent or share".
const BEFORE = "(?:[a-z]+(?:,|,? (?:or|and|and/or)) ){0,6}";
const AFTER = "(?:(?:,|,? (?:or|and|and/or)) [a-z]+){0,6}";
const WHOLE = "any|of|your|our|the|this|that|these|user|users|users'|user's|customer|customers|customer's|personal|personally|identifiable|individual";
const KINDS = `(?:${WHOLE}|all|some|certain|such|private|sensitive|usage|account|covered|collected) `;
// "Your data", but not "your data plan".
const END_OF_DATA = "(?= (?:to|with|for|and|or|from|in|when|about|that|as|we|by|through|at|on|under|if|only|outside|so|because|including|such|via|using|during|within|between|among)\\b|[^\\w\\s-]|$)";
const SOME_DATA = `(?:${KINDS}){0,6}(?:data|information|details)${END_OF_DATA}`;
const ALL_DATA = `(?:(?:${WHOLE}) ){0,6}(?:data|information|details)${END_OF_DATA}`;
const YOUR_DATA = `(?=(?:${KINDS}){0,6}(?:data|information|details) about you\\b|(?:[a-z']+ ){0,5}(?:your|personal|user|users'|user's|customer|customer's|sensitive) )${SOME_DATA}`;
// A plain no ends here. Anything more is a limit or a detail.
const FULL_END = "(?:,? (?:or|and) [a-z]+)?(?: (?:to|with) (?:any |other )?(?:third parties|third party|anyone|anybody|others|companies|organi[sz]ations))?(?:,? (?:ever|at all|in any way|for any reason|under any circumstances)|,? (?:-|–|—) ever)*[.!]?$";

const MAYBE = /\b(?:if|unless|before|after|until|once|whether|whenever|when|where|only|however|except\w*|depending|may|might|could|can|should|will|would|shall|plan|starting|soon)\b|\bother than\b|\bin (?:some|certain|limited) |\bwith(?:out)? your (?:prior |explicit |express )?(?:consent|permission)|\bfrom time to time\b|\bas (?:needed|necessary|required|permitted)\b/i;
// Words that can turn a sentence around, or say that it is about something else.
const DOUBT = /\b(?:say|says|said|tells?|claims?|claimed|promises?|promised|think|believe|assume|suggest|deny|denies|myth|lie|rumou?rs?|wrong|false|untrue|incorrect|imagine|hypothetical|examples?|exercise)\b/i;
const OTHER = /\bnon-?personal\w*|\banonym\w+|\baggregated?\b|\bde-?identified\b|\bhow (?:we|your|they|it)\b|\babout our\b|\bwith you\b/i;
const NEGATIVE = /\b(?:not|never|no|none|neither|nor|without|cannot|stops?|prevents?|prohibit\w*|forbid\w*|refus\w+|reject\w*|block\w*|disabl\w+|exclud\w+|avoid|unable|instead|rather|nobody|nothing|no-one|remov\w+|delet\w+|filter\w*|hid(?:e|es|ing)|limit\w*|reduc\w+|protect\w*)\b|n't\b/i;

// "We sell your data" and its denials.
function byVerb(verb: string, others: string, data: string, reversed = false) {
  return (subject: string): Patterns => {
    const verbs = `${BEFORE}(?:${others ? `${verb}|${others}` : verb})${AFTER}`;
    const active = `\\b${subject} ${MODAL}${ADVERBS}${verbs} ${data}`;
    return {
      does: new RegExp(
        reversed ? `${active}|\\b(?:data|information) (?:that )?${subject} ${MODAL}${ADVERBS}${verbs}\\b` : active,
        "i"
      ),
      denies: new RegExp(`\\b${subject} ${NOT} ${ADVERBS}${verbs} ${SOME_DATA}`, "i"),
      deniesFully: new RegExp(`^${subject} ${NOT} ${BEFORE}(?:${verb})${AFTER} ${ALL_DATA}${FULL_END}`, "i"),
    };
  };
}

// "We use ... for <topic>". `yes` and `full` are what a plain yes and a plain no
// look like after the verb. `words` only name the topic.
function byUse(uses: string, words: string, yes: string, full: string) {
  return (subject: string): Patterns => {
    const verbs = `${BEFORE}(?:${uses})${AFTER}`;
    return {
      does: new RegExp(`\\b${subject} ${MODAL}${ADVERBS}${verbs} (?:${yes})`, "i"),
      denies: new RegExp(`\\b${subject} ${NOT} ${ADVERBS}${verbs} [^.;]{0,120}?\\b(?:${words})`, "i"),
      deniesFully: new RegExp(`^${subject} ${NOT} ${verbs} (?:${full})${FULL_END}`, "i"),
    };
  };
}

function soundOf(statement: Statement, patterns: Patterns): Sound {
  const { text } = statement;
  if (!statement.certain || text.length > MAX_SENTENCE || DOUBT.test(text)) return "unclear";
  const denial = patterns.denies.exec(text);
  if (denial) {
    // Another claim beside the denial: we do not know which one counts.
    const rest = text.slice(denial.index + denial[0].length);
    if (NEGATIVE.test(text.slice(0, denial.index)) || patterns.does.test(rest)) return "unclear";
    return patterns.deniesFully.test(text) ? "no" : "limited";
  }
  if (!patterns.does.test(text) || NEGATIVE.test(text) || OTHER.test(text)) return "unclear";
  return MAYBE.test(text) ? "maybe" : "yes";
}

// ---------- Topics ----------

const DATA = /\b(?:data|information|details|account|content|cookies?)\b/i;
const ASKING = /\b(?:you|your|rights?|request|ask)\b/i;
const COOKIE = /\bcookies?\b/i;
// The data must be about the reader, not about the weather.
const ABOUT_YOU = "(?=[^.;]{0,80}\\b(?:your|you|users?'?|personal|visitors?'?|customers?'?)\\b)";
const USES = "use|uses|process|processes|collect|collects|receive|receives|share|shares|show|shows|serve|serves|deliver|delivers|display|displays|personali[sz]e|personali[sz]es";

const PARTS: { title: string; topics: Topic[] }[] = [
  {
    title: "Data about you",
    topics: [
      {
        title: "Collecting data",
        about: "What they write down about you or your device.",
        words: [/\b(?:collect\w*|gather\w*|obtain\w*|receiv\w+|record(?:s|ed|ing)?|logs?|logged|track(?:s|ed|ing)?)\b/i, DATA],
        patterns: byVerb("collect|collects|gather|gathers|obtain|obtains", "receive|receives|record|records|log|logs", `${SOME_DATA}(?! (?:about|on|from) (?!you\\b|your\\b|users?\\b|visitors?\\b|customers?\\b|people\\b|individuals?\\b))`, true),
      },
      {
        title: "Sharing data",
        about: "Other companies or people get data about you.",
        words: [/\b(?:shar(?:e|es|ed|ing)|disclos\w+|transfer\w*|third part(?:y|ies)|partners?|affiliates?)\b/i],
        patterns: byVerb("share|shares|disclose|discloses", "transfer|transfers", YOUR_DATA),
      },
      {
        title: "Selling data",
        about: "Someone pays to get data about you.",
        words: [/\b(?:sell|sells|selling|sold|sales?|rent|rents|rented|buy|buys|brokers?|monetiz\w+|monetis\w+|pays? us)\b/i],
        patterns: byVerb("sell|sells", "", YOUR_DATA),
      },
      {
        title: "Ads",
        about: "Data about you can decide which ads you see.",
        words: [/\b(?:advertis\w+|ads?|marketing)\b/i],
        patterns: byUse(USES, "advertis(?:ing|ements?)|ads", `${ABOUT_YOU}[^.;]{0,120}? (?:to (?:show|serve|deliver|display|target|personali[sz]e|select|choose|tailor)|for) (?:you )?(?:[a-z-]+ ){0,3}(?:advertis(?:ing|ements?)|ads)\\b|(?:you )?(?:(?:personali[sz]ed|targeted|relevant|tailored|interest-based|third-party) ){0,2}(?:ads|advertisements)\\b`, `(?:any )?ads|${ALL_DATA} (?:for advertising|for ads|to show (?:you )?ads)`),
      },
      {
        title: "Training AI",
        about: "Your messages, pictures or habits can become learning material for a computer program.",
        words: [/\b(?:artificial intelligence|machine learning|AI|(?:algorithmic|language) models?)\b/i],
        patterns: byUse("use|uses|process|processes|train|trains|develop|develops", "train(?:s|ing)?\\b[^.;]{0,80}?\\b(?:AI|artificial intelligence|machine learning|models?)", `${ABOUT_YOU}[^.;]{0,120}? (?:to train|for training) (?:[a-z-]+ ){0,4}(?:AI|artificial intelligence|machine learning|models?)\\b`, `${ALL_DATA} (?:to train|for training) (?:our |any )?(?:AI|machine learning|AI and machine learning)(?: models?| systems?)?`),
      },
      {
        title: "Where you are",
        about: "Location data can show where you live, work and travel.",
        words: [/\b(?:(?:geo)?location|gps|whereabouts)\b/i],
      },
      {
        title: "Health",
        about: "Facts about your body and mind are very private.",
        words: [/\b(?:health|medical|illness|disabilit\w+)\b/i],
      },
      {
        title: "Face, voice or fingerprints",
        about: "You cannot change these like a password.",
        words: [/\b(?:biometric\w*|fingerprint\w*|fac(?:e|ial) (?:recognition|scans?)|voiceprints?)\b/i],
      },
      {
        title: "Children",
        about: "Children often get extra protection.",
        words: [/\b(?:child|children|parental|(?:under|below) (?:the )?age(?: of)? \d+|under 1[0-9](?! ?(?:%|percent|seconds?|minutes?|hours?|days?|weeks?|months?)))\b/i],
      },
      {
        title: "Other countries",
        about: "Other laws can apply to your data there.",
        words: [/\b(?:other|another|foreign|third) countr(?:y|ies)\b|\boutside (?:of )?(?:the |your )?(?:country|eu|eea|european|uk|united)\b|\bcountries (?:other than|outside)\b|\bunited states\b|\binternational(?:ly)? transfer/i, DATA],
      },
      {
        title: "How long they keep it",
        about: "Look for a number of days, months or years. “As long as necessary” is not a fixed time.",
        words: [/\bretain\w*|\bretention\b|^(?=.*\b(?:keep|keeps|kept|stor(?:e|es|ed|ing)|delet\w+)\b).*\b(?:days?|weeks?|months?|years?|hours?|as long as|longer|period|indefinitely|necessary|needed|until)\b/i, /\b(?:data|information|details|account|content|cookies?|records?|retention)\b/i],
      },
    ],
  },
  {
    title: "Cookies",
    topics: [
      {
        title: "Using cookies",
        about: "Small notes that a site keeps in your browser.",
        words: [COOKIE],
        patterns: byUse("use|uses|set|sets|place|places|store|stores", "cookies?", "(?:(?!(?:to|for|that|which|no|a|an|the|from|with|against)\\b)[a-z-]+(?:,|,? and|,? or)? ){0,4}cookies\\b", "(?:any )?cookies"),
      },
      {
        title: "Cookies for ads",
        about: "They can follow you to choose ads. You can refuse the ones we know below.",
        words: [COOKIE, /\b(?:advertis\w+|ads?|marketing|targeting)\b/i],
      },
      {
        title: "Cookies that measure",
        about: "They count visits and clicks. You can refuse the ones we know below.",
        words: [COOKIE, /\b(?:analytics?|measur\w+|statistics?|performance)\b/i],
      },
      {
        title: "Cookies from other companies",
        about: "Another company can read its own cookie on many sites.",
        words: [COOKIE, /\b(?:third[- ]part(?:y|ies)|partners?)\b/i],
      },
    ],
  },
  {
    title: "What you can do",
    topics: [
      {
        title: "Seeing your data",
        about: "In many countries you can ask for a copy of the data about you.",
        words: [/\b(?:access|copy|download|export|portability)\b[^.;]{0,60}?\b(?:data|information)\b/i, ASKING],
      },
      {
        title: "Deleting your data",
        about: "In many countries you can ask a company to delete data about you.",
        words: [/\b(?:delet(?:e|ion)|eras(?:e|ure)|removal|remove)\b/i, ASKING, /\b(?:data|information|account)\b/i],
      },
      {
        title: "Correcting your data",
        about: "In many countries you can ask a company to fix wrong data about you.",
        words: [/\b(?:correct|correction|rectif\w+|inaccurate)\b/i, ASKING, /\b(?:data|information)\b/i],
      },
      {
        title: "Saying no",
        about: "Opting out means that you tell them to stop something.",
        words: [/\b(?:opt(?:ing)?[- ]out|unsubscribe|object to|right to object|restrict\w*)\b/i, ASKING],
      },
      {
        title: "Consent",
        about: "Your yes. Where a company needs it, you can usually take it back.",
        words: [/\b(?:consent|permission)\b/i],
      },
      {
        title: "Complaining",
        about: "Many countries have an office that checks how companies use data.",
        words: [/\bcomplain\w*\b/i, /\b(?:authority|authorities|regulator|commissioner|supervisory)\b/i],
      },
    ],
  },
  {
    title: "Things to watch",
    topics: [
      {
        title: "Agreeing without a click",
        about: "Some sites say that you agree just by using them.",
        words: [/\bby (?:using|accessing|visiting|continuing|browsing)\b/i, /\b(?:agree|consent|accept|acknowledge)\b/i],
      },
      {
        title: "Changes to this text",
        about: "A policy can change later. Look at how they will tell you.",
        words: [/\b(?:change|changes|update|updates|modify|revise|amend)\b/i, /\b(?:policy|notice|statement|terms)\b/i, /\b(?:we|may|will|time to time|reserve)\b/i],
      },
    ],
  },
];

const ORDER: Sound[] = ["yes", "maybe", "limited", "no", "unclear"];

// How the whole topic sounds. Any sentence that does not fit means: look closer.
function verdictOf(sounds: Sound[]): Verdict {
  const has = (sound: Sound) => sounds.includes(sound);
  if (has("no") && !has("yes") && !has("maybe") && !has("limited")) return has("unclear") ? "partly" : "no";
  if (has("no") || has("limited")) return "unclear";
  return has("yes") ? "yes" : has("maybe") ? "maybe" : "unclear";
}

function readTopic(topic: Topic, statements: Statement[], subject: string): PolicyTopic | null {
  const found = statements.filter(({ text }) => topic.words.every((words) => words.test(text)));
  // A heading only names the topic. Use it when there is nothing else.
  const full = found.filter(({ heading }) => !heading);
  const used = full.length ? full : found;
  if (!used.length) return null;
  const { title, about } = topic;
  const patterns = topic.patterns?.(subject);
  const all = used.map((statement): PolicySentence => ({
    excerpts: statement.excerpts.map(shorten),
    sound: patterns ? soundOf(statement, patterns) : null,
  }));
  const sounds = all.flatMap(({ sound }) => (sound ? [sound] : []));
  // One of each kind first, so that a "no" never hides a "yes".
  const first = ORDER.flatMap((sound) => all.filter((one) => one.sound === sound).slice(0, 1));
  const sentences = [...new Set([...first, ...all])].slice(0, Math.max(MAX_SHOWN, first.length));
  return { title, about, verdict: patterns ? verdictOf(sounds) : null, sentences, more: all.length - sentences.length };
}

function shorten(text: string): string {
  return text.length > MAX_SENTENCE ? `${text.slice(0, 400)}… (longer on the page)` : text;
}

// Too general to be a site's own name at the start of a sentence.
const GENERIC = new Set(["cookie", "data", "other", "they", "partner", "account", "privacy", "policy", "company", "everyone"]);

// The site's own name counts as "we": "GitHub does not sell ...".
function subjectOf(host: string): string {
  const name = host.toLowerCase().split(".").slice(-2, -1)[0] || "";
  return /^[a-z]{4,}$/.test(name) && !name.endsWith("s") && !GENERIC.has(name) ? `(?:we|${name})` : "we";
}

export function explainPolicy(blocks: TextBlock[], host: string): PolicyExplanation {
  if (!isEnglish(blocks)) return { ok: false, reason: "language" };
  if (!isPolicy(blocks)) return { ok: false, reason: "not-a-policy" };
  const statements = statementsOf(blocks);
  const subject = subjectOf(host);
  const notFound: string[] = [];
  const parts = PARTS.map(({ title, topics }) => ({
    title,
    topics: topics.flatMap((topic) => {
      const read = readTopic(topic, statements, subject);
      if (!read) notFound.push(topic.title);
      return read ? [read] : [];
    }),
  }));
  return { ok: true, parts, notFound };
}
