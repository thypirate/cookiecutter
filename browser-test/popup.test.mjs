// The built extension in a real Chromium: cookies, the popup and reading.
import test from "node:test";
import assert from "node:assert/strict";
import { until, withPlatter } from "./helpers.mjs";
import { SITE, buttons, clicks, page } from "./pages.mjs";

test("a refused cookie goes, a login cookie stays, and the choice survives a restart", async () => {
  const pages = { "/": { html: page(""), cookies: ["_ga=secret-1; Path=/", "session=secret-2; Path=/; Max-Age=9999"] } };
  await withPlatter(pages, async (platter) => {
    await platter.open(SITE);
    await until(async () => (await platter.cookies()).join() === "session", "_ga was not deleted");
    let view = await platter.popup();
    const analytics = view.locator("section", { hasText: "Analytics" }).filter({ has: view.locator("[data-decision]") });
    await analytics.locator("[data-decision=allow]").click();
    await analytics.locator("[data-decision=allow].on").waitFor();
    await view.close();

    await platter.restart();
    await platter.open(SITE);
    view = await platter.popup();
    assert.deepEqual(await platter.cookies(), ["_ga", "session"]);
    const shown = await view.locator("body").innerText();
    assert.match(shown, /_ga/);
    assert.doesNotMatch(shown, /secret-/, "a cookie value is never shown");
    assert.doesNotMatch(await view.content(), /secret-/, "nor hidden in the popup's page");
    await view.locator("section", { hasText: "Analytics" }).locator("[data-decision=refuse]").click();
    await view.getByText("A wrong guess could break part of this site.").waitFor();
    assert.deepEqual(await platter.cookies(), ["_ga", "session"], "deleted before the second click");
    await view.getByRole("button", { name: "Refuse anyway" }).click();
    await until(async () => (await platter.cookies()).join() === "session", "_ga was not swept");
    await view.getByText("Removed 1 cookie(s).").waitFor();
  });
});

test("a cookie with the same name that is allowed is not lost", async () => {
  await withPlatter({ "/": page("") }, async (platter) => {
    await platter.open(SITE);
    const view = await platter.popup();
    const analytics = view.locator("section", { hasText: "Analytics" }).filter({ has: view.locator("[data-decision]") });
    await analytics.locator("[data-decision=allow]").click();
    await analytics.locator("[data-decision=allow].on").waitFor();
    // The same name on another site has no choice, so the default refuses it.
    await platter.worker.evaluate(async () => {
      for (const host of ["shop.test", "news.test"]) await chrome.cookies.set({ url: `http://${host}/`, name: "_ga", value: "x" });
    });
    await until(async () => (await platter.cookies({ domain: "news.test" })).length === 0, "the other one was not deleted");
    assert.deepEqual(await platter.cookies({ domain: "shop.test" }), ["_ga"]);
  });
});

test("Unblock this page hides the cover and lets a person scroll up and down only", async () => {
  const cover = `<style>body{overflow:hidden}main{height:4000px}</style><div style="width:3000px">wide</div><div id="cover" style="position:fixed;inset:0;background:#888">${buttons("Subscribe")}</div>`;
  await withPlatter({ "/": page(cover) }, async ({ open, popup }) => {
    const tab = await open(SITE);
    const view = await popup();
    await view.locator("#unblock").click();
    await view.getByText("We hid what covered the page.").waitFor();
    assert.equal(await tab.locator("#cover").isVisible(), false);
    assert.equal(await tab.locator("main").isVisible(), true);
    await tab.bringToFront();
    await tab.mouse.move(300, 300);
    // A browser can drop a turn of the wheel while it still handles another one, so turn it until the page moves.
    await until(async () => {
      await tab.mouse.wheel(0, 300);
      await tab.waitForTimeout(200);
      return tab.evaluate(() => scrollY > 0);
    }, "the page does not scroll");
    for (let turn = 0; turn < 3; turn++) {
      await tab.waitForTimeout(300);
      await tab.mouse.wheel(300, 0);
    }
    await tab.waitForTimeout(300);
    assert.equal(await tab.evaluate(() => scrollX), 0);
    assert.deepEqual(await clicks(tab), []);
  });
});

test("a policy is explained, followed and compared, and nothing leaves the browser", async () => {
  const policy = (last) => page(`<h1>Privacy policy</h1><p>This is the privacy policy of our shop and it is about your personal data.</p><p>We do not sell your personal data.</p><p>You can ask us to delete your data at any time.</p><p>${last}</p>`);
  const pages = { "/privacy": policy("We keep your data for 30 days.") };
  await withPlatter(pages, async ({ open, popup, worker, hits }) => {
    const tab = await open(`${SITE}/privacy`);
    const view = await popup();
    const saved = () => worker.evaluate(async () => Object.keys(await chrome.storage.local.get()).filter((key) => key.startsWith("followed:")));
    await view.locator("#read-page").click();
    await view.locator("#reading", { hasText: "We do not sell your personal data." }).waitFor();
    assert.deepEqual(await saved(), [], "saved without a click");
    const all = await worker.evaluate(async () => JSON.stringify(await chrome.storage.local.get()));
    assert.doesNotMatch(all, /personal data|30 days|shop\.test\/privacy/, "page text or address saved under another name");
    await view.getByRole("button", { name: "Follow", exact: true }).click();
    await until(async () => (await saved()).length === 1, "not followed");
    pages["/privacy"] = policy("We keep your data for 90 days.");
    await tab.reload();
    await view.locator("#read-page:enabled").click();
    await view.locator("#reading", { hasText: "90 days" }).filter({ hasText: "30 days" }).waitFor();
    assert.deepEqual(hits.filter((hit) => !/\/(privacy|favicon\.ico)$/.test(hit)), []);
  });
});

test("the popup cannot load or send anything, and ordinary pages cannot start it", async () => {
  await withPlatter({ "/": page("") }, async ({ open, popup, hits }) => {
    const tab = await open(SITE);
    const view = await popup();
    const before = hits.length;
    const blocked = await view.evaluate(async (url) => {
      const sent = await fetch(url).then(() => "sent", () => "blocked");
      const image = await new Promise((resolve) => {
        const el = new Image();
        el.onload = () => resolve("loaded");
        el.onerror = () => resolve("blocked");
        el.src = url;
      });
      return [sent, image];
    }, `${SITE}/leak`);
    assert.deepEqual(blocked, ["blocked", "blocked"]);
    assert.equal(hits.length, before);
    assert.equal(await tab.evaluate(() => typeof globalThis.chrome?.runtime?.sendMessage), "undefined");
  });
});
