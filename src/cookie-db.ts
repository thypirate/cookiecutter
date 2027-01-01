// Plain-language knowledge base + heuristics for classifying cookies.
//
// Each classification returns:
//   category  - one of CATEGORIES below
//   desc      - one or two short sentences that anyone can understand
//   owner     - the organization that sets it (or null if unknown)
//   intrusive - whether the category is refused by default
//
// Categories, ordered from least to most intrusive:
//   necessary   - the site genuinely can't work without it (login, security,
//                 bot protection, and consent cookies set by CMPs)
//   functional  - remembers your preferences (language, theme, layout)
//   analytics   - measures how the site is used, usually pseudonymous
//   advertising - builds a profile of you to target ads, often cross-site
//   social      - embeds/trackers from social networks
//   unknown     - couldn't be identified; kept by default unless refused

type ClassificationRule = {
  category: Category;
  owner: string | null;
  desc: string;
};

type VendorRule = ClassificationRule & {
  match: (name: string, host: string, rawDomain: string) => boolean;
};

type PatternRule = readonly [RegExp, Category, string | null, string];
type DomainRule = readonly [RegExp, string, Category];

export const CATEGORIES = {
  necessary: {
    label: "Necessary",
    intrusive: false,
    blurb: "Probably needed by the site: for signing in, for safety or to remember your cookie choices.",
    ifRefused: "We never delete these. Without them you could be signed out, or the site could stop working.",
  },
  functional: {
    label: "Functional",
    intrusive: false,
    blurb: "Remembers settings, such as your language.",
    ifRefused: "If you refuse: the site may forget your settings.",
  },
  analytics: {
    label: "Analytics",
    intrusive: true,
    blurb: "Measures how people use the site. Many of these recognise you when you come back.",
    ifRefused: "If you refuse: the site may count you as a new visitor.",
  },
  advertising: {
    label: "Advertising",
    intrusive: true,
    blurb: "Used for ads. Many of these can recognise you on different sites.",
    ifRefused: "If you refuse: you still see ads, but they may fit you less.",
  },
  social: {
    label: "Social",
    intrusive: true,
    blurb: "From social networks, for example for videos, buttons or ads. They can recognise you on different sites.",
    ifRefused: "If you refuse: videos, posts or buttons from social networks may not work as before.",
  },
  unknown: {
    label: "Unidentified",
    intrusive: false,
    blurb: "We don’t know what these do. They stay unless you refuse them.",
    ifRefused: "If you refuse: something on this site may stop working.",
  },
} satisfies Record<Category, { label: string; intrusive: boolean; blurb: string; ifRefused: string }>;

// Exact, well-known cookies. Keyed by exact name. { category, owner, desc }
const KNOWN = {
  // --- Consent management platforms (these cookies store YOUR choices) ------
  OptanonConsent: { category: "necessary", owner: "OneTrust, LLC", desc: "OneTrust — remembers your cookie choices (consent)." },
  OptanonAlertBoxClosed: { category: "necessary", owner: "OneTrust, LLC", desc: "OneTrust — remembers that you closed the cookie banner." },
  CookieConsent: { category: "necessary", owner: "Usercentrics GmbH (Cookiebot)", desc: "Cookiebot — remembers your cookie choices." },
  usercentrics: { category: "necessary", owner: "Usercentrics GmbH", desc: "Usercentrics — remembers your cookie choices." },
  didomi_token: { category: "necessary", owner: "Didomi SAS", desc: "Didomi — remembers your cookie choices." },
  euconsent_v2: { category: "necessary", owner: "IAB / CMP", desc: "Holds your cookie choices in a standard format." },
  "euconsent-v2": { category: "necessary", owner: "IAB / CMP", desc: "Holds your cookie choices in a standard format." },
  notice_behavior: { category: "necessary", owner: "TrustArc, Inc.", desc: "TrustArc — part of the cookie banner." },
  notice_gdpr_prefs: { category: "necessary", owner: "TrustArc, Inc.", desc: "TrustArc — remembers your cookie choices." },
  cookieyes_consent: { category: "necessary", owner: "CookieYes Ltd", desc: "CookieYes — remembers your cookie choices." },
  __cmpconsent: { category: "necessary", owner: "Quantcast", desc: "Quantcast Choice — remembers your cookie choices." },
  osano_consentmanager: { category: "necessary", owner: "Osano, Inc.", desc: "Osano — remembers your cookie choices." },
  osano_consentmanager_uuid: { category: "necessary", owner: "Osano, Inc.", desc: "Osano — a code that belongs to your saved cookie choices." },
  CookieInformationConsent: { category: "necessary", owner: "Cookie Information A/S", desc: "Cookie Information — remembers your cookie choices." },
  consentUUID: { category: "necessary", owner: "Sourcepoint, Inc.", desc: "Sourcepoint — a code that belongs to your saved cookie choices." },
  cp_consent: { category: "necessary", owner: "Consent Pro", desc: "Consent Pro (Webflow) — remembers your cookie choices." },

  // --- Google ---------------------------------------------------------------
  _ga: { category: "analytics", owner: "Google LLC", desc: "Google Analytics — recognises your browser, so that visits can be counted." },
  _gid: { category: "analytics", owner: "Google LLC", desc: "Google Analytics — recognises your browser, so that visits can be counted." },
  _gat: { category: "analytics", owner: "Google LLC", desc: "Google Analytics — limits how often it sends data." },
  __utma: { category: "analytics", owner: "Google LLC", desc: "Google Analytics (old version) — recognises your browser and counts visits." },
  _gcl_au: { category: "advertising", owner: "Google LLC", desc: "Google Ads — checks whether an ad led to a visit or a purchase." },
  _GRECAPTCHA: { category: "necessary", owner: "Google LLC", desc: "Google reCAPTCHA — checks that you are a person, not a robot." },
  // Google account sign-in / session cookies — deleting these logs you out.
  SID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in." },
  HSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — helps keep your sign-in safe." },
  SSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — helps keep your sign-in safe." },
  APISID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in to Google services." },
  SAPISID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in to Google services." },
  LSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in." },
  SIDCC: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — helps keep your sign-in safe." },
  __Secure_1PSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in." },
  "__Secure-1PSID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in." },
  "__Secure-3PSID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — also works inside other sites. Google may use it there for ads." },
  "__Secure-1PAPISID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — keeps you signed in to Google services." },
  "__Secure-3PAPISID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — also works inside other sites. Google may use it there for ads." },
  "__Host-GAPS": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — helps keep your sign-in safe." },

  // --- Microsoft account / Entra (Azure AD) sign-in -------------------------
  ESTSAUTH: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — keeps you signed in." },
  ESTSAUTHPERSISTENT: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — keeps you signed in." },
  ESTSAUTHLIGHT: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — part of your sign-in." },
  ESTSSC: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — part of your sign-in." },
  SignInStateCookie: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — remembers whether you are signed in." },
  stsservicecookie: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — part of your sign-in." },
  buid: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — recognises your browser while you sign in." },
  MSPAuth: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — keeps you signed in." },
  MSPProf: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — part of your sign-in." },
  RPSSecAuth: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — keeps you signed in." },
  PPLState: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — remembers whether you are signed in." },

  // --- GitHub sign-in -------------------------------------------------------
  user_session: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub sign-in — keeps you signed in." },
  "__Host-user_session_same_site": { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub sign-in — part of your sign-in." },
  logged_in: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub — remembers whether you are signed in." },
  dotcom_user: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub — your user name while you are signed in." },
  _gh_sess: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub — remembers your current visit." },

  VISITOR_INFO1_LIVE: { category: "social", owner: "Google LLC", desc: "YouTube — estimates your connection speed and measures video views." },

  // --- Meta -----------------------------------------------------------------
  _fbp: { category: "advertising", owner: "Meta Platforms, Inc.", desc: "Meta Pixel (Facebook) — recognises your browser, to measure and target ads." },

  // --- Microsoft ------------------------------------------------------------
  _clck: { category: "analytics", owner: "Microsoft Corporation", desc: "Microsoft Clarity — recognises your browser, to study how people use the site." },
  _clsk: { category: "analytics", owner: "Microsoft Corporation", desc: "Microsoft Clarity — joins the pages you open into one visit." },
  MUID: { category: "advertising", owner: "Microsoft Corporation", desc: "Microsoft — recognises your browser, for ads and statistics." },

  // --- LinkedIn -------------------------------------------------------------
  UserMatchHistory: { category: "advertising", owner: "LinkedIn Corporation", desc: "LinkedIn — helps recognise you for ads." },
  AnalyticsSyncHistory: { category: "advertising", owner: "LinkedIn Corporation", desc: "LinkedIn — helps recognise you for statistics." },

  // --- TikTok ---------------------------------------------------------------
  _ttp: { category: "advertising", owner: "TikTok / ByteDance Ltd.", desc: "TikTok — recognises your browser, to measure and target ads." },
  ttwid: { category: "advertising", owner: "TikTok / ByteDance Ltd.", desc: "TikTok — recognises your browser, for ads." },

  // --- Cloudflare -----------------------------------------------------------
  __cf_bm: { category: "necessary", owner: "Cloudflare, Inc.", desc: "Cloudflare — helps tell people from robots." },
  cf_clearance: { category: "necessary", owner: "Cloudflare, Inc.", desc: "Cloudflare — remembers that you passed a security check." },
  __cflb: { category: "necessary", owner: "Cloudflare, Inc.", desc: "Cloudflare — keeps you on the same server during your visit." },

  // --- Hotjar ---------------------------------------------------------------
  _hjSessionUser: { category: "analytics", owner: "Hotjar Ltd.", desc: "Hotjar — recognises your browser, to record how people use the site." },
  _hjid: { category: "analytics", owner: "Hotjar Ltd.", desc: "Hotjar — recognises your browser, for statistics." },

  // --- Other common third parties ------------------------------------------
  __qca: { category: "advertising", owner: "Quantcast", desc: "Quantcast — measures visitors and helps target ads." },
  vuid: { category: "analytics", owner: "Vimeo, Inc.", desc: "Vimeo — statistics about the videos on a site." },

  // --- Generic necessary / functional --------------------------------------
  csrftoken: { category: "necessary", owner: null, desc: "Protects forms, so that another site cannot act in your name." },
  sessionid: { category: "necessary", owner: null, desc: "Remembers your visit. It may keep you signed in." },
  XSRF_TOKEN: { category: "necessary", owner: null, desc: "Protects forms, so that another site cannot act in your name." },
  PHPSESSID: { category: "necessary", owner: null, desc: "Remembers your visit. It may keep you signed in." },
  "connect.sid": { category: "necessary", owner: null, desc: "Remembers your visit. It may keep you signed in." },
  JSESSIONID: { category: "necessary", owner: null, desc: "Remembers your visit. It may keep you signed in." },
  "ASP.NET_SessionId": { category: "necessary", owner: null, desc: "Remembers your visit. It may keep you signed in." },
  MoodleSession: { category: "necessary", owner: null, desc: "Moodle — remembers your visit. It may keep you signed in." },
  remember_me: { category: "necessary", owner: null, desc: "It may keep you signed in between visits." },
  woocommerce_items_in_cart: { category: "necessary", owner: null, desc: "WooCommerce — remembers whether something is in your shopping cart." },
} satisfies Record<string, ClassificationRule>;

// Scoped names only count on these hosts (exact or dot-boundary subdomain).
const SCOPED_NAMES = {
  IDE: ["doubleclick.net"],
  test_cookie: ["doubleclick.net"],
  li_at: ["linkedin.com"],
  li_sugr: ["linkedin.com"],
  bscookie: ["linkedin.com"],
  bcookie: ["linkedin.com"],
  lidc: ["linkedin.com"],
  YSC: ["youtube.com"],
  c_user: ["facebook.com", "facebook.net"],
  xs: ["facebook.com", "facebook.net"],
  ct0: ["x.com", "twitter.com", "t.co"],
} satisfies Record<string, string[]>;

const SCOPED_EXACT = {
  IDE: {
    category: "advertising",
    owner: "Google LLC",
    desc: "Google DoubleClick — measures ads and chooses them for you on different sites.",
  },
  test_cookie: {
    category: "functional",
    owner: "Google LLC",
    desc: "Google DoubleClick — checks whether your browser accepts cookies.",
  },
  li_at: {
    category: "necessary",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — keeps you signed in.",
  },
  bscookie: {
    category: "necessary",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — remembers that you passed the two-step sign-in.",
  },
  bcookie: {
    category: "necessary",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — recognises your device, to detect misuse.",
  },
  lidc: {
    category: "functional",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — chooses the server that answers you.",
  },
  YSC: {
    category: "necessary",
    owner: "Google LLC",
    desc: "YouTube — checks that requests come from you, not from another site.",
  },
  c_user: {
    category: "necessary",
    owner: "Meta Platforms, Inc.",
    desc: "Facebook — keeps you signed in.",
  },
  xs: {
    category: "necessary",
    owner: "Meta Platforms, Inc.",
    desc: "Facebook — helps keep your sign-in safe.",
  },
  ct0: {
    category: "necessary",
    owner: "X Corp.",
    desc: "X/Twitter — helps keep your sign-in safe.",
  },
} satisfies Record<string, ClassificationRule>;

// Protected names: consent tools, security prefixes, session/login and CSRF.
const PROTECTED_RULES = [
  [/^OptanonchatGroups|^Optanon/i, "necessary", "OneTrust, LLC", "OneTrust — part of the cookie banner."],
  [/^OptanonChatGroup/i, "necessary", "OneTrust, LLC", "OneTrust — part of the cookie banner."],
  [/^_iub/i, "necessary", "iubenda S.r.l.", "iubenda — remembers your cookie choices."],
  [/^ppms/i, "necessary", "Piwik PRO GmbH", "Piwik PRO — remembers your cookie choices."],
  [/^_sp_/i, "necessary", "Sourcepoint, Inc.", "Sourcepoint — part of the cookie banner."],
  [/^_evidon|^notice_preferences/i, "necessary", "Crownpeak Technology, Inc.", "Crownpeak/Evidon — part of the cookie banner."],
  [/^__cf/i, "necessary", "Cloudflare, Inc.", "Cloudflare — may help protect the site or divide visits between its servers."],
  [/^(__cmp|euconsent|usercentrics|didomi|CookieConsent|cookieyes|osano|termly|cookieinformation|consentpro)/i, "necessary", null, "Part of a cookie banner. It may remember your choices."],
  [/^__(Secure|Host)-/i, "necessary", null, "It may be part of a sign-in. The browser gives it extra protection."],
  [/^\.ASPXAUTH$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^\.AspNetCore\./, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^\.AspNet\./, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^S?SESS[0-9a-f]{32}$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^remember_[A-Za-z0-9_-]+_[0-9a-f]{40}$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^wordpress_(?:sec_|rec_)?[0-9a-f]{32}$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^KEYCLOAK_(?:IDENTITY|SESSION|REMEMBER_ME)(?:_LEGACY)?$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^OCSESSID$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^PrestaShop-[0-9a-f]{32}$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^(?:CFID|CFTOKEN|cfid|cftoken)$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^AWSELBAuthSessionCookie(?:-[0-9]+)?$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^CognitoIdentityServiceProvider\./, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/^auth0\.(?:[A-Za-z0-9]+\.)?is\.authenticated$/, "necessary", null, "Set by software this site uses. It may keep you signed in."],
  [/csrf|xsrf|nonce/i, "necessary", null, "Protects forms, so that another site cannot act in your name."],
  [/(^|[._:-])(sess|session|sid|auth|token|login|jwt)($|[._:-])/i, "necessary", null, "It may keep you signed in or remember your visit."],
  [/^(?:[a-zA-Z0-9]*[a-z0-9])?(?:Session|SessionId|SessionID|Auth|Token|Login)$|^(?:session|sess|auth|login)(?:Id|ID|Token|Key)$/, "necessary", null, "It may keep you signed in or remember your visit."],
] satisfies PatternRule[];

// Account cookies that mean what KNOWN says only on their company's own sites.
// Another site may use the same name for its own login.
const SIGN_IN_NAMES = [
  {
    company: "Google",
    home: /(^|\.)(?:google|youtube)\.com$/,
    names: [
      "SID", "HSID", "SSID", "APISID", "SAPISID", "LSID", "SIDCC", "__Secure_1PSID", "__Secure-1PSID",
      "__Secure-3PSID", "__Secure-1PAPISID", "__Secure-3PAPISID", "__Host-GAPS",
    ],
  },
  {
    company: "Microsoft",
    home: /(^|\.)(?:microsoftonline\.(?:com|us|cn)|microsoft\.com|live\.com|office\.com)$/,
    names: [
      "ESTSAUTH", "ESTSAUTHPERSISTENT", "ESTSAUTHLIGHT", "ESTSSC", "SignInStateCookie", "stsservicecookie",
      "buid", "MSPAuth", "MSPProf", "RPSSecAuth", "PPLState",
    ],
  },
  {
    company: "GitHub",
    home: /(^|\.)github\.com$/,
    names: ["user_session", "__Host-user_session_same_site", "logged_in", "dotcom_user", "_gh_sess"],
  },
];

function normalizeHost(host: string): string {
  return (host || "").replace(/^\./, "").toLowerCase();
}

function hostMatches(host: string, domain: string): boolean {
  const clean = normalizeHost(host);
  const target = String(domain || "").toLowerCase();
  return clean === target || clean.endsWith("." + target);
}

function hasOwn<T extends object>(obj: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// Confirmed vendor names: case-sensitive whole-name matches, with narrow limits.
const VENDOR_RULES = [
  {
    match: (name) => /^_ga_[A-Z0-9]{10}$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Analytics — recognises your visit, so that it can be counted.",
  },
  {
    match: (name) => /^_gac_(?:gb_)?UA-[0-9]+-[0-9]+$/.test(name),
    category: "advertising",
    owner: "Google LLC",
    desc: "Google Ads — remembers which ad brought you here.",
  },
  {
    match: (name) => /^_gcl_(?:aw|dc|gb|gf|gs|ha)$/.test(name),
    category: "advertising",
    owner: "Google LLC",
    desc: "Google Ads — remembers that you came from an ad.",
  },
  {
    match: (name) => name === "__gads" || name === "__gpi",
    category: "advertising",
    owner: "Google LLC",
    desc: "Google advertising. Google also lists it for security.",
  },
  {
    match: (name) => /^__(?:utmb|utmc|utmt|utmv|utmz)$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Analytics (old version) — part of its visitor statistics.",
  },
  {
    match: (name) => /^_gat_UA-[0-9]+-[0-9]+$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Analytics — limits how often it sends data.",
  },
  {
    match: (name) => /^_gat_gtag_UA_[0-9]+_[0-9]+$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Analytics — limits how often it sends data.",
  },
  {
    match: (name) => /^_dc_gtm_UA-[0-9]+-[0-9]+$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Tag Manager — limits how often it sends data.",
  },
  {
    match: (name) =>
      name === "hubspotutk" ||
      name === "__hstc" ||
      name === "__hssc" ||
      name === "__hssrc",
    category: "analytics",
    owner: "HubSpot, Inc.",
    desc: "HubSpot — recognises your browser and counts visits.",
  },
  {
    match: (name) => name === "_epik",
    category: "social",
    owner: "Pinterest",
    desc: "Pinterest — remembers that you came from a Pinterest ad.",
  },
  {
    match: (name) => name === "_derived_epik",
    category: "social",
    owner: "Pinterest",
    desc: "Pinterest — recognises you when its other cookies are missing.",
  },
  {
    match: (name) => name === "ajs_anonymous_id" || name === "ajs_user_id",
    category: "analytics",
    owner: "Segment",
    desc: "Segment — recognises you, to study how people use the site.",
  },
  {
    match: (name) => name === "_scid",
    category: "advertising",
    owner: "Snap Inc.",
    desc: "Snapchat — recognises your browser, to measure and target ads.",
  },
  {
    match: (name) => name === "_twclid",
    category: "advertising",
    owner: "X Corp.",
    desc: "X/Twitter — remembers that you came from an ad on X.",
  },
  {
    match: (name) => /^(?:_hjSession_|_hjSessionUser_)[0-9]+$/.test(name),
    category: "analytics",
    owner: "Hotjar Ltd.",
    desc: "Hotjar — records how people use the site, such as clicks.",
  },
  {
    match: (name) =>
      name === "_uetsid" || name === "_uetvid" || name === "_uetmsclkid",
    category: "advertising",
    owner: "Microsoft Corporation",
    desc: "Microsoft Advertising — checks whether an ad led to a visit or a purchase.",
  },
  {
    match: (name) => /^_pk_(?:id|ses|ref|cvar|hsr)\.[0-9]+\.[0-9a-f]{4}$/.test(name),
    category: "analytics",
    owner: "Matomo",
    desc: "Matomo — counts visits and how the site is used.",
  },
  {
    match: (name) => /^mp_[0-9a-f]{32}_mixpanel$/.test(name),
    category: "analytics",
    owner: "Mixpanel, Inc.",
    desc: "Mixpanel — recognises you, to study how people use the site.",
  },
  {
    match: (name) => /^AMP_[0-9a-f]{10}$/.test(name),
    category: "analytics",
    owner: "Amplitude, Inc.",
    desc: "Amplitude — recognises you, to study how people use the site.",
  },
  {
    match: (name, _host, rawDomain) => {
      const match = name.match(/^amplitude_id_([0-9a-f]{32})(\..+)$/);
      if (!match) return false;
      const clean = normalizeHost(rawDomain);
      return clean !== "" && match[2].toLowerCase() === "." + clean;
    },
    category: "analytics",
    owner: "Amplitude, Inc.",
    desc: "Amplitude (old version) — recognises you, to study how people use the site.",
  },
  {
    match: (name) =>
      name === "_pin_unauth" ||
      name === "_pinterest_ct_rt" ||
      name === "_pinterest_ct_ua",
    category: "social",
    owner: "Pinterest",
    desc: "Pinterest — groups what you do on a site, for ads and statistics.",
  },
  {
    match: (name, host) => name === "li_sugr" && hostMatches(host, "linkedin.com"),
    category: "advertising",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — helps recognise you for ads.",
  },
  {
    match: (name) => name === "li_fat_id",
    category: "advertising",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — checks what you do after an ad and helps choose more ads.",
  },
  {
    match: (name) => /^wordpress_logged_in_[A-Za-z0-9]+$/.test(name),
    category: "necessary",
    owner: null,
    desc: "WordPress — keeps you signed in.",
  },
] satisfies VendorRule[];

// Loose name rules: guesses, marked inferred.
const LOOSE_RULES = [
  [/^intercom-/i, "functional", "Intercom, Inc.", "Intercom — remembers your support chat."],
  [/doubleclick/i, "advertising", "Google LLC", "Google DoubleClick — measures ads and chooses them for you."],
  [/criteo|taboola|outbrain|adroll|adsrvr|pubmatic|rubicon/i, "advertising", null, "From an ad company. It may recognise you on different sites."],
  [/twitter|_twq|guest_id/i, "social", "X Corp.", "X/Twitter — part of posts or buttons from X on other sites."],
  [/segment|heap|plausible/i, "analytics", null, "It may study how people use the site."],
  [/(lang|locale|theme|currency|timezone|pref|consent|tz)/i, "functional", null, "Remembers a setting, such as your language."],
] satisfies PatternRule[];

// Setting-domain → { owner, category } fallback. Even when a cookie's NAME is
// unrecognized, the host that set it usually reveals who it is.
const DOMAINS = [
  [/(^|\.)doubleclick\.net$/i, "Google LLC", "advertising"],
  [/(^|\.)google-analytics\.com$/i, "Google LLC", "analytics"],
  [/(^|\.)googletagmanager\.com$/i, "Google LLC", "analytics"],
  [/(^|\.)google\.com$/i, "Google LLC", "advertising"],
  [/(^|\.)youtube\.com$/i, "Google LLC", "social"],
  [/(^|\.)facebook\.(com|net)$/i, "Meta Platforms, Inc.", "advertising"],
  [/(^|\.)clarity\.ms$/i, "Microsoft Corporation", "analytics"],
  [/(^|\.)bing\.com$/i, "Microsoft Corporation", "advertising"],
  [/(^|\.)linkedin\.com$/i, "LinkedIn Corporation", "social"],
  [/(^|\.)licdn\.com$/i, "LinkedIn Corporation", "social"],
  [/(^|\.)tiktok\.com$/i, "TikTok / ByteDance Ltd.", "advertising"],
  [/(^|\.)twitter\.com$|(^|\.)x\.com$|(^|\.)t\.co$/i, "X Corp.", "social"],
  [/(^|\.)hotjar\.com$/i, "Hotjar Ltd.", "analytics"],
  [/(^|\.)intercom\.io$|(^|\.)intercomcdn\.com$/i, "Intercom, Inc.", "functional"],
  [/(^|\.)cloudflare\.com$|(^|\.)cloudflareinsights\.com$/i, "Cloudflare, Inc.", "necessary"],
  [/(^|\.)vimeo\.com$/i, "Vimeo, Inc.", "analytics"],
  [/(^|\.)quantserve\.com$|(^|\.)quantcast\.com$/i, "Quantcast", "advertising"],
  [/(^|\.)onetrust\.com$|(^|\.)cookielaw\.org$/i, "OneTrust, LLC", "necessary"],
  [/(^|\.)cookiebot\.com$/i, "Usercentrics GmbH (Cookiebot)", "necessary"],
  [/(^|\.)usercentrics\.eu$/i, "Usercentrics GmbH", "necessary"],
  [/(^|\.)didomi\.io$/i, "Didomi SAS", "necessary"],
  [/(^|\.)trustarc\.com$|(^|\.)truste\.com$/i, "TrustArc, Inc.", "necessary"],
  [/(^|\.)osano\.com$/i, "Osano, Inc.", "necessary"],
  [/(^|\.)sourcepoint\.com$|(^|\.)sp-prod\.net$/i, "Sourcepoint, Inc.", "necessary"],
  [/(^|\.)termly\.io$/i, "Termly, Inc.", "necessary"],
  [/(^|\.)iubenda\.com$/i, "iubenda S.r.l.", "necessary"],
  [/(^|\.)cookieinformation\.com$/i, "Cookie Information A/S", "necessary"],
  [/(^|\.)piwik\.pro$/i, "Piwik PRO GmbH", "necessary"],
  [/(^|\.)crownpeak\.com$|(^|\.)evidon\.com$/i, "Crownpeak Technology, Inc.", "necessary"],
  [/(^|\.)consentpro\.com$/i, "Consent Pro", "necessary"],
  // Sign-in / identity providers — never treat their cookies as trackers.
  [/(^|\.)microsoftonline\.com$|(^|\.)msauth\.net$|(^|\.)msftauth\.net$/i, "Microsoft Corporation", "necessary"],
  [/(^|\.)live\.com$|(^|\.)microsoft\.com$/i, "Microsoft Corporation", "necessary"],
  [/(^|\.)github\.com$|(^|\.)githubusercontent\.com$/i, "GitHub, Inc.", "necessary"],
  [/(^|\.)okta\.com$|(^|\.)auth0\.com$|(^|\.)onelogin\.com$/i, "Okta, Auth0 or OneLogin", "necessary"],
  [/(^|\.)apple\.com$|(^|\.)icloud\.com$/i, "Apple Inc.", "necessary"],
] satisfies DomainRule[];

/** Look up the organization that owns a setting domain (or null). */
export function ownerForDomain(host: string): string | null {
  const clean = normalizeHost(host);
  for (const [re, owner] of DOMAINS) {
    if (re.test(clean)) return owner;
  }
  return null;
}

function makeResult(
  rule: ClassificationRule,
  host: string,
  source: Source,
  inferred: boolean
): Classification {
  const category = rule.category;
  return {
    category,
    desc: rule.desc,
    owner: rule.owner ?? ownerForDomain(host),
    intrusive: CATEGORIES[category].intrusive,
    source,
    inferred,
  };
}

function unknownResult(): Classification {
  return {
    category: "unknown",
    owner: null,
    desc: "We don’t know what this does. It stays unless you refuse it.",
    intrusive: CATEGORIES.unknown.intrusive,
    source: "unknown",
    inferred: false,
  };
}

function patternMatch(
  rules: readonly PatternRule[],
  name: string,
  host: string
): Classification | null {
  for (const [re, category, owner, desc] of rules) {
    if (re.test(name)) {
      return makeResult({ category, owner, desc }, host, "pattern", true);
    }
  }
  return null;
}

/**
 * Classify a single cookie object (as returned by the cookies API).
 * @returns {{category: string, desc: string, owner: string|null, intrusive: boolean, source: string, inferred: boolean}}
 */
export function classify(cookie: SafeCookie): Classification {
  const name = cookie.name || "";
  const rawDomain = typeof cookie.domain === "string" ? cookie.domain : "";
  const host = normalizeHost(rawDomain);

  if (hasOwn(SCOPED_NAMES, name)) {
    const allowed = SCOPED_NAMES[name];
    if (!allowed.some((domain) => hostMatches(host, domain))) {
      return unknownResult();
    }
    if (hasOwn(SCOPED_EXACT, name)) {
      return makeResult(SCOPED_EXACT[name], host, "exact", false);
    }
  }

  if (hasOwn(KNOWN, name)) {
    const signIn = SIGN_IN_NAMES.find((group) => group.names.includes(name));
    if (signIn && !signIn.home.test(host)) {
      const desc = `${signIn.company} uses this name for a sign-in cookie. Here it may keep you signed in to this site.`;
      return makeResult({ category: KNOWN[name].category, owner: null, desc }, host, "exact", false);
    }
    return makeResult(KNOWN[name], host, "exact", false);
  }

  const protectedMatch = patternMatch(PROTECTED_RULES, name, host);
  if (protectedMatch) return protectedMatch;

  for (const rule of VENDOR_RULES) {
    if (rule.match(name, host, rawDomain)) {
      return makeResult(rule, host, "vendor", false);
    }
  }

  const looseMatch = patternMatch(LOOSE_RULES, name, host);
  if (looseMatch) return looseMatch;

  // Name unrecognized: fall back to the setting domain, which often reveals
  // both the owner and the likely category.
  for (const [re, owner, category] of DOMAINS) {
    if (re.test(host)) {
      return {
        category,
        owner,
        desc: `It comes from an address of ${owner}. We don’t know what it does.`,
        intrusive: CATEGORIES[category].intrusive,
        source: "domain",
        inferred: true,
      };
    }
  }

  return unknownResult();
}
