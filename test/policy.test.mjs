// The rules that explain a policy. All texts here are invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { explainPolicy } from "../dist/src/policy-rules.js";

const P = (text) => ({ kind: "paragraph", text });
const I = (text) => ({ kind: "item", text });
const H = (text) => ({ kind: "heading", text });
const BASE = [
  H("Privacy policy"),
  P("This is the privacy policy of our invented shop and it is about your personal information."),
];
const explain = (...blocks) =>
  explainPolicy([...BASE, ...blocks.map((block) => (typeof block === "string" ? P(block) : block))], "www.acme.com");
const all = (result) => result.parts.flatMap(({ topics }) => topics);
const topicOf = (result, title) => all(result).find((one) => one.title === title);

const TOPICS = {
  sell: "Selling data", share: "Sharing data", ads: "Ads", ai: "Training AI", collect: "Collecting data", cookies: "Using cookies",
};

// How the popup says that one topic sounds.
function answer(topic, blocks) {
  const result = explain(...blocks);
  if (result.notFound.includes(TOPICS[topic])) return "not found";
  return topicOf(result, TOPICS[topic]).verdict;
}

// [topic, expected answer, the text]
const N = (level, text) => ({ kind: "item", text, level });
const CASES = [
  ["sell", "no", "We do not sell your personal information."],
  ["sell", "no", "We don’t sell your data to third parties."],
  ["sell", "no", "We will never sell, rent or trade your personal data to anyone."],
  ["sell", "no", "Acme does not sell your personal data."],
  ["sell", "no", "We do not “sell” your personal information."],
  ["sell", "yes", "We sell your personal information."],
  ["sell", "yes", "We sell your data to data brokers."],
  ["sell", "maybe", "We may sell your personal information to partners."],
  ["sell", "maybe", "If you agree, we sell your data."],
  ["sell", "unclear", "We do not sell your data unless you agree."],
  ["sell", "unclear", "We do not sell your data. However, we may sell your email address to partners."],
  ["sell", "unclear", "We do not sell your data for money."],
  ["sell", "unclear", "We do not sell your data to advertisers."],
  ["sell", "unclear", "If you live in California, we do not sell your personal information."],
  ["sell", "unclear", "We do not sell the personal information of children."],
  ["sell", "unclear", "We have not sold personal information in the past 12 months."],
  ["sell", "unclear", "Do we sell your data?", P("No.")],
  ["sell", "unclear", "You can tell us: Do Not Sell My Personal Information."],
  ["sell", "unclear", "We sell tickets and need your information to do so."],
  ["sell", "unclear", "If we sell our business, your personal data may be transferred."],
  ["sell", "unclear", "We work with companies that sell your personal data."],
  ["sell", "unclear", "It is not true that we sell your data."],
  ["sell", "unclear", "We do not say that we never sell your data."],
  ["sell", "unclear", "We sell your data […] to partners."],
  ["sell", "unclear", "We do not sell your data (e.g. Your name) without permission."],
  ["sell", "unclear", "We do not sell your data.", "We sell your data to partners."],
  ["sell", "not found", "We love shoes and your comfort."],
  ["sell", "no", P("We do not:"), I("sell your personal data"), I("read your messages")],
  ["sell", "maybe", P("We may do the following with your data, and we:"), I("sell your personal data")],
  ["sell", "unclear", P("We do:"), I("like you, for example we:"), I("sell your personal data")],
  ["sell", "unclear", P("The following is never done:"), I("We sell your data.")],
  ["share", "no", "We do not share your personal data with third parties."],
  ["share", "yes", "We share your personal data with our partners."],
  ["share", "maybe", "We share your data with your consent."],
  ["share", "maybe", "We may disclose your information to the police."],
  ["share", "unclear", "We share information about our products with you."],
  ["share", "unclear", "We share anonymous data with researchers."],
  ["share", "unclear", "This policy explains how we share your data."],
  ["share", "yes", "We collect, use, and share your personal information with partners."],
  ["share", "unclear", "We do not share your data with advertisers, but we do share it with our partners."],
  ["share", "unclear", "Third parties share your data with us."],
  ["ads", "yes", "We use your data to show ads."],
  ["ads", "no", "We do not use your data for advertising."],
  ["ads", "no", "We do not show ads."],
  ["ads", "unclear", "We do not use sensitive data to show ads based on health."],
  ["ads", "maybe", "We may use your data for personalised advertising."],
  ["ads", "unclear", "Advertisers use your data."],
  ["ai", "yes", "We use your messages to train our AI models."],
  ["ai", "no", "We do not use your data to train AI models."],
  ["ai", "unclear", "We do not use your data to train AI models without your permission."],
  ["ai", "unclear", "Our AI assistant is friendly."],
  ["ai", "not found", "We train our staff. You said hi."],
  ["collect", "yes", "We collect your personal data."],
  ["collect", "no", "We do not collect personal data."],
  ["collect", "unclear", "We do not knowingly collect personal data from children."],
  ["collect", "yes", "The information we collect is listed here."],
  ["cookies", "no", "We do not use cookies."],
  ["cookies", "yes", "We use cookies."],
  ["cookies", "unclear", "We do not use third-party cookies."],
  ["cookies", "maybe", "We may use cookies."],
  ["sell", "unclear", "It is a myth that we sell your data."],
  ["sell", "unclear", "Some people think we sell your data."],
  ["sell", "unclear", "We sell your data to nobody."],
  ["sell", "unclear", "We no longer sell your data."],
  ["sell", "unclear", "We used to sell your data."],
  ["sell", "maybe", "Before we sell your data, we ask you."],
  ["sell", "unclear", "This does not mean that we do not sell your data."],
  ["sell", "maybe", "We sell your data, e.g. Names, only if you agree."],
  ["sell", "yes", P("We also:"), I("help you, for example we:"), I("sell your personal data")],
  ["sell", "unclear", "We sell data to researchers."],
  ["sell", "unclear", "We never sell your data without telling you."],
  ["sell", "unclear", "Your personal data is sold to data brokers."],
  ["sell", "unclear", "Your personal data is not sold."],
  ["sell", "no", P("We do not:"), I("Sell your data.")],
  // From Codex's review of step 8b: what stands around a sentence can turn it around.
  ["sell", "unclear", "We do not sell your data.", "However, we sell it in Texas."],
  ["sell", "unclear", "We do not sell your data.", "(Except in Texas.)"],
  ["sell", "unclear", "We do not sell your data.", "This is false."],
  ["sell", "unclear", H("For residents of Vermont only"), "We do not sell your data."],
  ["sell", "no", H("For residents of Vermont only"), H("Everyone"), "We do not sell your data."],
  ["sell", "unclear", "Our competitor says: “We sell your personal data.”"],
  ["sell", "unclear", "Another site writes: “We sell your personal data.”"],
  ["sell", "unclear", "We sell your data to […] partners."],
  ["sell", "unclear", "We do not rent your data."],
  ["sell", "unclear", "We do not sell some of your data."],
  ["sell", "unclear", "We sell your data plan."],
  ["sell", "unclear", "We do not sell your data until next May."],
  ["sell", "partly", "We do not sell your data.", "We sold your data yesterday."],
  ["sell", "unclear", "We do not sell your data.", "We may sell your data."],
  ["sell", "unclear", { kind: "cell", text: "We sell your data." }, { kind: "cell", text: "False" }],
  ["sell", "unclear", P("We do not:"), I("read mail, or:"), N(2, "sell your data.")],
  ["sell", "unclear", P("It is not true that:"), I("we do this:"), N(2, "We sell your data.")],
  ["sell", "unclear", P("This is wrong:"), N(1, "one:"), N(2, "two:"), N(3, "three:"), N(4, "four:"), N(5, "five:"), N(6, "We sell your data.")],
  ["ai", "unclear", "We do not use AI to read your data."],
  // From Codex's review of step 8c: the right amount, purpose and object.
  ["sell", "maybe", "Only in California:", I("We sell your personal data.")],
  ["sell", "unclear", "We do not sell your data to brokers and we sell your personal data."],
  ["sell", "unclear", "We do not sell your data. However, we never do these things:", I("We sell your personal data.")],
  ["sell", "unclear", "We do not sell all your personal data."],
  ["sell", "unclear", "We do not sell your data. However, we sell your personal data to advertisers."],
  ["sell", "no", "We do not sell any of your personal data."],
  ["ads", "unclear", "We use filters to remove ads."],
  ["ads", "unclear", "We use […] to show ads."],
  ["ads", "unclear", "We use weather reports to show ads."],
  ["ads", "yes", "We use your browsing history to show you relevant ads."],
  ["ads", "yes", "We show ads."],
  ["cookies", "unclear", "We use a tool to delete cookies."],
  ["cookies", "unclear", "We use tools to count cookies."],
  ["ads", "unclear", "We use your settings for removing ads."],
  ["sell", "unclear", "We do not sell your data for money and we sell your personal data to advertisers."],
  ["cookies", "unclear", "We use a cookie policy."],
  ["cookies", "yes", "We use necessary and functional cookies."],
  ["collect", "unclear", "We collect data about rainfall."],
  ["collect", "yes", "We collect information about you."],
  ["ai", "unclear", "We use public weather data to train AI models."],
  ["ai", "yes", "We use your data to train Artificial Intelligence models."],
  ["sell", "unclear", "Do we sell your data? How does this work? What is next? Read on."],
  ["share", "unclear", "They write: “We share your personal data.”"],
  ["ads", "unclear", "We show ads about our offers to nobody."],
  ["sell", "unclear", "Acme sells cars. Partners sell your data."],
  ["share", "unclear", "Our partners share your data."],
  ["share", "unclear", "We protect data that you share."],
  ["share", "unclear", "Your information may be shared with the police."],
  ["ads", "unclear", "We block ads."],
  ["share", "unclear", "We share information publicly to show trends."],
  ["share", "yes", "We share information about you with partners."],
  ["share", "no", "We do not share information."],
  ["sell", "no", "Acme does not sell, rent or monetize your personal data or content in any way – ever."],
  ["sell", "yes", "We sell your data.", H("We sell your personal information")],
];

test("step 8b each sentence gets the careful answer", () => {
  for (const [topic, expected, ...blocks] of CASES) {
    assert.equal(answer(topic, blocks), expected, `${topic}: ${JSON.stringify(blocks)}`);
  }
});

test("step 8b another language or another kind of page is not explained", () => {
  const languages = {
    dutch: "Wij verzamelen uw persoonlijke gegevens als u onze website gebruikt. We delen deze gegevens met onze partners en of u dat wilt is aan u, maar in de meeste gevallen is het nodig om de dienst te leveren.",
    german: "Wir verarbeiten Ihre personenbezogenen Daten, wenn Sie unsere Website nutzen. Die Daten werden in der Regel an unsere Partner in anderen Ländern weitergegeben, um den Dienst zu verbessern.",
    french: "Nous recueillons vos informations personnelles lorsque vous utilisez notre site. Nous pouvons partager ces informations avec nos partenaires pour améliorer le service.",
    danish: "Vi indsamler dine personlige oplysninger, når du bruger vores hjemmeside. Vi deler dem med vores partnere for at forbedre tjenesten, og det kan ske i andre lande.",
    spanish: "Recopilamos sus datos personales cuando utiliza nuestro sitio web. Podemos compartir esta información con nuestros socios para mejorar el servicio.",
    japanese: "当社は、お客様が当社のウェブサイトを利用する際に個人情報を収集します。当社は、サービスを改善するためにこの情報をパートナーと共有することがあります。",
  };
  for (const [name, text] of Object.entries(languages)) {
    assert.deepEqual(explain(text, text), { ok: false, reason: "language" }, name);
  }
  const english = "We collect your personal data when you use our site and we share it with our partners. ".repeat(3);
  assert.deepEqual(explain(english + languages.spanish), { ok: false, reason: "language" }, "a mixed page");
  assert.equal(explain(english, "Hola, gracias.").ok, true, "a few foreign words");
  assert.deepEqual(explainPolicy([P("Short.")], "a.com"), { ok: false, reason: "language" });
  const shop = P("We sell shoes and we use many kinds of leather for them in our shop in the city.");
  assert.deepEqual(explainPolicy([shop], "a.com"), { ok: false, reason: "not-a-policy" });
});

test("step 8b every excerpt is text of the page, with the lines that it belongs to", () => {
  const long = "We share your data and " + "some other words ".repeat(60) + "that is all.";
  const blocks = [
    P("We may share your data with:"), I("the police"), I("partners, such as:"), N(2, "Acme Ads"),
    long, "Do we sell your data?", "No.",
    "We keep your data for 30 days.", "However, backups stay for a year.",
  ];
  const result = explain(...blocks);
  const page = [...BASE, ...blocks.map((block) => (typeof block === "string" ? P(block) : block))].map(({ text }) => text);
  for (const { sentences } of all(result)) {
    for (const { excerpts } of sentences) {
      for (const excerpt of excerpts) {
        const start = excerpt.split("… (longer on the page)")[0];
        assert.ok(excerpt.length <= 700 && page.some((text) => text.includes(start)), excerpt);
      }
    }
  }
  const shared = topicOf(result, "Sharing data");
  const shown = shared.sentences.map(({ excerpts }) => excerpts);
  assert.deepEqual(shown[0], ["We may share your data with:", "the police"]);
  assert.deepEqual(shown[1], [long.slice(0, 400) + "… (longer on the page)"], "one of each sound comes first");
  assert.equal(shared.sentences.length + shared.more, 3);
  assert.deepEqual(topicOf(result, "Selling data").sentences, [{ excerpts: ["Do we sell your data?", "No."], sound: "unclear" }]);
  assert.deepEqual(topicOf(result, "How long they keep it").sentences, [
    { excerpts: ["We keep your data for 30 days.", "However, backups stay for a year."], sound: null },
  ]);
  const nested = topicOf(explain(P("We share your data with:"), I("partners, such as:"), N(2, "Acme Ads")), "Sharing data");
  assert.deepEqual(nested.sentences[0].excerpts, ["We share your data with:", "partners, such as:", "Acme Ads"]);
  const turned = topicOf(explain("We do not sell your data.", "However, we do for:", I("Your personal data: we sell it to Acme.")), "Selling data");
  assert.deepEqual(turned.sentences.map(({ excerpts }) => excerpts[0]), ["We do not sell your data.", "However, we do for:"]);
  assert.equal(turned.verdict, "unclear");
  const both = topicOf(explain("We do not sell your data for money and we sell your personal data to advertisers."), "Selling data");
  assert.deepEqual(both.sentences.map(({ sound }) => sound), ["unclear"], "a no and a yes in one sentence");
  const asked = topicOf(explain("Only in California:", I("Do we sell your data?")), "Selling data");
  assert.deepEqual(asked.sentences, [{ excerpts: ["Only in California:", "Do we sell your data?"], sound: "unclear" }]);
  const clear = topicOf(explain(H("Information we share about you"), "We share your data with partners."), "Sharing data");
  assert.deepEqual(clear.sentences.map(({ excerpts }) => excerpts), [["We share your data with partners."]], "a sentence is better than a heading");
});

test("step 8b a yes is never hidden behind other sentences", () => {
  const result = explain(...Array.from({ length: 9 }, (_, index) => `We do not sell your data to group ${index}.`), "We do not sell your data.", "We sell your data.");
  const selling = topicOf(result, "Selling data");
  assert.deepEqual(selling.sentences.map(({ sound }) => sound), ["yes", "limited", "no"]);
  assert.equal(selling.more, 8);
  assert.equal(selling.verdict, "unclear");
  const twice = topicOf(explain("It is not true that we never sell your data."), "Selling data");
  assert.equal(twice.sentences[0].sound, "unclear", "two denials in one sentence");
});

test("step 8b topics without a sound only show sentences, and every topic is found or named", () => {
  const found = {
    "Where you are": "We use your GPS location.",
    Health: "We ask about your health.",
    "Face, voice or fingerprints": "We use face recognition.",
    Children: "This site is not for children under 13.",
    "Other countries": "We may send your data to other countries.",
    "How long they keep it": "We keep your data as long as necessary.",
    "Cookies for ads": "Some cookies are used for advertising.",
    "Cookies that measure": "Analytics cookies count visits.",
    "Cookies from other companies": "Third-party cookies are set by partners.",
    "Seeing your data": "You have the right to access your personal data.",
    "Deleting your data": "You can ask us to delete your data.",
    "Correcting your data": "You can ask us to correct your data.",
    "Saying no": "You can opt out at any time.",
    Consent: "You may withdraw your consent at any time.",
    Complaining: "You can complain to a supervisory authority.",
    "Agreeing without a click": "By using our site, you agree to this.",
    "Changes to this text": "We may change this policy at any time.",
  };
  for (const [title, text] of Object.entries(found)) {
    const topic = topicOf(explain(text), title);
    assert.ok(topic, title);
    assert.equal(topic.verdict, null, title);
    assert.deepEqual(topic.sentences, [{ excerpts: [text], sound: null }], title);
  }
  assert.ok(topicOf(explain("Consent is mandatory."), "Consent"));
  assert.ok(topicOf(explain("We retain your data."), "How long they keep it"));
  assert.ok(topicOf(explain("Retention"), "How long they keep it"));
  const none = explain("We like shoes.");
  assert.equal(none.notFound.length + all(none).length, 23);
  assert.ok(all(none).every(({ sentences }) => sentences.length));
});

test("step 8b our own words never say what the site does, or that it is safe", () => {
  const everything = explain(...CASES.flatMap(([, , ...blocks]) => blocks), "Your health, face recognition and GPS location.");
  for (const { title, about } of all(everything)) {
    assert.doesNotMatch(`${title} ${about}`, /\b(?:safe|secure|trust|they (?:do|sell|share|use|collect))\b/i);
  }
});

test("step 8b very long text does not hang", () => {
  const texts = ["we share your data and ", "you can not the right to ", "a. ", "We do not share, sell or, ", "cookies data keep ", "we use data data, data and "];
  for (const text of texts) {
    const started = performance.now();
    explain(text.repeat(Math.floor(480_000 / text.length)));
    assert.ok(performance.now() - started < 3000, text);
  }
  const lead = topicOf(explain(P("We share your data with " + "the partners and ".repeat(50) + "such as:"), I("Acme")), "Sharing data");
  assert.deepEqual(lead.sentences.map(({ excerpts }) => excerpts.length), [1], "a very long first line stands alone");
  const started = performance.now();
  explain(P("We share your data with " + "the partners and ".repeat(15_000) + "such as:"), ...Array.from({ length: 1300 }, () => I("x")));
  explain(P("We share the data with you and the partners of our site:"), ...Array.from({ length: 5000 }, (_, index) => N(index + 1, "your data with:")));
  assert.ok(performance.now() - started < 3000, "lists");
});
