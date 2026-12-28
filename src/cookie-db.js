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
//   unknown     - couldn't be identified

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
    blurb: "Set by embedded social-network widgets that can track you across the web.",
  },
  unknown: {
    label: "Unidentified",
    intrusive: true,
    blurb: "We couldn't identify this cookie, so we treat it cautiously.",
  },
};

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
  IDE: { category: "advertising", owner: "Google LLC", desc: "Google DoubleClick — measures and targets ads across sites." },
  test_cookie: { category: "advertising", owner: "Google LLC", desc: "DoubleClick — checks whether your browser accepts cookies." },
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
  YSC: { category: "social", owner: "Google LLC", desc: "YouTube — tracks views of embedded videos." },

  // --- Meta -----------------------------------------------------------------
  _fbp: { category: "advertising", owner: "Meta Platforms, Inc.", desc: "Meta Pixel — tracks visits across sites for ad targeting." },
  fr: { category: "advertising", owner: "Meta Platforms, Inc.", desc: "Facebook — ad delivery and retargeting across sites." },

  // --- Microsoft ------------------------------------------------------------
  _clck: { category: "analytics", owner: "Microsoft Corporation", desc: "Microsoft Clarity — persists a session/user id for analytics." },
  _clsk: { category: "analytics", owner: "Microsoft Corporation", desc: "Microsoft Clarity — connects pageviews within a session." },
  MUID: { category: "advertising", owner: "Microsoft Corporation", desc: "Microsoft — unique user id for advertising and analytics." },

  // --- LinkedIn -------------------------------------------------------------
  bcookie: { category: "social", owner: "LinkedIn Corporation", desc: "LinkedIn — browser id for embedded widgets." },
  bscookie: { category: "social", owner: "LinkedIn Corporation", desc: "LinkedIn — secure browser id for embedded widgets." },
  lidc: { category: "social", owner: "LinkedIn Corporation", desc: "LinkedIn — routing for embedded widgets." },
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
};

// Pattern-based fallbacks: [regex, category, owner|null, desc]. First match wins.
const PATTERNS = [
  [/^_ga_/i, "analytics", "Google LLC", "Google Analytics 4 — per-property session state."],
  [/^_gac_/i, "advertising", "Google LLC", "Google Ads — campaign attribution."],
  [/^_gcl/i, "advertising", "Google LLC", "Google Ads — click/conversion tracking."],
  [/doubleclick/i, "advertising", "Google LLC", "DoubleClick — ad measurement and targeting."],
  [/^_hj/i, "analytics", "Hotjar Ltd.", "Hotjar — behavior analytics."],
  [/^intercom-/i, "functional", "Intercom, Inc.", "Intercom — support/messaging widget state."],
  [/^_uet/i, "advertising", "Microsoft Corporation", "Microsoft Advertising — conversion tracking."],
  [/^(li_|li[A-Z]|UserMatch|bscookie)/i, "social", "LinkedIn Corporation", "LinkedIn — embedded-widget tracking."],
  [/^OptanonchatGroups|^Optanon/i, "necessary", "OneTrust, LLC", "OneTrust — consent-management cookie."],
  [/^OptanonChatGroup/i, "necessary", "OneTrust, LLC", "OneTrust — consent-management cookie."],
  [/criteo|taboola|outbrain|adroll|adsrvr|pubmatic|rubicon/i, "advertising", null, "Ad-network tracking / retargeting cookie."],
  [/_pin_|pinterest/i, "social", "Pinterest", "Pinterest — embedded-widget tracking."],
  [/twitter|_twq|guest_id/i, "social", "X Corp.", "X/Twitter — embedded-widget tracking."],
  [/amplitude|mixpanel|segment|heap|matomo|_pk_|plausible/i, "analytics", null, "Product-analytics platform."],
  [/^_iub/i, "necessary", "iubenda S.r.l.", "iubenda — stores your consent choices."],
  [/^ppms/i, "necessary", "Piwik PRO GmbH", "Piwik PRO — privacy/consent state."],
  [/^_sp_/i, "necessary", "Sourcepoint, Inc.", "Sourcepoint — consent management."],
  [/^_evidon|^notice_preferences/i, "necessary", "Crownpeak Technology, Inc.", "Crownpeak/Evidon — consent management."],
  [/^(__cmp|__cf|euconsent|usercentrics|didomi|CookieConsent|cookieyes|osano|termly|cookieinformation|consentpro)/i, "necessary", null, "Consent-management cookie."],
  [/^__(Secure|Host)-/i, "necessary", null, "Security-scoped cookie (__Secure-/__Host- prefix) — usually login/session."],
  [/(^|_)(sess|session|sid|auth|token|login|jwt)($|_)/i, "necessary", null, "Likely a session or authentication cookie."],
  [/csrf|xsrf|nonce/i, "necessary", null, "Security token (CSRF/XSRF protection)."],
  [/(lang|locale|theme|currency|timezone|pref|consent|tz)/i, "functional", null, "Remembers a preference you set."],
];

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
];

/** Look up the organization that owns a setting domain (or null). */
export function ownerForDomain(host) {
  const clean = (host || "").replace(/^\./, "");
  for (const [re, owner] of DOMAINS) {
    if (re.test(clean)) return owner;
  }
  return null;
}

/**
 * Classify a single cookie object (as returned by the cookies API).
 * @returns {{category: string, desc: string, owner: string|null, intrusive: boolean}}
 */
export function classify(cookie) {
  const name = cookie.name || "";
  const host = (cookie.domain || "").replace(/^\./, "");

  if (KNOWN[name]) {
    const { category, owner, desc } = KNOWN[name];
    return { category, desc, owner: owner ?? ownerForDomain(host), intrusive: CATEGORIES[category].intrusive };
  }

  for (const [re, category, owner, desc] of PATTERNS) {
    if (re.test(name)) {
      return { category, desc, owner: owner ?? ownerForDomain(host), intrusive: CATEGORIES[category].intrusive };
    }
  }

  // Name unrecognized: fall back to the setting domain, which often reveals
  // both the owner and the likely category.
  for (const [re, owner, category] of DOMAINS) {
    if (re.test(host)) {
      return {
        category,
        owner,
        desc: `Set by ${owner} — recognized by its domain, exact purpose unconfirmed.`,
        intrusive: CATEGORIES[category].intrusive,
        // We only guessed this from the host. The same domain also sets
        // essential cookies (logins, security), so the cleanup layer must NOT
        // delete inferred cookies — it would log users out. Display only.
        inferred: true,
      };
    }
  }

  return {
    category: "unknown",
    owner: null,
    desc: "Unrecognized cookie — purpose unknown, so treat with caution.",
    intrusive: CATEGORIES.unknown.intrusive,
  };
}
