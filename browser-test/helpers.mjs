// Starts the built extension in a new, throwaway Chromium with local pages only.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));

// pages: { "/path": "<html>" or { html, cookies: ["name=value; Path=/"] } }, the same for every host.
async function serve(pages) {
  const hits = [];
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://local.test");
    hits.push(`${request.headers.host}${request.url}`);
    const found = pages[pathname];
    const { html, cookies = [] } = typeof found === "string" ? { html: found } : (found ?? {});
    response.writeHead(html === undefined ? 404 : 200, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": cookies });
    response.end(html ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { hits, server, port: server.address().port };
}

async function launch(profile, port) {
  assert.ok(existsSync(path.join(DIST, "manifest.json")), "run npm run build first");
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      // Every .test address is our own server. No other site can be reached.
      `--host-resolver-rules=MAP *.test 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 10_000 }));
    assert.match(worker.url(), /^chrome-extension:\/\/[a-p]{32}\/src\/background\.js$/, "the extension did not load");
    // A page that opens earlier can set a cookie before the worker listens.
    await until(() => worker.evaluate(() => chrome.cookies.onChanged.hasListeners()), "the worker did not start");
    return { context, worker };
  } catch (cause) {
    await context.close();
    throw new Error("the extension did not load", { cause });
  }
}

// Runs one test with its own server and profile. Both are gone afterwards.
export async function withPlatter(pages, run) {
  const profile = mkdtempSync(path.join(tmpdir(), "the-platter-test-"));
  // Also when the time limit stops a test before "finally".
  const clean = () => rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  process.once("exit", clean);
  const { hits, server, port } = await serve(pages);
  const platter = { hits };
  const start = async () => Object.assign(platter, await launch(profile, port));
  platter.restart = async () => {
    await platter.context.close();
    await start();
  };
  platter.open = async (url) => {
    const page = await platter.context.newPage();
    await page.goto(url);
    return page;
  };
  // The popup document in a window of its own, so that the page stays the active tab of its window.
  platter.popup = async () => {
    const opened = platter.context.waitForEvent("page", (page) => page.url().endsWith("/src/popup.html"));
    await platter.context.addInitScript(() => {
      if (location.protocol !== "chrome-extension:") return;
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async () => (await query({ active: true })).filter((tab) => tab.url?.startsWith("http"));
    });
    await platter.worker.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("src/popup.html"), type: "popup" }));
    const popup = await opened;
    await popup.reload();
    await popup.locator("#read-page:enabled").waitFor();
    return popup;
  };
  platter.cookies = (details = {}) =>
    platter.worker.evaluate(async (wanted) => (await chrome.cookies.getAll(wanted)).map(({ name }) => name).sort(), details);
  try {
    await start();
    await run(platter);
  } finally {
    await platter.context?.close();
    server.closeAllConnections();
    server.close();
    clean();
    process.off("exit", clean);
  }
}

// Waits until check() is true. Use it for something that must happen.
export async function until(check, message, limit = 5_000) {
  const end = Date.now() + limit;
  while (!(await check())) {
    assert.ok(Date.now() < end, message);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
