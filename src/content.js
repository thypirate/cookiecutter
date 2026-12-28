// Auto-reject website cookie-consent banners (the OneTrust / Cookiebot / etc.
// popups). Runs in every frame so it can also reach CMP banners rendered inside
// iframes. Strategy:
//   1. Click a known CMP "Reject all" button if present.
//   2. Otherwise click any visible button whose text means "reject".
//   3. If nothing was clickable after a short window, hide known banners.
//
// Plain (non-module) content script: use the chrome/browser global directly.
(function () {
  "use strict";
  const api = globalThis.browser ?? globalThis.chrome;

  // Known "reject / decline" buttons, by CMP.
  const REJECT_SELECTORS = [
    "#onetrust-reject-all-handler", // OneTrust
    ".ot-pc-refuse-all-handler",
    "#CybotCookiebotDialogBodyButtonDecline", // Cookiebot
    "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll",
    "[data-testid='uc-deny-all-button']", // Usercentrics
    "#didomi-notice-disagree-button", // Didomi
    ".didomi-continue-without-agreeing",
    ".qc-cmp2-summary-buttons button[mode='secondary']", // Quantcast
    ".cky-btn-reject", // CookieYes
    "[data-cky-tag='reject-button']",
    ".osano-cm-denyAll", // Osano
    ".osano-cm-button--type_denyAll",
    "[data-tid='banner-decline']", // Termly
    ".t-declineAllButton",
    "#declineButton", // Cookie Information
    "[onclick*='declineAllCategories']",
    ".sp_choice_type_REJECT_ALL", // Sourcepoint
    "button[title='Reject All']",
    ".cmplz-deny", // Complianz (WordPress)
    "._brlbs-refuse-btn", // Borlabs
    "#cookiescript_reject", // CookieScript
    ".cc-nb-reject", // Termly/cookieconsent variants
    "#truste-consent-required", // TrustArc
    ".trustarc-decline-btn",
    ".iubenda-cs-reject-btn", // iubenda
    ".fc-cta-do-not-consent", // Google Funding Choices
    "#tarteaucitronAllDenied2", // tarteaucitron.js
    ".cmpboxbtnno", // consentmanager.net
    "[data-cc-action='reject']", // cookieconsent v3
  ];

  // Container elements to hide if no reject button could be clicked.
  const HIDE_SELECTORS = [
    "#onetrust-consent-sdk",
    "#CybotCookiebotDialog",
    "#usercentrics-root",
    "#didomi-host",
    ".qc-cmp2-container",
    "#qc-cmp2-container",
    ".cky-consent-container",
    ".cky-modal",
    ".osano-cm-window",
    "#truste-consent-track",
    ".coi-banner__wrapper",
    "[class^='sp_message_container']",
    "[id^='sp_message_container']",
    ".cmplz-cookiebanner",
  ];

  // Text that means "reject"; and text we must never click ("accept").
  const REJECT_TEXT = [
    /\breject all\b/i,
    /reject non[- ]?essential/i,
    /reject optional/i,
    /\bdecline all\b/i,
    /\bdecline\b/i,
    /\bdeny all\b/i,
    /only (strictly )?(necessary|essential|required)/i,
    /(necessary|essential) (cookies )?only/i,
    /\brefuse all\b/i,
    /continue without accepting/i,
    /do not (consent|accept|agree|sell)/i,
    /\bi decline\b/i,
  ];
  const ACCEPT_TEXT = /accept|agree|allow all|got it|enable|i'?m ok|sounds good/i;

  function isVisible(el) {
    if (!el || el.disabled) return false;
    const rects = el.getClientRects();
    if (!rects.length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  // Walk the document and all open shadow roots.
  function* allRoots(root) {
    yield root;
    const hosts = root.querySelectorAll("*");
    for (const el of hosts) {
      if (el.shadowRoot) yield* allRoots(el.shadowRoot);
    }
  }

  function clickReject() {
    // 1) Known CMP buttons.
    for (const root of allRoots(document)) {
      for (const sel of REJECT_SELECTORS) {
        let el;
        try {
          el = root.querySelector(sel);
        } catch {
          continue;
        }
        if (el && isVisible(el)) {
          el.click();
          return true;
        }
      }
    }
    // 2) Text heuristic.
    for (const root of allRoots(document)) {
      const candidates = root.querySelectorAll(
        "button, a, [role='button'], input[type='button'], input[type='submit']"
      );
      for (const el of candidates) {
        const text = (el.innerText || el.textContent || el.value || "").trim();
        if (!text || text.length > 40) continue;
        if (ACCEPT_TEXT.test(text)) continue;
        if (REJECT_TEXT.some((re) => re.test(text)) && isVisible(el)) {
          el.click();
          return true;
        }
      }
    }
    return false;
  }

  // EasyList Cookie List generic hide selectors (loaded by banner-db.js),
  // batched into combined selectors so the one-shot fallback stays fast.
  const EASYLIST_HIDE = (() => {
    const list = globalThis.__CG_EASYLIST_HIDE;
    if (!Array.isArray(list)) return [];
    const chunks = [];
    for (let i = 0; i < list.length; i += 400) {
      chunks.push(list.slice(i, i + 400).join(","));
    }
    return chunks;
  })();

  function hideKnownBanners() {
    let hid = false;
    for (const root of allRoots(document)) {
      for (const sel of [...HIDE_SELECTORS, ...EASYLIST_HIDE]) {
        let nodes;
        try {
          nodes = root.querySelectorAll(sel);
        } catch {
          continue;
        }
        for (const el of nodes) {
          el.style.setProperty("display", "none", "important");
          hid = true;
        }
      }
    }
    // Many CMPs also lock page scroll; restore it.
    if (hid) {
      document.documentElement.style.removeProperty("overflow");
      document.body && document.body.style.removeProperty("overflow");
    }
    return hid;
  }

  function run() {
    let done = false;
    const finish = () => {
      done = true;
      observer.disconnect();
      clearInterval(poll);
      clearTimeout(stop);
    };

    const attempt = () => {
      if (done) return;
      if (clickReject()) finish();
    };

    // Re-check as the banner is injected/changes.
    const observer = new MutationObserver(attempt);
    observer.observe(document.documentElement, { childList: true, subtree: true });

    // Also poll briefly (some CMPs render in stages).
    const poll = setInterval(attempt, 400);

    // Give up after 8s: if we never found a reject button, hide the banner.
    const stop = setTimeout(() => {
      if (!done) {
        if (!clickReject()) hideKnownBanners();
        finish();
      }
    }, 8000);

    attempt();
  }

  api.storage.local.get("autoReject", (res) => {
    const enabled = res?.autoReject ?? true;
    if (enabled) run();
  });
})();
