// Known tracker request endpoints, blocked at the network layer so the tracker
// never loads (not just its cookie removed afterwards).
//
// Each entry is a *host* (declarativeNetRequest matches the host and its
// subdomains). We deliberately scope to dedicated tracking hosts so we don't
// break first-party logins, embeds or CDNs:
//   - "facebook.net" blocks the Meta Pixel without touching facebook.com login.
//   - "bat.bing.com" blocks the UET tag without touching www.bing.com.
//   - YouTube/Vimeo are intentionally absent: blocking them breaks embedded
//     video. Their cookies are still handled at the cookie layer.
//   - Necessary services (Cloudflare, reCAPTCHA, consent platforms) are never
//     network-blocked.

export const TRACKERS = [
  // --- analytics ----------------------------------------------------------
  { domain: "google-analytics.com", category: "analytics", owner: "Google LLC" },
  { domain: "googletagmanager.com", category: "analytics", owner: "Google LLC" },
  { domain: "clarity.ms", category: "analytics", owner: "Microsoft Corporation" },
  { domain: "hotjar.com", category: "analytics", owner: "Hotjar Ltd." },
  { domain: "mixpanel.com", category: "analytics", owner: "Mixpanel, Inc." },
  { domain: "amplitude.com", category: "analytics", owner: "Amplitude, Inc." },
  { domain: "cdn.segment.com", category: "analytics", owner: "Segment / Twilio" },

  // --- advertising --------------------------------------------------------
  { domain: "doubleclick.net", category: "advertising", owner: "Google LLC" },
  { domain: "googlesyndication.com", category: "advertising", owner: "Google LLC" },
  { domain: "googleadservices.com", category: "advertising", owner: "Google LLC" },
  { domain: "facebook.net", category: "advertising", owner: "Meta Platforms, Inc." },
  { domain: "bat.bing.com", category: "advertising", owner: "Microsoft Corporation" },
  { domain: "px.ads.linkedin.com", category: "advertising", owner: "LinkedIn Corporation" },
  { domain: "snap.licdn.com", category: "advertising", owner: "LinkedIn Corporation" },
  { domain: "analytics.tiktok.com", category: "advertising", owner: "TikTok / ByteDance Ltd." },
  { domain: "quantserve.com", category: "advertising", owner: "Quantcast" },
  { domain: "scorecardresearch.com", category: "advertising", owner: "Comscore, Inc." },
  { domain: "criteo.com", category: "advertising", owner: "Criteo S.A." },
  { domain: "taboola.com", category: "advertising", owner: "Taboola, Inc." },
  { domain: "outbrain.com", category: "advertising", owner: "Outbrain, Inc." },
  { domain: "adroll.com", category: "advertising", owner: "NextRoll, Inc." },
  { domain: "adsrvr.org", category: "advertising", owner: "The Trade Desk, Inc." },
  { domain: "pubmatic.com", category: "advertising", owner: "PubMatic, Inc." },
  { domain: "rubiconproject.com", category: "advertising", owner: "Magnite, Inc." },
  { domain: "adnxs.com", category: "advertising", owner: "Xandr / Microsoft" },

  // --- social -------------------------------------------------------------
  { domain: "platform.twitter.com", category: "social", owner: "X Corp." },
  { domain: "ads-twitter.com", category: "social", owner: "X Corp." },
];

// Categories that can be network-blocked, in display order.
export const BLOCKABLE = ["analytics", "advertising", "social"];

export function domainsForCategory(category) {
  return TRACKERS.filter((t) => t.category === category).map((t) => t.domain);
}

// Which tracker category a request host belongs to (or null). Matches the host
// itself and any subdomain.
export function trackerCategory(host) {
  const h = (host || "").toLowerCase();
  for (const t of TRACKERS) {
    if (h === t.domain || h.endsWith("." + t.domain)) return t.category;
  }
  return null;
}

// URL match patterns for a webRequest listener filter, so we only observe
// requests we might block.
export function trackerUrlPatterns() {
  const patterns = [];
  for (const t of TRACKERS) {
    patterns.push(`*://${t.domain}/*`, `*://*.${t.domain}/*`);
  }
  return patterns;
}
