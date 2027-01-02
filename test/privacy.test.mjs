// Privacy boundary checks for the shipped extension:
//   • exact manifest permissions, CSP directives, script order and packaged paths
//   • no network, remote resource, navigation, form, external messaging,
//     dynamic code or sync-storage sinks in shipped JS, HTML and CSS
//   • generated banner data is only the fixed assignment plus a JSON string array
//   • the popup does not query cookies or enable controls without a valid page
import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../dist", import.meta.url));
const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const readProject = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const manifest = JSON.parse(read("manifest.json"));

const ALLOWED_DIRECTIVES = {
  "default-src": ["'none'"],
  "script-src": ["'self'"],
  "style-src": ["'self'"],
  "img-src": ["'self'"],
  "connect-src": ["'none'"],
  "form-action": ["'none'"],
};

const EXPECTED_PACKAGED = [
  "src/background.js",
  "src/banner-db.js",
  "src/browser.js",
  "src/content.js",
  "src/cookie-db.js",
  "src/explain-cookie.js",
  "src/follow.js",
  "src/icons/icon128.png",
  "src/icons/icon16.png",
  "src/icons/icon32.png",
  "src/icons/icon48.png",
  "src/page.js",
  "src/policy-changes.js", "src/policy-cookies.js",
  "src/policy-rules.js",
  "src/popup.css",
  "src/popup.html",
  "src/popup.js",
  "src/reader.js",
  "src/storage.js",
  "src/unblock.js",
];

function parseCsp(value) {
  assert.equal(typeof value, "string", "CSP must be a string");
  const directives = new Map();
  for (const raw of value.split(";")) {
    const part = raw.trim();
    if (!part) continue;
    const [name, ...tokens] = part.split(/\s+/);
    assert.equal(directives.has(name), false, `duplicate CSP directive: ${name}`);
    assert.ok(tokens.length > 0, `empty CSP directive: ${name}`);
    directives.set(name, tokens);
  }
  return directives;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const FORBIDDEN_NAMES = [
  "fetch",
  "XMLHttpRequest",
  "sendBeacon",
  "WebSocket",
  "WebSocketStream",
  "EventSource",
  "WebTransport",
  "RTCPeerConnection",
  "RTCDataChannel",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "getUserMedia",
  "getDisplayMedia",
  "mediaDevices",
  "eval",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "importScripts",
  "postMessage",
  "onMessageExternal",
  "sendMessageExternal",
  "connectNative",
  "sendNativeMessage",
  "externally_connectable",
];

function scanJs(source) {
  const findings = [];
  for (const name of FORBIDDEN_NAMES) {
    // Word boundaries catch plain calls, spaced dot access and quoted bracket
    // keys (window . fetch, window.fetch, window["fetch"], window [ 'fetch' ]).
    const re = new RegExp(
      `(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`
    );
    if (re.test(source)) findings.push(`forbidden API: ${name}`);
  }
  if (/\bRTC[A-Z]\w*/.test(source)) findings.push("WebRTC API");
  if (/\bimport\s*\(/.test(source)) findings.push("dynamic import");
  if (/\bset(?:Timeout|Interval)\s*\(\s*(['"`])/.test(source)) {
    findings.push("string timer");
  }
  if (/\bdocument\s*\.\s*write(?:ln)?\s*\(/.test(source)) {
    findings.push("document.write");
  }
  if (
    /\.\s*(?:href|assign|replace|reload|pathname|search|hash)\b/.test(
      source
    ) &&
    /\blocation\b/.test(source)
  ) {
    findings.push("navigation");
  }
  if (/\b(?:window|document|top|parent|self|globalThis)\s*\.\s*location\b/.test(source)) {
    findings.push("navigation");
  }
  if (
    /(?<![\w$.])location\s*(?:\+?=|-=|\*=|\/=|%=|\?\?=|\|\|=|&&=)/.test(source) ||
    /\b(?:window|document|top|parent|self|globalThis)\s*\[\s*['"`]\s*location\s*['"`]\s*\]/.test(source)
  ) {
    findings.push("navigation");
  }
  if (
    /\bopen\s*\(/.test(source) ||
    /\[\s*['"`]\s*open\s*['"`]\s*\]\s*\(/.test(source)
  ) {
    findings.push("navigation");
  }
  // Tabs and windows: only these uses. OPEN_PAGE and PAGE_MESSAGE are taken out before.
  let rest = source;
  for (const use of TAB_USES) rest = rest.split(use).join("null");
  if (/\btabs\b|["'`]tabs["'`]/.test(rest.replace(/\/\/.*$/gm, ""))) findings.push("other use of tabs");
  if (/\bwindows\s*(?:\?\.|\.|\[)|\.\s*windows\b|\{[^{}]*\bwindows\b[^{}]*\}\s*=|\bopenOptionsPage\b|\bnavigation\s*(?:\?\.|\.|\[)|\b(?:window|globalThis|self)\s*(?:\?\.)?\s*\.?\s*open\b|\{[^{}]*\bopen\b[^{}]*\}\s*=\s*(?:window|globalThis|self)/.test(source)) {
    findings.push("window navigation");
  }
  if (/\bsendMessage\b(?!["'`]?\s*\]?\s*(?:\?\.)?\()/.test(source)) findings.push("sendMessage under another name");
  if (/\bhistory\s*\.\s*(?:pushState|replaceState|back|forward|go)\b/.test(source)) {
    findings.push("navigation");
  }
  if (
    /\bsubmit\s*\(/.test(source) ||
    /\[\s*['"`]\s*submit\s*['"`]\s*\]\s*\(/.test(source)
  ) {
    findings.push("form submit");
  }
  if (/\brequestSubmit\s*\(/.test(source)) findings.push("form submit");
  if (/\bformAction\b/.test(source)) findings.push("form action");
  if (/\bdocument\s*\.\s*forms\b/.test(source)) findings.push("document.forms");
  if (
    /\bsendMessage\s*\(\s*(['"`])/.test(source) ||
    /\[\s*['"`]\s*sendMessage\s*['"`]\s*\]\s*\(\s*(['"`])/.test(source) ||
    /\bsendMessage\s*\((?!\s*\{)/.test(source) ||
    /\[\s*['"`]\s*sendMessage\s*['"`]\s*\]\s*\((?!\s*\{)/.test(source)
  ) {
    findings.push("external messaging");
  }
  if (
    /\bruntime\s*\.\s*connect\s*\(/.test(source) ||
    /\bruntime\s*\[\s*['"`]\s*connect\s*['"`]\s*\]\s*\(/.test(source)
  ) {
    findings.push("external messaging");
  }
  if (
    /\bstorage\s*(?:\.\s*sync\b|\[\s*['"`]\s*sync\s*['"`]\s*\])/.test(source) ||
    /\{[^{}]*\bsync\b[^{}]*\}\s*=\s*[^;\n]*\bstorage\b/.test(source)
  ) {
    findings.push("sync storage");
  }
  if (/\b(?:https?|wss?):\/\//i.test(source)) findings.push("remote URL literal");
  return findings;
}

function scanContentJs(source) {
  const findings = scanJs(source);
  for (const name of ["createElement", "setAttribute", "insertAdjacentHTML", "Reflect"]) {
    const re = new RegExp(`(?<![\\w$])${name}(?![\\w$])`);
    if (re.test(source)) findings.push(`forbidden content API: ${name}`);
  }
  if (/\bnew\s+(?:Image|Audio)\b/.test(source)) {
    findings.push("forbidden content resource constructor");
  }
  if (/\burl\s*\(/i.test(source)) findings.push("forbidden content CSS url()");
  if (/\bsendMessage\s*\(/.test(source)) {
    findings.push("forbidden content sendMessage");
  }
  if (/\b(?:globalThis|window|self)\s*(?:\?\.)?\s*\[/.test(source)) {
    findings.push("forbidden content bracket global");
  }
  const props = "src|srcset|href|action|innerHTML|outerHTML|background";
  const propertyAssign = new RegExp(
    `(?:\\.\\s*(?:${props})|\\[\\s*['"\`]\\s*(?:${props})\\s*['"\`]\\s*\\])\\s*(?:\\+?=)`
  );
  const bareAssign = new RegExp(
    `(?<![\\w$.'"\`-])(?:${props})\\s*(?:\\+?=)`
  );
  if (propertyAssign.test(source) || bareAssign.test(source)) {
    findings.push("forbidden content property assignment");
  }
  return findings;
}

function scanHtml(source) {
  const findings = [];
  const attrRe =
    /\b(src|href|srcset|poster|action|formaction|data|cite|background)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const match of source.matchAll(attrRe)) {
    const name = match[1].toLowerCase();
    const value = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!value) continue;
    if (name === "action" || name === "formaction") {
      findings.push(`form attribute: ${name}`);
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) {
      findings.push(`remote/absolute attribute: ${name}=${value}`);
    }
  }
  if (/<form\b/i.test(source)) findings.push("form element");
  if (/<base\b/i.test(source)) findings.push("base element");
  if (/<iframe\b/i.test(source)) findings.push("iframe element");
  if (/<style\b/i.test(source)) findings.push("inline style block");
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i.test(source)) {
    findings.push("meta refresh");
  }
  for (const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1];
    if (/\bon[a-z]+\s*=/i.test(attrs)) findings.push("inline event handler");
    if (match[2].trim()) findings.push("inline script body");
    if (!/\bsrc\s*=/i.test(attrs) && match[2].trim()) {
      findings.push("inline script");
    }
  }
  if (/\son[a-z]+\s*=/i.test(source.replace(/<script\b[\s\S]*?<\/script>/gi, ""))) {
    findings.push("inline event handler");
  }
  return findings;
}

function scanCss(source) {
  const findings = [];
  if (/@import\b/i.test(source)) findings.push("CSS @import");
  if (/\burl\s*\(/i.test(source)) findings.push("CSS url()");
  if (/\bexpression\s*\(/i.test(source)) findings.push("CSS expression()");
  if (/\bbehavior\s*:/i.test(source)) findings.push("CSS behavior");
  if (/\b(?:https?|wss?):\/\//i.test(source)) findings.push("remote URL literal");
  return findings;
}

// The only message to a page. The popup may send it once, in exactly this form.
const PAGE_MESSAGE =
  'browser.tabs.sendMessage(target.tabId, { type, url: target.url }, { frameId: 0 })';
const BANNER_RESULT_MESSAGE =
  'browser.tabs.sendMessage(target.tabId, { type: "banner-result" })';
// The only way to open a page. The popup may do it in one place, in exactly this form.
const OPEN_PAGE = "browser.tabs.create({ url: address })";
const TAB_USES = [
  "await browser.tabs.query({ active: true, currentWindow: true })",
  "await browser.tabs.get(msg.tabId)",
  "browser.tabs.onUpdated.addListener((tabId, info) => {",
];

function scanPopupJs(source) {
  const opened = source.split(OPEN_PAGE);
  const parts = opened.join("null").split(PAGE_MESSAGE);
  const resultParts = parts.join("null").split(BANNER_RESULT_MESSAGE);
  const findings = scanJs(resultParts.join("null"));
  if (parts.length > 2) findings.push("second page message");
  if (resultParts.length > 2) findings.push("second banner result message");
  if (opened.length > 2) findings.push("second way to open a page");
  if (opened.slice(0, -1).some((part) => /[\w$.]$/.test(part))) findings.push("other way to open a page");
  if (parts.slice(0, -1).some((part) => /[\w$.]$/.test(part))) findings.push("other page message");
  if (resultParts.slice(0, -1).some((part) => /[\w$.]$/.test(part))) findings.push("other banner result message");
  // Every other message goes to our own worker, written out in full.
  const rest = resultParts.join("null").split("browser.runtime.sendMessage({").join("null");
  if (/sendMessage/.test(rest)) findings.push("other page message");
  return findings;
}

function scanShipped(rel, source) {
  if (["src/content.js", "src/reader.js", "src/unblock.js"].includes(rel)) return scanContentJs(source);
  if (rel === "src/popup.js") return scanPopupJs(source);
  if (rel.endsWith(".js")) return scanJs(source);
  if (rel.endsWith(".html")) return scanHtml(source);
  if (rel.endsWith(".css")) return scanCss(source);
  return [];
}

function collectPackaged() {
  const files = new Set();
  const add = (rel, base = "") => {
    const resolved = path.posix.normalize(
      base ? path.posix.join(base, rel) : rel
    );
    assert.ok(
      !resolved.startsWith("../") && !path.posix.isAbsolute(resolved),
      `path escapes the extension root: ${rel}`
    );
    assert.ok(
      existsSync(path.join(ROOT, resolved)),
      `missing packaged file: ${resolved}`
    );
    files.add(resolved);
  };

  add(manifest.background.service_worker);
  for (const cs of manifest.content_scripts) {
    for (const js of cs.js ?? []) add(js);
    for (const css of cs.css ?? []) add(css);
  }
  add(manifest.action.default_popup);
  for (const icon of Object.values(manifest.icons ?? {})) add(icon);

  for (const html of [...files].filter((f) => f.endsWith(".html"))) {
    const dir = path.posix.dirname(html);
    const source = read(html);
    for (const match of source.matchAll(
      /<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi
    )) {
      const value = match[1].trim();
      if (value.startsWith("#")) continue;
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) continue;
      add(value, dir);
    }
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const js of [...files].filter((f) => f.endsWith(".js"))) {
      if (js === "src/banner-db.js") continue;
      const dir = path.posix.dirname(js);
      const source = read(js);
      for (const match of source.matchAll(
        /\b(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g
      )) {
        const spec = match[1];
        assert.ok(
          spec.startsWith("./") || spec.startsWith("../"),
          `non-local import in ${js}: ${spec}`
        );
        const before = files.size;
        add(spec, dir);
        if (files.size !== before) grew = true;
      }
    }
  }
  return files;
}

function walkShippingSources(dir = "src") {
  const out = [];
  for (const entry of readdirSync(path.join(ROOT, dir))) {
    const rel = path.posix.join(dir, entry);
    if (statSync(path.join(ROOT, rel)).isDirectory()) {
      out.push(...walkShippingSources(rel));
    } else if (/\.(?:js|html|css)$/.test(rel)) {
      out.push(rel);
    }
  }
  return out.sort();
}

function walkFiles(dir = "") {
  const out = [];
  const entries = readdirSync(path.join(ROOT, dir));
  for (const entry of entries) {
    const rel = path.posix.join(dir, entry);
    if (statSync(path.join(ROOT, rel)).isDirectory()) {
      out.push(...walkFiles(rel));
    } else {
      out.push(rel);
    }
  }
  return out.sort();
}

// ── Manifest and CSP ─────────────────────────────────────────────────────────
test("manifest keeps only cookies, storage and existing host access", () => {
  assert.deepEqual(manifest.permissions, ["cookies", "storage"]);
  assert.deepEqual(manifest.host_permissions, ["<all_urls>"]);
  assert.equal(manifest.permissions.includes("tabs"), false, "tabs is removed");
});

test("step 5b the version is the same everywhere", () => {
  const packageJson = JSON.parse(readProject("package.json"));
  const packageLock = JSON.parse(readProject("package-lock.json"));
  assert.equal(manifest.version, "0.4.0");
  assert.equal(packageJson.version, "0.4.0");
  assert.equal(packageLock.version, "0.4.0");
  assert.equal(packageLock.packages[""].version, "0.4.0");
  assert.match(
    readProject("README.md"),
    /The Platter is an early 0\.4\.0 release\./
  );
});

test("manifest has no unexpected entries or origins", () => {
  assert.deepEqual(Object.keys(manifest).sort(), [
    "action",
    "background",
    "browser_specific_settings",
    "content_scripts",
    "content_security_policy",
    "description",
    "host_permissions",
    "icons",
    "manifest_version",
    "minimum_chrome_version",
    "name",
    "permissions",
    "version",
  ]);
  // Chrome starts the service worker and Firefox the script. Both are the same file.
  assert.deepEqual(manifest.background, {
    service_worker: "src/background.js",
    scripts: ["src/background.js"],
    type: "module",
  });
  assert.deepEqual(manifest.browser_specific_settings, {
    gecko: { id: "the-platter@ricardo.dev", strict_min_version: "162.0", data_collection_permissions: { required: ["none"] } },
  });
  assert.deepEqual(Object.keys(manifest.action).sort(), [
    "default_popup",
    "default_title",
  ]);
  assert.equal(manifest.minimum_chrome_version, "130");
  assert.deepEqual(Object.keys(manifest.icons).sort(), ["128", "16", "32", "48"]);
  assert.equal(manifest.content_scripts.length, 2);
  assert.deepEqual(
    Object.keys(manifest.content_scripts[0]).sort(),
    ["all_frames", "js", "matches", "run_at"]
  );
  assert.deepEqual(manifest.content_scripts[0].matches, ["<all_urls>"]);
  assert.equal(manifest.content_scripts[0].run_at, "document_idle");
  assert.equal(manifest.content_scripts[0].all_frames, true);
});

test("manifest content script order is banner-db.js then content.js", () => {
  assert.deepEqual(manifest.content_scripts[0].js, [
    "src/banner-db.js",
    "src/content.js",
  ]);
});

test("step 8a the reader and Unblock run in the top frame only and are plain scripts", () => {
  assert.equal(manifest.content_scripts.length, 2);
  assert.deepEqual(manifest.content_scripts[1], {
    matches: ["<all_urls>"],
    js: ["src/reader.js", "src/unblock.js"],
    run_at: "document_idle",
  });
  const readsCookie = /\bstorage\b|\.\s*cookie|\[\s*["'`]cookie|cookieStore|\{[^{}]*\bcookie\b[^{}]*\}\s*=/i;
  for (const file of ["src/reader.js", "src/unblock.js"]) {
    assert.doesNotMatch(read(file), /^\s*(?:import|export)\b/m, file);
    assert.doesNotMatch(read(file), readsCookie, file);
  }
  assert.doesNotMatch(read("src/unblock.js"), /\bclick\s*\(|dispatchEvent|\bsubmit|console|addEventListener/);
  assert.match("const { cookie } = document;", readsCookie);
});

test("step 8d review the popup and the page scripts know only three page messages", () => {
  const known = ["find-privacy-pages", "read-page", "unblock"];
  const typesIn = (source, pattern) => [...new Set([...source.matchAll(pattern)].map((match) => match[1]))].sort();
  assert.deepEqual(typesIn(read("src/reader.js"), /\btype\s*===\s*"([^"]+)"/g), known.slice(0, 2));
  assert.deepEqual(typesIn(read("src/unblock.js"), /\btype\s*!==\s*"([^"]+)"/g), ["unblock"]);
  assert.equal(read("src/unblock.js").match(/\btype\b/g).length, 2, "read once, compared once");
  assert.deepEqual(typesIn(read("src/popup.js"), /\baskPage\(\s*"([^"]+)"/g), known);
  assert.equal(read("src/popup.js").match(/\baskPage\(/g).length, 4, "one function, three calls");
  assert.equal(read("src/reader.js").match(/\btype\b/g).length, 3, "read once, compared twice");
  assert.deepEqual(typesIn(read("src/content.js"), /\btype\s*!==\s*"([^"]+)"/g), ["banner-result"]);
  assert.equal(read("src/content.js").match(/\bruntime\.onMessage\.addListener/g).length, 1);
});

test("step 9a page text is saved in one place, and only the popup can ask for it", () => {
  const follow = read("src/follow.js");
  for (const call of ["set({ [key]: record })", "remove(PREFIX + address)", "clear()"]) {
    assert.equal(follow.split(`browser.storage.local.${call}`).length, 2, call);
  }
  assert.equal(follow.match(/\.storage\b/g).length, 7, "three reads, three writes and one listener");
  assert.doesNotMatch(follow, /sendMessage|console|browser\.(?:tabs|cookies|runtime)/);
  for (const file of ["background", "content", "reader", "unblock", "popup", "storage", "page", "policy-rules", "policy-cookies", "policy-changes", "cookie-db", "explain-cookie"]) {
    const source = read(`src/${file}.js`);
    assert.equal(source.includes('"./follow.js"'), file === "popup", file);
    assert.doesNotMatch(source, /\.\s*clear\s*\(|followed:/, file);
  }
  assert.doesNotMatch(read("src/popup.js"), /\.\s*storage\b|\[\s*["'`]storage/);
});

test("step 8a the scanner allows one exact page message, in the popup only", () => {
  assert.equal(read("src/popup.js").split(PAGE_MESSAGE).length, 2, "sent in one place");
  const allowed = `await ${PAGE_MESSAGE};`;
  assert.deepEqual(scanShipped("src/popup.js", allowed), []);
  for (const [rel, source] of [
    ["src/popup.js", allowed + allowed],
    ["src/popup.js", allowed.replace("{ type,", "{ type, title,")],
    ["src/popup.js", allowed.replace("frameId: 0", "frameId: 1")],
    ["src/popup.js", allowed + 'browser.tabs.sendMessage(1, {});'],
    ["src/popup.js", allowed + 'browser.tabs["sendMessage"]({ a: 1 });'],
    ["src/popup.js", allowed + "(browser.tabs).sendMessage?.(22, {});"],
    ["src/popup.js", allowed + "const { sendMessage } = browser.tabs;"],
    ["src/popup.js", "await other" + PAGE_MESSAGE],
    ["src/background.js", allowed],
    ["src/reader.js", allowed],
  ]) {
    assert.notDeepEqual(scanShipped(rel, source), [], `${rel}: ${source}`);
  }
});

test("step 11c the scanner allows one exact banner result message", () => {
  assert.equal(read("src/popup.js").split(BANNER_RESULT_MESSAGE).length, 2, "sent in one place");
  const allowed = `await ${PAGE_MESSAGE}; await ${BANNER_RESULT_MESSAGE};`;
  assert.deepEqual(scanShipped("src/popup.js", allowed), []);
  for (const [rel, source] of [
    ["src/popup.js", allowed + allowed],
    ["src/popup.js", allowed + BANNER_RESULT_MESSAGE.replace('"banner-result"', '"other"')],
    ["src/popup.js", allowed + BANNER_RESULT_MESSAGE.replace("{ type:", "{ type, url: target.url },")],
    ["src/popup.js", BANNER_RESULT_MESSAGE.replace("target.tabId", "target.id")],
    ["src/content.js", BANNER_RESULT_MESSAGE],
    ["src/background.js", BANNER_RESULT_MESSAGE],
  ]) {
    assert.notDeepEqual(scanShipped(rel, source), [], `${rel}: ${source}`);
  }
  assert.deepEqual(
    scanShipped(
      "src/content.js",
      'api.runtime.onMessage.addListener((message, sender, sendResponse) => sendResponse({ banner: "hidden" }))'
    ),
    []
  );
});

test("step 8c the scanner allows one exact way to open a page, in the popup only", () => {
  assert.equal(read("src/popup.js").split(OPEN_PAGE).length, 2, "opened in one place");
  const allowed = `await ${OPEN_PAGE};`;
  assert.deepEqual(scanShipped("src/popup.js", allowed), []);
  for (const [rel, source] of [
    ["src/popup.js", allowed + allowed],
    ["src/popup.js", allowed.replace("address", "other")],
    ["src/popup.js", "await other" + OPEN_PAGE],
    ["src/popup.js", 'browser.tabs["create"]({ url })'],
    ["src/popup.js", "const { create } = browser.tabs; create({ url })"],
    ["src/popup.js", "browser.tabs.update(1, { url })"],
    ["src/popup.js", "browser.tabs.duplicate(1)"],
    ["src/popup.js", "browser.windows.create({ url })"],
    ["src/popup.js", "window.open(url)"],
    ["src/popup.js", "browser.tabs.move(1, { index: 0 })"],
    ["src/popup.js", "const t = browser.tabs; t.create({ url })"],
    ["src/popup.js", "const { create: go } = browser[\"tabs\"]; go({ url })"],
    ["src/popup.js", "browser.tabs.connect(1)"],
    ["src/popup.js", "const { create } = browser.windows; create({ url })"],
    ["src/popup.js", "const { windows } = browser; windows.create({ url })"],
    ["src/popup.js", "const go = window.open; go(url)"],
    ["src/popup.js", "const { open: go } = window; go(url)"],
    ["src/popup.js", "navigation.navigate(url)"],
    ["src/background.js", "const s = browser.tabs.sendMessage; s(1, {})"],
    ["src/background.js", "const send = browser.runtime.sendMessage; send({})"],
    ["src/background.js", allowed],
    ["src/reader.js", allowed],
  ]) {
    assert.notDeepEqual(scanShipped(rel, source), [], `${rel}: ${source}`);
  }
});

test("manifest CSP has the exact directive set and no added origins", () => {
  assert.deepEqual(Object.keys(manifest.content_security_policy), [
    "extension_pages",
  ]);
  const csp = manifest.content_security_policy.extension_pages;
  const directives = parseCsp(csp);
  assert.deepEqual([...directives.keys()].sort(), Object.keys(ALLOWED_DIRECTIVES).sort());
  for (const [name, tokens] of Object.entries(ALLOWED_DIRECTIVES)) {
    assert.deepEqual(directives.get(name), tokens, `${name} tokens`);
  }
  assert.equal(csp.includes("unsafe-inline"), false);
  assert.equal(csp.includes("unsafe-eval"), false);
  assert.equal(csp.includes("*"), false);
  assert.equal(/https?:|wss?:/.test(csp), false);
  assert.throws(
    () => parseCsp("default-src 'none'; default-src 'self'"),
    /duplicate CSP directive/
  );
});

// ── Packaged paths and shipped sources ───────────────────────────────────────
test("packaged paths resolve and match the expected extension files", () => {
  const packaged = collectPackaged();
  assert.deepEqual([...packaged].sort(), EXPECTED_PACKAGED);
  for (const source of walkShippingSources()) {
    assert.ok(packaged.has(source), `shipped source is packaged: ${source}`);
  }
});

test("dist holds exactly the expected build files", () => {
  assert.deepEqual(walkFiles(), [
    ...EXPECTED_PACKAGED,
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "manifest.json",
  ].sort());
});

test("content build stays a plain script", () => {
  assert.doesNotMatch(read("src/content.js"), /^\s*(?:import|export)\b/m);
});

test("shipped JS, HTML and CSS contain no network or privacy escape sinks", () => {
  const findings = [];
  for (const rel of walkShippingSources()) {
    if (rel === "src/banner-db.js") continue; // validated as generated data
    const result = scanShipped(rel, read(rel));
    for (const finding of result) findings.push(`${rel}: ${finding}`);
  }
  assert.deepEqual(findings, []);
});

test("generated banner data is a fixed assignment plus a JSON string array", () => {
  const source = read("src/banner-db.js");
  const withoutHeader = source.replace(/^(?:\/\/[^\n]*\n)+/, "");
  const match = withoutHeader.match(
    /^globalThis\.__CG_EASYLIST_HIDE = (\[[\s\S]*\]);\s*$/
  );
  assert.ok(match, "banner-db.js must contain only the fixed assignment");
  const list = JSON.parse(match[1]);
  assert.ok(Array.isArray(list) && list.length > 0, "selector list is not empty");
  for (const item of list) {
    assert.equal(typeof item, "string");
    assert.ok(item.length > 0);
  }
});

// ── Scanner unit tests ───────────────────────────────────────────────────────
test("scanner rejects every forbidden call and reference form", () => {
  const forbidden = [
    'fetch("https://example.com")',
    'window . fetch("/x")',
    'globalThis["fetch"]("/x")',
    "globalThis [ 'fetch' ]('/x')",
    "window['XMLHttpRequest']",
    'navigator . sendBeacon("/x")',
    'new window.WebSocket("wss://example.com")',
    'new EventSource("/x")',
    "new RTCPeerConnection()",
    'new WebTransport("https://example.com")',
    'eval("1")',
    'new Function("return 1")()',
    'importScripts("/x.js")',
    'parent.postMessage("x", "*")',
    "chrome.runtime.onMessageExternal.addListener(fn)",
    "chrome.runtime.sendMessageExternal(id, msg)",
    'chrome.runtime.sendNativeMessage("app", msg)',
    'window.location = "https://example.com"',
    'location.assign("/x")',
    "history.pushState({}, '', '/x')",
    'window.open("https://example.com")',
    "document.forms[0].requestSubmit()",
    'chrome.storage.sync.set({ a: 1 })',
    'globalThis.storage["sync"].get()',
    'setTimeout("alert(1)", 1)',
    'await import("https://example.com/x.js")',
  ];
  for (const snippet of forbidden) {
    assert.ok(
      scanJs(snippet).length > 0,
      `scanner should flag: ${snippet}`
    );
  }
});

test("scanner rejects forbidden HTML and CSS forms", () => {
  const forbiddenHtml = [
    '<script src="https://example.com/x.js"></script>',
    '<link rel="stylesheet" href="//example.com/x.css">',
    '<img src="http://example.com/x.png">',
    "<form action=\"/x\"></form>",
    '<a href="javascript:alert(1)">x</a>',
    '<button onclick="x()">x</button>',
    "<style>body{}</style>",
    '<meta http-equiv="refresh" content="0;url=https://example.com">',
    "<base href=\"/x/\">",
    '<script>alert(1)</script>',
  ];
  for (const snippet of forbiddenHtml) {
    assert.ok(
      scanHtml(snippet).length > 0,
      `scanner should flag HTML: ${snippet}`
    );
  }
  const forbiddenCss = [
    '@import "https://example.com/x.css";',
    "body { background: url(https://example.com/x.png); }",
    "body { width: expression(alert(1)); }",
    "body { behavior: url(x.htc); }",
  ];
  for (const snippet of forbiddenCss) {
    assert.ok(
      scanCss(snippet).length > 0,
      `scanner should flag CSS: ${snippet}`
    );
  }
});

test("scanner rejects the missed navigation, form, messaging, sync and content forms", () => {
  const content = (snippet) => scanShipped("src/content.js", snippet);
  const cases = [
    ["navigation open", scanJs, "open(u)"],
    ["navigation bracket open", scanJs, "window['open'](u)"],
    ["navigation location assign", scanJs, "location = u"],
    ["navigation bracket location", scanJs, "window['location'] = u"],
    ["form submit", scanJs, "f.submit()"],
    ["external sendMessage", scanJs, "runtime.sendMessage('other-id', x)"],
    ["external connect", scanJs, "runtime.connect('other-id')"],
    ["sync storage destructure", scanJs, "const {sync} = api.storage"],
    ["content new Image src", content, "new Image().src = u"],
    ["content createElement img", content, "document.createElement('img').src = u"],
    ["content createElement script", content, "document.createElement('script').src = u"],
    ["content createElement iframe", content, "document.createElement('iframe').src = u"],
    ["content setAttribute", content, "el.setAttribute('src', u)"],
    ["content innerHTML remote image", content, "el.innerHTML = '<img src=\"//example.com/x.png\">'"],
    ["content style background url", content, "el.style.background = 'url(//example.com/x.png)'"],
    ["content anchor href click", content, "a.href = u; a.click()"],
    ["content srcset", content, "el.srcset = u"],
    ["content outerHTML", content, "el.outerHTML = '<div></div>'"],
    ["content action", content, "el.action = u"],
    ["content bracket background", content, "el.style['background'] = x"],
    ["content innerHTML +=", content, "el.innerHTML += x"],
    ["content src +=", content, "el.src += u"],
    ["content new Audio", content, "new Audio(u)"],
    ["content insertAdjacentHTML", content, "el.insertAdjacentHTML('beforeend', x)"],
    ["content sendMessage", content, "browser.runtime.sendMessage({ type: 'x' })"],
    ["content Reflect", content, "Reflect.get(obj, 'x')"],
    ["content globalThis bracket", content, "globalThis['x']"],
    ["content window bracket", content, "window['x']"],
    ["content self bracket", content, "self['x']"],
    ["content css url(", content, "el.style.cssText = 'background:url(x)'"],
  ];
  const missed = [];
  for (const [name, scanner, snippet] of cases) {
    if (!scanner(snippet).length) missed.push(`${name}: ${snippet}`);
  }
  assert.deepEqual(missed, [], "scanner should flag every missed form");
});

test("scanner requires sendMessage to receive an object literal", () => {
  for (const snippet of [
    "runtime.sendMessage(message)",
    "runtime.sendMessage(someVariable, cb)",
    "chrome.runtime.sendMessage('other-extension', msg)",
    "runtime['sendMessage'](target, msg)",
    "runtime . sendMessage ( someVariable )",
    "runtime.sendMessage()",
  ]) {
    assert.ok(scanJs(snippet).length > 0, `scanner should flag: ${snippet}`);
  }
  for (const snippet of [
    "browser.runtime.sendMessage({ type: 'sweep', domain, category })",
    "browser.runtime.sendMessage( { type: 'sweep' } )",
    "browser.runtime['sendMessage']({ type: 'sweep' })",
  ]) {
    assert.deepEqual(scanJs(snippet), [], `scanner should accept: ${snippet}`);
  }
});

test("scanner accepts benign local imports, CSS and runtime messages", () => {
  assert.deepEqual(
    scanJs(`
      import browser from "./browser.js";
      import { getState } from "./storage.js";
      export async function go() {
        const state = await getState();
        await browser.runtime.sendMessage({ type: "sweep", domain: state.domain });
        browser.runtime.onMessage.addListener((msg) => msg);
        setInterval(() => {}, 400);
      }
    `),
    []
  );
  assert.deepEqual(
    scanShipped(
      "src/popup.js",
      `const el = document.createElement("div");
       el.innerHTML = "<b>x</b>";
       browser.runtime.sendMessage({ type: "sweep", domain: "example.com" });`
    ),
    []
  );
  assert.deepEqual(scanHtml('<link rel="stylesheet" href="popup.css" /><script type="module" src="popup.js"></script>'), []);
  assert.deepEqual(
    scanCss(":root { --bg: #1b1d23; } body { color: var(--bg); }"),
    []
  );
});

// ── Docs ─────────────────────────────────────────────────────────────────────
test("README states the licence split and links both licences", () => {
  const readme = readProject("README.md");
  assert.match(readme, /\[MIT[^\]]*\]\(LICENSE\)/i);
  assert.match(readme, /CC BY-SA 3\.0/);
  assert.match(readme, /THIRD_PARTY_NOTICES\.md/);
});

test("README and ARCHITECTURE drop bridge and cloud instructions", () => {
  const readme = readProject("README.md");
  const arch = readProject("ARCHITECTURE.md");
  assert.doesNotMatch(readme, /^## AI \(placeholder\)/m);
  assert.doesNotMatch(readme, /hand those to a model/i);
  assert.doesNotMatch(arch, /`tabs` \(know the active site\)/);
  assert.doesNotMatch(arch, /To enable: implement `callModel\(\)`/);
  assert.doesNotMatch(arch, /planned bridge is a tiny HTTP endpoint/);
  assert.doesNotMatch(arch, /Explain policy pages with AI/);
});

// ── Popup guard ──────────────────────────────────────────────────────────────
const popupMock = {
  tabsQuery: async () => [],
  getAllCalls: 0,
  storageSetCalls: 0,
};

globalThis.chrome = {
  tabs: {
    query: (...args) => popupMock.tabsQuery(...args),
    sendMessage: async () => undefined,
    onUpdated: { addListener() {} },
  },
  cookies: {
    getAll: async () => {
      popupMock.getAllCalls++;
      return [];
    },
    getAllCookieStores: async () => [{ id: "0", tabIds: [1] }],
  },
  storage: {
    onChanged: { addListener() {} },
    local: {
      get: async () => ({ autoReject: true }),
      set: async () => {
        popupMock.storageSetCalls++;
      },
    },
  },
  runtime: { sendMessage: async () => ({ removed: 0 }) },
};

function makePopupElement() {
  return {
    textContent: "",
    className: "",
    children: [],
    parentNode: null,
    checked: false,
    disabled: false,
    listeners: {},
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    replaceChildren(...children) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      for (const child of children) this.appendChild(child);
    },
    querySelectorAll() {
      return [];
    },
    setAttribute() {},
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function loadPopup(tabsQuery) {
  popupMock.tabsQuery = tabsQuery;
  popupMock.getAllCalls = 0;
  popupMock.storageSetCalls = 0;
  const elements = {
    content: makePopupElement(),
    "site-label": makePopupElement(),
    status: makePopupElement(),
    "banner-result": makePopupElement(),
    "auto-reject": makePopupElement(),
    "read-page": makePopupElement(),
    "find-pages": makePopupElement(),
    unblock: makePopupElement(),
    reading: makePopupElement(),
    "show-saved": makePopupElement(),
    saved: makePopupElement(),
  };
  globalThis.document = {
    getElementById: (id) => elements[id],
    createElement: () => makePopupElement(),
  };
  const url =
    pathToFileURL(path.join(ROOT, "src/popup.js")).href +
    `?case=${Math.random()}`;
  await import(url);
  await flush();
  await flush();
  return elements;
}

test("popup disables controls and skips the cookie jar without a valid page", async () => {
  const html = read("src/popup.html");
  assert.match(html, /\bid="auto-reject"[^>]*\bdisabled\b/);

  const cases = [
    ["missing tab", async () => []],
    ["denied host", async () => [{ id: 1, incognito: false }]],
    ["missing URL", async () => [{ id: 1, url: "", incognito: false }]],
    [
      "non-HTTP(S)",
      async () => [{ id: 1, url: "chrome://extensions/", incognito: false }],
    ],
    [
      "tabs.query rejection",
      async () => {
        throw new Error("denied");
      },
    ],
  ];

  for (const [name, query] of cases) {
    const elements = await loadPopup(query);
    await flush();
    assert.equal(popupMock.getAllCalls, 0, `${name}: no jar query`);
    assert.equal(elements["auto-reject"].disabled, true, `${name}: control disabled`);
    assert.equal(elements["auto-reject"].checked, false, `${name}: checkbox untouched`);
  }
});

test("popup keeps controls enabled and lists cookies for an HTTP(S) page", async () => {
  const elements = await loadPopup(async () => [
    { id: 1, url: "https://www.example.com/page", incognito: false },
  ]);
  await flush();
  assert.equal(popupMock.getAllCalls, 1, "jar queried once");
  assert.equal(elements["auto-reject"].disabled, false, "control enabled");
  assert.equal(elements["auto-reject"].checked, true, "auto-reject state loaded");
  assert.equal(elements["site-label"].textContent, "www.example.com");
  assert.match(elements.content.children[0].textContent, /No cookies found/);
});

// ── Content script VM with throwing sinks ────────────────────────────────────
const CONTENT_SRC = read("src/content.js");

function runContentVm({ autoReject, buttons = [], bannerNodes = [] }) {
  const clicked = [];
  const hidden = [];
  let mutationCb = null;
  let measured = null;
  let intervalCb = null;
  let timeoutCb = null;
  let observerDisconnected = false;
  let intervalCleared = false;
  let timeoutCleared = false;
  const sinkError = (name) => () => {
    throw new Error(`unexpected ${name}`);
  };

  class TextNode {
    constructor(data) {
      this.nodeType = 3;
      this.data = data;
      this.parentNode = null;
    }
    get textContent() {
      return this.data;
    }
  }

  function makeElement(label, isButton = true) {
    const el = {
      nodeType: 1,
      localName: isButton ? "button" : "div",
      tagName: isButton ? "BUTTON" : "DIV",
      attrs: new Map(),
      childNodes: [],
      parentNode: null,
      shadowRoot: null,
      computedStyle: {
        display: "block",
        visibility: "visible",
        opacity: "1",
        position: "static",
      },
      disabled: false,
      inert: false,
      hidden: false,
      form: null,
      innerText: isButton ? label : "",
      textContent: isButton ? label : "",
      value: "",
      getAttribute(name) {
        const key = name.toLowerCase();
        return this.attrs.has(key) ? this.attrs.get(key) : null;
      },
      hasAttribute(name) {
        return this.attrs.has(name.toLowerCase());
      },
      matches() {
        return false;
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      getRootNode() {
        let node = this;
        while (node.parentNode) node = node.parentNode;
        return node;
      },
      getClientRects: () => [{ width: 10, height: 10 }],
      getBoundingClientRect: () => ({
        width: 10,
        height: 10,
        top: 10,
        left: 10,
        right: 20,
        bottom: 20,
      }),
      click() {
        if (!isButton) throw new Error("unexpected click on non-button");
        clicked.push(label);
      },
      style: {
        setProperty(prop, value) {
          if (isButton) throw new Error("unexpected style set on button");
          hidden.push(`${label}:${prop}=${value}`);
        },
        removeProperty() {},
      },
    };
    for (const prop of ["src", "srcset", "href", "action", "formAction"]) {
      Object.defineProperty(el, prop, {
        set: sinkError(`resource setter ${prop}`),
      });
    }
    return el;
  }

  function append(parent, child) {
    child.parentNode = parent;
    parent.childNodes.push(child);
    return child;
  }

  const allButtons = [];
  const panel = makeElement("panel", false);
  panel.attrs.set("role", "dialog");
  const copyParagraph = makeElement("copy", false);
  copyParagraph.localName = "p";
  append(copyParagraph, new TextNode("We use cookies"));
  append(panel, copyParagraph);
  const accept = makeElement("Accept all", true);
  append(panel, accept);
  allButtons.push(accept);

  function addButton(label) {
    const button = makeElement(label, true);
    append(button, new TextNode(label));
    append(panel, button);
    allButtons.push(button);
    return button;
  }
  for (const label of buttons) addButton(label);

  const bannerEls = bannerNodes.map((label) => {
    const node = makeElement(label, false);
    node.localName = "div";
    node.attrs.set("class", "cmplz-cookiebanner");
    return node;
  });

  const doc = {
    nodeType: 9,
    parentNode: null,
    baseURI: "https://privacy.test/page",
    URL: "https://privacy.test/page",
    visibilityState: "visible",
    documentElement: { style: { removeProperty() {} } },
    body: { style: { removeProperty() {} } },
    addEventListener() {},
    removeEventListener() {},
    querySelector() {
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "button, input, a, [role='button']") return allButtons;
      if (sel === ".cmplz-cookiebanner") return bannerEls;
      return [];
    },
    getElementById() {
      return null;
    },
    get location() {
      throw new Error("unexpected document.location");
    },
    set location(_v) {
      throw new Error("unexpected document.location setter");
    },
    createElement() {
      return makeElement("created", true);
    },
    write: sinkError("document.write"),
    // Nothing covers a label in this page: each point shows what was measured.
    createRange: () => ({
      selectNodeContents(node) {
        measured = node.parentNode;
      },
      getClientRects: () => [{ top: 10, left: 10, right: 20, bottom: 20, width: 10, height: 10 }],
    }),
    elementFromPoint: () => measured,
  };
  const context = {
    document: doc,
    getComputedStyle: (el) =>
      el?.computedStyle || { visibility: "visible", display: "block" },
    MutationObserver: class {
      constructor(cb) {
        mutationCb = cb;
      }
      observe() {}
      disconnect() {
        observerDisconnected = true;
      }
    },
    setInterval: (cb) => {
      intervalCb = cb;
      return 1;
    },
    clearInterval: () => {
      intervalCleared = true;
    },
    setTimeout: (cb) => {
      timeoutCb = cb;
      return 2;
    },
    clearTimeout: () => {
      timeoutCleared = true;
    },
    console,
    chrome: {
      extension: { inIncognitoContext: false },
      runtime: {
        id: "the-platter-test",
        getURL: (path) => `chrome-extension://the-platter-test/${path}`,
        onMessage: { addListener() {} },
      },
      storage: {
        onChanged: {
          addListener() {},
          removeListener() {},
        },
        local: {
          get: (_k, cb) => {
            const result = autoReject === undefined ? {} : { autoReject };
            if (typeof cb === "function") {
              cb(result);
              return;
            }
            return {
              then(onFulfilled, onRejected) {
                try {
                  if (typeof onFulfilled === "function") onFulfilled(result);
                } catch (error) {
                  if (typeof onRejected === "function") onRejected(error);
                }
              },
            };
          },
        },
      },
    },
    fetch: sinkError("fetch"),
    XMLHttpRequest: sinkError("XMLHttpRequest"),
    WebSocket: sinkError("WebSocket"),
    EventSource: sinkError("EventSource"),
    WebTransport: sinkError("WebTransport"),
    RTCPeerConnection: sinkError("RTCPeerConnection"),
    importScripts: sinkError("importScripts"),
    postMessage: sinkError("postMessage"),
    open: sinkError("window.open"),
    Image: sinkError("Image"),
    Audio: sinkError("Audio"),
    navigator: { sendBeacon: sinkError("sendBeacon") },
    history: {
      pushState: sinkError("history.pushState"),
      replaceState: sinkError("history.replaceState"),
      go: sinkError("history.go"),
      back: sinkError("history.back"),
      forward: sinkError("history.forward"),
    },
  };
  Object.defineProperty(context, "location", {
    get: sinkError("location getter"),
    set: sinkError("location setter"),
  });
  context.globalThis = context;
  context.window = context;
  context.self = context;
  context.top = context;
  context.parent = context;
  context.__CG_EASYLIST_HIDE = [];
  vm.createContext(context);
  vm.runInContext(CONTENT_SRC, context);
  return {
    clicked,
    hidden,
    fireMutation: () => mutationCb?.(),
    fireInterval: () => intervalCb?.(),
    fireTimeout: () => timeoutCb?.(),
    state: () => ({
      observerDisconnected,
      intervalCleared,
      timeoutCleared,
      hasMutation: Boolean(mutationCb),
      hasInterval: Boolean(intervalCb),
      hasTimeout: Boolean(timeoutCb),
    }),
    addButton(label) {
      addButton(label);
    },
  };
}

test("content.js stays offline when enabled, disabled, late or timed out", () => {
  const enabled = runContentVm({ autoReject: true, buttons: ["Reject all"] });
  assert.deepEqual(enabled.clicked, ["Reject all"]);
  assert.equal(enabled.state().observerDisconnected, true);
  assert.equal(enabled.state().intervalCleared, true);
  assert.equal(enabled.state().timeoutCleared, true);

  const disabled = runContentVm({ autoReject: false, buttons: ["Reject all"] });
  assert.deepEqual(disabled.clicked, []);
  assert.deepEqual(disabled.state(), {
    observerDisconnected: false,
    intervalCleared: false,
    timeoutCleared: false,
    hasMutation: false,
    hasInterval: false,
    hasTimeout: false,
  });

  const late = runContentVm({ autoReject: true });
  assert.equal(late.state().hasMutation, true);
  assert.equal(late.state().hasInterval, true);
  late.addButton("Reject all");
  late.fireMutation();
  assert.deepEqual(late.clicked, ["Reject all"]);
  assert.equal(late.state().observerDisconnected, true);

  const polled = runContentVm({ autoReject: true });
  polled.addButton("Reject all");
  polled.fireInterval();
  assert.deepEqual(polled.clicked, ["Reject all"]);

  const timedOut = runContentVm({
    autoReject: true,
    bannerNodes: ["banner"],
  });
  assert.equal(timedOut.state().hasTimeout, true);
  timedOut.fireTimeout();
  assert.deepEqual(timedOut.clicked, []);
  assert.ok(timedOut.hidden.length > 0, "known banner was hidden");
  assert.equal(timedOut.state().timeoutCleared, true);
});

// ── Step 4b2: no source file reads a cookie value ───────────────────────────
// content.ts is not checked here: it reads labels of page buttons, never cookies.
function findValueReads(source) {
  const file = ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
  const found = [];
  const add = (node) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    found.push(`${line + 1}: ${node.getText().slice(0, 80)}`);
  };
  const nameIs = (node) =>
    Boolean(node) && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "value";
  // The left side of an assignment, such as ({ value } = cookie). Follows only
  // the targets: a default value or a computed key is not a target.
  const targets = (node) => {
    if (ts.isParenthesizedExpression(node)) return targets(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return targets(node.left);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.forEach(targets);
    if (ts.isSpreadElement(node)) return targets(node.expression);
    if (!ts.isObjectLiteralExpression(node)) return;
    for (const property of node.properties) {
      if (nameIs(property.name)) add(property);
      if (ts.isPropertyAssignment(property)) targets(property.initializer);
    }
  };
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && nameIs(node.name)) add(node);
    if (ts.isStringLiteralLike(node) && node.text === "value") add(node);
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      !node.dotDotDotToken &&
      nameIs(node.propertyName ?? node.name)
    ) {
      add(node);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      targets(node.left);
    }
    if (ts.isForOfStatement(node)) targets(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("step 4b2 no source file reads a value field", () => {
  const files = readdirSync(path.join(PROJECT_ROOT, "src")).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && name !== "content.ts"
  );
  assert.deepEqual(files.sort(), [
    "background.ts", "browser.ts", "cookie-db.ts", "explain-cookie.ts", "follow.ts", "page.ts", "policy-changes.ts", "policy-cookies.ts", "policy-rules.ts", "popup.ts", "reader.ts", "storage.ts", "unblock.ts",
  ]);
  for (const name of files) assert.deepEqual(findValueReads(readProject(`src/${name}`)), [], name);
});

test("step 4b2 the value check finds every way to read it", () => {
  for (const source of [
    "cookie.value;",
    "cookie?.value?.trim();",
    "(cookie as any).value;",
    'cookie["value"];',
    "cookie[`value`];",
    'if ("value" in cookie) keep();',
    'Reflect.get(cookie, "value");',
    'const key = "value"; cookie[key];',
    "const { value } = cookie;",
    "const { value: text } = cookie;",
    'const { "value": text } = cookie;',
    "const { cookie: { value } } = event;",
    "function read({ value }: Partial<chrome.cookies.Cookie>) { return value; }",
    "rows.forEach(({ value }) => keep(value));",
    "rows.forEach((c) => c.value.trim());",
    "let value; ({ value } = cookie);",
    "let text; ({ value: text } = cookie);",
    "for (const { value } of rows) keep(value);",
    "let value; for ({ value } of rows) keep(value);",
    "let value; ({ cookie: { value } } = event);",
    "let value; ({ cookie: { value } = {} } = event);",
    "let value; [{ value }] = rows;",
    "let value; ({ value = 1 } = cookie);",
    "({ row = cookie.value } = source);",
  ]) {
    assert.notDeepEqual(findValueReads(source), [], source);
  }
});

test("step 4b2 the value check accepts names that only look alike", () => {
  for (const source of [
    "function set(value: unknown) { return value; }",
    "Object.defineProperty(obj, key, { value, enumerable: true });",
    "const { name, storeId } = cookie;",
    "const { name: value } = cookie;",
    "type Row = { value: string };",
    "cookie.values; cookie.valueOf();",
    "({ row = { value } } = source);",
    "({ row: target = { value } } = source);",
    "function other({ key, ...value }) { return value.count; }",
    "({ key, ...value } = source);",
  ]) {
    assert.deepEqual(findValueReads(source), [], source);
  }
});
