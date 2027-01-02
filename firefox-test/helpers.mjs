// Starts the built extension in a new, throwaway Firefox with local pages only.
// It uses the Firefox on this computer and needs no package. Firefox's own
// developer access opens the real toolbar popup.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const FIREFOX = process.env.FIREFOX || (process.platform === "darwin" ? "/Applications/Firefox.app/Contents/MacOS/firefox" : "/usr/bin/firefox");
const ID = "the-platter@ricardo.dev";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PREFS = {
  // Every .test address is our own server. All other traffic goes to a closed port.
  "network.dns.localDomains": "shop.test,www.shop.test,ads.test,news.test",
  "network.proxy.type": 1,
  "network.proxy.http": "127.0.0.1",
  "network.proxy.http_port": 9,
  "network.proxy.ssl": "127.0.0.1",
  "network.proxy.ssl_port": 9,
  "network.proxy.no_proxies_on": ".test",
  // Without these two, Firefox goes around the closed port for its own services.
  "network.proxy.failover_direct": false,
  "network.proxy.allow_bypass": false,
  "app.update.enabled": false,
  "browser.aboutwelcome.enabled": false,
  "browser.shell.checkDefaultBrowser": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "datareporting.policy.dataSubmissionEnabled": false,
  "dom.security.https_first": false,
};

async function serve(pages) {
  const hits = [];
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://local.test");
    hits.push(`${request.method} ${request.headers.host}${request.url}`);
    const found = pages[pathname];
    const { html, cookies = [] } = typeof found === "string" ? { html: found } : (found ?? {});
    response.writeHead(html === undefined ? 404 : 200, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": cookies });
    response.end((html ?? "").replaceAll("PORT", server.address().port));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { hits, server, port: server.address().port };
}

async function connect(firefox) {
  let text = "";
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Firefox did not start\n${text}`)), 20_000);
    firefox.once("error", reject);
    firefox.stderr.on("data", (data) => {
      text += data;
      const found = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(text);
      if (!found) return;
      clearTimeout(timer);
      resolve(found[1]);
    });
  });
  const socket = new WebSocket(`${address}/session`);
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
  const waiting = new Map();
  let last = 0;
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(data);
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  };
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, (answer) => (answer.type === "error" ? reject(new Error(`${method}: ${answer.message}`)) : resolve(answer.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
}

// Runs in the browser window: notes every connection, and the name of every cookie that is set.
function watch() {
  const window = Services.wm.getMostRecentWindow("navigator:browser");
  const dashboard = Cc["@mozilla.org/network/dashboard;1"].getService(Ci.nsIDashboard);
  window.testSockets = { looks: 0, local: [], away: [] };
  const look = () => dashboard.requestSockets(({ sockets }) => {
    const seen = window.testSockets;
    seen.looks++;
    for (const { host, port, active } of sockets) {
      if (!active) continue;
      const name = `${host}:${port}`;
      const list = /^(?:127\.0\.0\.1|::1|localhost|(?:[a-z]+\.)+test)$/.test(host) ? seen.local : seen.away;
      if (!list.includes(name)) list.push(name);
    }
  });
  look();
  window.setInterval(look, 50);
  window.testCookies = [];
  Services.obs.addObserver((subject) => {
    const change = subject.QueryInterface(Ci.nsICookieNotification);
    if (change.action === Ci.nsICookieNotification.COOKIE_ADDED) window.testCookies.push(change.cookie.name);
  }, "cookie-changed");
}

// Runs in the browser window: opens the toolbar popup if needed and runs code in it.
async function runInPopup(id, code) {
  const window = Services.wm.getMostRecentWindow("navigator:browser");
  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const find = () => [...window.document.querySelectorAll("browser")].find((one) => one.currentURI?.spec.startsWith("moz-extension:"));
  if (!find()) {
    const { extension } = WebExtensionPolicy.getByID(id);
    await extension.apiManager.global.browserActionFor(extension).openPopup(window, true);
    // Code that runs before the popup has loaded is lost with the empty page.
    for (let i = 0; i < 200 && (!find() || find().webProgress.isLoadingDocument); i++) await wait(50);
    await wait(300);
  }
  const { messageManager } = find();
  const name = `test-${Math.random()}`;
  const script = `(async () => {
    const { document } = content;
    const wait = (ms) => new Promise((resolve) => content.setTimeout(resolve, ms));
    const until = async (check) => { for (let i = 0; i < 100; i++) { const found = check(); if (found) return found; await wait(50); } throw new Error("waited too long: " + check); };
    const button = (text, root = document) => until(() => [...root.querySelectorAll("button")].find((one) => one.textContent.trim() === text && !one.disabled));
    try { await button("Explain this page"); sendAsyncMessage(${JSON.stringify(name)}, { value: await (async () => { ${code} })() }); }
    catch (error) { sendAsyncMessage(${JSON.stringify(name)}, { error: String(error) }); }
  })()`;
  return new Promise((resolve) => {
    messageManager.addMessageListener(name, function listener({ data }) {
      messageManager.removeMessageListener(name, listener);
      resolve(data);
    });
    window.setTimeout(() => resolve({ error: "the popup did not answer" }), 15_000);
    messageManager.loadFrameScript(`data:,${encodeURIComponent(script)}`, false);
  });
}

export async function withFirefox(pages, run) {
  assert.ok(existsSync(path.join(DIST, "manifest.json")), "run npm run build first");
  assert.ok(existsSync(FIREFOX), `Firefox is not at ${FIREFOX}. Set FIREFOX to its path.`);
  const profile = mkdtempSync(path.join(tmpdir(), "the-platter-firefox-"));
  let firefox;
  let ended;
  let served;
  const clean = () => {
    firefox?.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  process.once("exit", clean);
  try {
    writeFileSync(path.join(profile, "user.js"), Object.entries(PREFS).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`).join(""));
    served = await serve(pages);
    const { hits, port } = served;
    firefox = spawn(FIREFOX, ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0"], {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    });
    // "close" also comes when Firefox could not be started.
    ended = new Promise((resolve) => firefox.once("close", resolve));
    const send = await connect(firefox);
    await send("session.new", { capabilities: {} });
    await send("webExtension.install", { extensionData: { type: "path", path: DIST } });
    const evaluate = async (context, fn, ...args) => {
      const expression = `(async () => JSON.stringify(await (${fn})(...${JSON.stringify(args)})))()`;
      const { type, result, exceptionDetails } = await send("script.evaluate", { target: { context }, awaitPromise: true, expression });
      if (type === "exception") throw new Error(exceptionDetails.text);
      return result.value === undefined ? undefined : JSON.parse(result.value);
    };
    const { contexts } = await send("browsingContext.getTree", { "moz:scope": "chrome" });
    const chrome = contexts[0].context;
    await evaluate(chrome, watch);
    const platter = { hits, evaluate, chrome };
    platter.container = async () => (await send("browser.createUserContext")).userContext;
    platter.open = async (host, address, userContext = "default") => {
      const { context } = await send("browsingContext.create", { type: "tab", userContext });
      await send("browsingContext.navigate", { context, url: `http://${host}:${port}${address}`, wait: "complete" });
      return context;
    };
    platter.wheel = (context, deltaY) =>
      send("input.performActions", { context, actions: [{ type: "wheel", id: "wheel", actions: [{ type: "scroll", x: 200, y: 200, deltaX: 0, deltaY }] }] });
    platter.popup = async (code) => {
      const { value, error } = await evaluate(chrome, runInPopup, ID, code);
      assert.equal(error, undefined, error);
      return value;
    };
    platter.wereSet = () => evaluate(chrome, () => Services.wm.getMostRecentWindow("navigator:browser").testCookies);
    // Every cookie by name, with its container and the site that it is kept apart for. Never a value.
    platter.cookies = () =>
      evaluate(chrome, () => Services.cookies.cookies.map(({ name, originAttributes }) => `${name}${originAttributes.partitionKey ? " (embedded)" : ""}${originAttributes.userContextId ? " (container)" : ""}`).sort());
    await run(platter);
    const { looks, away } = await evaluate(chrome, () => Services.wm.getMostRecentWindow("navigator:browser").testSockets);
    assert.ok(looks > 5, "nobody looked at the connections");
    assert.deepEqual(away, [], "Firefox reached the internet");
  } finally {
    clean();
    await ended;
    clean();
    served?.server.closeAllConnections();
    served?.server.close();
    process.off("exit", clean);
  }
}

// Waits until check() is true. Use it for something that must happen.
export async function until(check, message, limit = 6_000) {
  const end = Date.now() + limit;
  while (!(await check())) {
    assert.ok(Date.now() < end, message);
    await sleep(50);
  }
}
export { sleep };
