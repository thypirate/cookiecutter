// Plain-language knowledge base + heuristics for classifying cookies.
//
// Each classification returns:
//   category  - one of CATEGORIES below
//   desc      - one-line plain-language purpose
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
    blurb: "Required for the site to work — login, security, bot protection and your consent choices.",
  },
  functional: {
    label: "Functional",
    intrusive: false,
    blurb: "Remembers your preferences like language, theme or layout.",
  },
  analytics: {
    label: "Analytics",
    intrusive: true,
    blurb: "Measures how you use the site. Usually pseudonymous, but still tracking.",
  },
  advertising: {
    label: "Advertising",
    intrusive: true,
    blurb: "Builds a profile of you across sites to target ads. The most intrusive kind.",
  },
  social: {
    label: "Social",
    intrusive: true,
    blurb: "Set by social-network widgets, buttons and ad tags that can track you across the web.",
  },
  unknown: {
    label: "Unidentified",
    intrusive: false,
    blurb: "We couldn't identify this cookie, so it stays unless you explicitly refuse it.",
  },
} satisfies Record<Category, { label: string; intrusive: boolean; blurb: string }>;

// Exact, well-known cookies. Keyed by exact name. { category, owner, desc }
const KNOWN = {
  // --- Consent management platforms (these cookies store YOUR choices) ------
  OptanonConsent: { category: "necessary", owner: "OneTrust, LLC", desc: "OneTrust — stores your cookie-consent choices." },
  OptanonAlertBoxClosed: { category: "necessary", owner: "OneTrust, LLC", desc: "OneTrust — remembers you dismissed the consent banner." },
  CookieConsent: { category: "necessary", owner: "Usercentrics GmbH (Cookiebot)", desc: "Cookiebot — stores your cookie-consent choices." },
  usercentrics: { category: "necessary", owner: "Usercentrics GmbH", desc: "Usercentrics — stores your consent settings." },
  didomi_token: { category: "necessary", owner: "Didomi SAS", desc: "Didomi — stores your consent token." },
  euconsent_v2: { category: "necessary", owner: "IAB / CMP", desc: "IAB TCF — standardized consent string shared with ad vendors." },
  "euconsent-v2": { category: "necessary", owner: "IAB / CMP", desc: "IAB TCF — standardized consent string shared with ad vendors." },
  notice_behavior: { category: "necessary", owner: "TrustArc, Inc.", desc: "TrustArc — stores your consent behavior." },
  notice_gdpr_prefs: { category: "necessary", owner: "TrustArc, Inc.", desc: "TrustArc — stores your GDPR preferences." },
  cookieyes_consent: { category: "necessary", owner: "CookieYes Ltd", desc: "CookieYes — stores your consent choices." },
  __cmpconsent: { category: "necessary", owner: "Quantcast", desc: "Quantcast Choice — stores your consent string." },
  osano_consentmanager: { category: "necessary", owner: "Osano, Inc.", desc: "Osano — stores your cookie-consent choices." },
  osano_consentmanager_uuid: { category: "necessary", owner: "Osano, Inc.", desc: "Osano — anonymous id tied to your consent record." },
  CookieInformationConsent: { category: "necessary", owner: "Cookie Information A/S", desc: "Cookie Information — stores your consent choices." },
  consentUUID: { category: "necessary", owner: "Sourcepoint, Inc.", desc: "Sourcepoint — identifier for your consent record." },
  cp_consent: { category: "necessary", owner: "Consent Pro", desc: "Consent Pro (Webflow) — stores your cookie-consent choices." },

  // --- Google ---------------------------------------------------------------
  _ga: { category: "analytics", owner: "Google LLC", desc: "Google Analytics — distinguishes unique visitors." },
  _gid: { category: "analytics", owner: "Google LLC", desc: "Google Analytics — distinguishes visitors for 24h." },
  _gat: { category: "analytics", owner: "Google LLC", desc: "Google Analytics — throttles request rate." },
  __utma: { category: "analytics", owner: "Google LLC", desc: "Google Analytics (legacy) — visitor/session tracking." },
  _gcl_au: { category: "advertising", owner: "Google LLC", desc: "Google Ads — conversion tracking." },
  _GRECAPTCHA: { category: "necessary", owner: "Google LLC", desc: "reCAPTCHA — bot protection." },
  // Google account sign-in / session cookies — deleting these logs you out.
  SID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — authenticated session." },
  HSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — session security." },
  SSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — session security." },
  APISID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — session for Google APIs." },
  SAPISID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — secure session for Google APIs." },
  LSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — account login state." },
  SIDCC: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — protects against session tampering." },
  __Secure_1PSID: { category: "necessary", owner: "Google LLC", desc: "Google sign-in — secure authenticated session." },
  "__Secure-1PSID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — secure authenticated session." },
  "__Secure-3PSID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — secure cross-site session." },
  "__Secure-1PAPISID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — secure API session." },
  "__Secure-3PAPISID": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — secure cross-site API session." },
  "__Host-GAPS": { category: "necessary", owner: "Google LLC", desc: "Google sign-in — account session integrity." },

  // --- Microsoft account / Entra (Azure AD) sign-in -------------------------
  ESTSAUTH: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — authenticated session." },
  ESTSAUTHPERSISTENT: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — keeps you signed in." },
  ESTSAUTHLIGHT: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — lightweight session reference." },
  ESTSSC: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — session continuation." },
  SignInStateCookie: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — current sign-in state." },
  stsservicecookie: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — auth service routing." },
  buid: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft sign-in — browser id used during the auth flow." },
  MSPAuth: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — authentication token." },
  MSPProf: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — profile/session." },
  RPSSecAuth: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — secure authentication." },
  PPLState: { category: "necessary", owner: "Microsoft Corporation", desc: "Microsoft account — sign-in state." },

  // --- GitHub sign-in -------------------------------------------------------
  user_session: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub sign-in — your authenticated session." },
  "__Host-user_session_same_site": { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub sign-in — same-site session." },
  logged_in: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub — indicates you are signed in." },
  dotcom_user: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub — your signed-in username." },
  _gh_sess: { category: "necessary", owner: "GitHub, Inc.", desc: "GitHub — session state." },

  VISITOR_INFO1_LIVE: { category: "social", owner: "Google LLC", desc: "YouTube — estimates bandwidth and tracks embedded views." },

  // --- Meta -----------------------------------------------------------------
  _fbp: { category: "advertising", owner: "Meta Platforms, Inc.", desc: "Meta Pixel — tracks visits across sites for ad targeting." },

  // --- Microsoft ------------------------------------------------------------
  _clck: { category: "analytics", owner: "Microsoft Corporation", desc: "Microsoft Clarity — persists a session/user id for analytics." },
  _clsk: { category: "analytics", owner: "Microsoft Corporation", desc: "Microsoft Clarity — connects pageviews within a session." },
  MUID: { category: "advertising", owner: "Microsoft Corporation", desc: "Microsoft — unique user id for advertising and analytics." },

  // --- LinkedIn -------------------------------------------------------------
  UserMatchHistory: { category: "advertising", owner: "LinkedIn Corporation", desc: "LinkedIn Insight — ad-targeting sync." },
  AnalyticsSyncHistory: { category: "advertising", owner: "LinkedIn Corporation", desc: "LinkedIn Insight — analytics sync." },

  // --- TikTok ---------------------------------------------------------------
  _ttp: { category: "advertising", owner: "TikTok / ByteDance Ltd.", desc: "TikTok Pixel — conversion and ad tracking." },
  ttwid: { category: "advertising", owner: "TikTok / ByteDance Ltd.", desc: "TikTok — tracks visits for advertising." },

  // --- Cloudflare -----------------------------------------------------------
  __cf_bm: { category: "necessary", owner: "Cloudflare, Inc.", desc: "Cloudflare — bot management; tells humans from bots." },
  cf_clearance: { category: "necessary", owner: "Cloudflare, Inc.", desc: "Cloudflare — stores that you passed a security challenge." },
  __cflb: { category: "necessary", owner: "Cloudflare, Inc.", desc: "Cloudflare — load-balancer session affinity." },

  // --- Hotjar ---------------------------------------------------------------
  _hjSessionUser: { category: "analytics", owner: "Hotjar Ltd.", desc: "Hotjar — persistent user id for session recording/heatmaps." },
  _hjid: { category: "analytics", owner: "Hotjar Ltd.", desc: "Hotjar — assigns a unique id for analytics." },

  // --- Other common third parties ------------------------------------------
  __qca: { category: "advertising", owner: "Quantcast", desc: "Quantcast — audience measurement and advertising." },
  vuid: { category: "analytics", owner: "Vimeo, Inc.", desc: "Vimeo — analytics for embedded videos." },

  // --- Generic necessary / functional --------------------------------------
  csrftoken: { category: "necessary", owner: null, desc: "Security token that prevents cross-site request forgery." },
  sessionid: { category: "necessary", owner: null, desc: "Keeps you logged in during your visit." },
  XSRF_TOKEN: { category: "necessary", owner: null, desc: "Security token protecting form submissions." },
  PHPSESSID: { category: "necessary", owner: null, desc: "Server session identifier — keeps your session state." },
  "connect.sid": { category: "necessary", owner: null, desc: "Express session — likely keeps you signed in during your visit." },
  JSESSIONID: { category: "necessary", owner: null, desc: "Java session — likely keeps you signed in during your visit." },
  "ASP.NET_SessionId": { category: "necessary", owner: null, desc: "ASP.NET session — likely keeps you signed in during your visit." },
  MoodleSession: { category: "necessary", owner: null, desc: "Moodle — likely keeps you logged in during your visit." },
  remember_me: { category: "necessary", owner: null, desc: "Likely keeps you signed in between visits." },
  woocommerce_items_in_cart: { category: "necessary", owner: null, desc: "WooCommerce — stores cart state." },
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
    desc: "Google DoubleClick — measures and targets ads across sites.",
  },
  test_cookie: {
    category: "functional",
    owner: "Google LLC",
    desc: "DoubleClick — checks whether your browser accepts cookies.",
  },
  li_at: {
    category: "necessary",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — keeps you signed in.",
  },
  bscookie: {
    category: "necessary",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — remembers that two-factor login was passed.",
  },
  bcookie: {
    category: "necessary",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — identifies devices to detect abuse.",
  },
  lidc: {
    category: "functional",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — data center selection.",
  },
  YSC: {
    category: "necessary",
    owner: "Google LLC",
    desc: "YouTube — makes sure requests come from the user, not other sites.",
  },
  c_user: {
    category: "necessary",
    owner: "Meta Platforms, Inc.",
    desc: "Facebook — keeps you signed in.",
  },
  xs: {
    category: "necessary",
    owner: "Meta Platforms, Inc.",
    desc: "Facebook — session security.",
  },
  ct0: {
    category: "necessary",
    owner: "X Corp.",
    desc: "X/Twitter — session security.",
  },
} satisfies Record<string, ClassificationRule>;

// Protected names: consent tools, security prefixes, session/login and CSRF.
const PROTECTED_RULES = [
  [/^OptanonchatGroups|^Optanon/i, "necessary", "OneTrust, LLC", "OneTrust — consent-management cookie."],
  [/^OptanonChatGroup/i, "necessary", "OneTrust, LLC", "OneTrust — consent-management cookie."],
  [/^_iub/i, "necessary", "iubenda S.r.l.", "iubenda — stores your consent choices."],
  [/^ppms/i, "necessary", "Piwik PRO GmbH", "Piwik PRO — privacy/consent state."],
  [/^_sp_/i, "necessary", "Sourcepoint, Inc.", "Sourcepoint — consent management."],
  [/^_evidon|^notice_preferences/i, "necessary", "Crownpeak Technology, Inc.", "Crownpeak/Evidon — consent management."],
  [/^(__cmp|__cf|euconsent|usercentrics|didomi|CookieConsent|cookieyes|osano|termly|cookieinformation|consentpro)/i, "necessary", null, "Consent-management cookie."],
  [/^__(Secure|Host)-/i, "necessary", null, "Security-scoped cookie (__Secure-/__Host- prefix) — usually login/session."],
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
  [/csrf|xsrf|nonce/i, "necessary", null, "Security token (CSRF/XSRF protection)."],
  [/(^|[._:-])(sess|session|sid|auth|token|login|jwt)($|[._:-])/i, "necessary", null, "Likely a session or authentication cookie."],
  [/^(?:[a-zA-Z0-9]*[a-z0-9])?(?:Session|SessionId|SessionID|Auth|Token|Login)$|^(?:session|sess|auth|login)(?:Id|ID|Token|Key)$/, "necessary", null, "Likely a session or authentication cookie."],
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
    home: /(^|\.)(?:microsoftonline\.(?:com|us|cn)|microsoft\.com|live\.com|office\.com|windows\.net)$/,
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
    desc: "Google Analytics 4 — per-property session state.",
  },
  {
    match: (name) => /^_gac_(?:gb_)?UA-[0-9]+-[0-9]+$/.test(name),
    category: "advertising",
    owner: "Google LLC",
    desc: "Google Ads — campaign attribution.",
  },
  {
    match: (name) => /^_gcl_(?:aw|dc|gb|gf|gs|ha)$/.test(name),
    category: "advertising",
    owner: "Google LLC",
    desc: "Google Ads — click/conversion tracking.",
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
    desc: "Google Analytics (legacy) — visit statistics.",
  },
  {
    match: (name) => /^_gat_UA-[0-9]+-[0-9]+$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Analytics — throttles request rate.",
  },
  {
    match: (name) => /^_gat_gtag_UA_[0-9]+_[0-9]+$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Analytics — throttles request rate.",
  },
  {
    match: (name) => /^_dc_gtm_UA-[0-9]+-[0-9]+$/.test(name),
    category: "analytics",
    owner: "Google LLC",
    desc: "Google Tag Manager — throttles request rate.",
  },
  {
    match: (name) =>
      name === "hubspotutk" ||
      name === "__hstc" ||
      name === "__hssc" ||
      name === "__hssrc",
    category: "analytics",
    owner: "HubSpot, Inc.",
    desc: "HubSpot — analytics and visitor tracking.",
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
    desc: "Segment — product analytics.",
  },
  {
    match: (name) => name === "_scid",
    category: "advertising",
    owner: "Snap Inc.",
    desc: "Snap — advertising and measurement.",
  },
  {
    match: (name) => name === "_twclid",
    category: "advertising",
    owner: "X Corp.",
    desc: "X — advertising and measurement.",
  },
  {
    match: (name) => /^(?:_hjSession_|_hjSessionUser_)[0-9]+$/.test(name),
    category: "analytics",
    owner: "Hotjar Ltd.",
    desc: "Hotjar — behavior analytics.",
  },
  {
    match: (name) =>
      name === "_uetsid" || name === "_uetvid" || name === "_uetmsclkid",
    category: "advertising",
    owner: "Microsoft Corporation",
    desc: "Microsoft Advertising — conversion tracking.",
  },
  {
    match: (name) => /^_pk_(?:id|ses|ref|cvar|hsr)\.[0-9]+\.[0-9a-f]{4}$/.test(name),
    category: "analytics",
    owner: "Matomo",
    desc: "Matomo — analytics tracking.",
  },
  {
    match: (name) => /^mp_[0-9a-f]{32}_mixpanel$/.test(name),
    category: "analytics",
    owner: "Mixpanel, Inc.",
    desc: "Mixpanel — product analytics.",
  },
  {
    match: (name) => /^AMP_[0-9a-f]{10}$/.test(name),
    category: "analytics",
    owner: "Amplitude, Inc.",
    desc: "Amplitude — product analytics.",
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
    desc: "Amplitude (legacy) — product analytics.",
  },
  {
    match: (name) =>
      name === "_pin_unauth" ||
      name === "_pinterest_ct_rt" ||
      name === "_pinterest_ct_ua",
    category: "social",
    owner: "Pinterest",
    desc: "Pinterest — embedded-widget tracking.",
  },
  {
    match: (name, host) => name === "li_sugr" && hostMatches(host, "linkedin.com"),
    category: "advertising",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn Insight — ad-targeting sync.",
  },
  {
    match: (name) => name === "li_fat_id",
    category: "advertising",
    owner: "LinkedIn Corporation",
    desc: "LinkedIn — conversion tracking and retargeting.",
  },
  {
    match: (name) => /^wordpress_logged_in_[A-Za-z0-9]+$/.test(name),
    category: "necessary",
    owner: null,
    desc: "WordPress — keeps you logged in.",
  },
] satisfies VendorRule[];

// Loose name rules: guesses, marked inferred.
const LOOSE_RULES = [
  [/^intercom-/i, "functional", "Intercom, Inc.", "Intercom — support/messaging widget state."],
  [/doubleclick/i, "advertising", "Google LLC", "DoubleClick — ad measurement and targeting."],
  [/criteo|taboola|outbrain|adroll|adsrvr|pubmatic|rubicon/i, "advertising", null, "Ad-network tracking / retargeting cookie."],
  [/twitter|_twq|guest_id/i, "social", "X Corp.", "X/Twitter — embedded-widget tracking."],
  [/segment|heap|plausible/i, "analytics", null, "Product-analytics platform."],
  [/(lang|locale|theme|currency|timezone|pref|consent|tz)/i, "functional", null, "Remembers a preference you set."],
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
  [/(^|\.)okta\.com$|(^|\.)auth0\.com$|(^|\.)onelogin\.com$/i, "Identity provider", "necessary"],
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
    desc: "Unrecognized cookie — purpose unknown, so it is kept unless you refuse it.",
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
        desc: `Set by ${owner} — recognized by its domain, exact purpose unconfirmed.`,
        intrusive: CATEGORIES[category].intrusive,
        source: "domain",
        inferred: true,
      };
    }
  }

  return unknownResult();
}
