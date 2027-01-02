// The built extension in a real Chromium: banners. Only what the fake DOM of test/ cannot prove.
import test from "node:test";
import assert from "node:assert/strict";
import { until, withPlatter } from "./helpers.mjs";
import { SITE, FIXED, WE_USE, banner, buttons, clicks, page } from "./pages.mjs";

test("a clear cookie banner is rejected, also in a frame and in a shadow root", async () => {
  const shadow = `<div id="host"></div><script>host.attachShadow({mode:"open"}).innerHTML=${JSON.stringify(banner(WE_USE, "Accept all", "Reject all cookies"))}</script>`;
  await withPlatter({
    "/plain": page(banner(WE_USE, "Accept all", "Reject all cookies")),
    "/shadow": page(shadow),
    "/frame": page(`<iframe src="/plain" style="width:600px;height:400px"></iframe>`),
  }, async ({ open }) => {
    for (const path of ["/plain", "/shadow", "/frame"]) {
      const tab = await open(SITE + path);
      const target = path === "/frame" ? tab.frames()[1] : tab;
      await until(async () => (await clicks(target)).length > 0, `${path}: no click`);
      assert.deepEqual(await clicks(target), ["Reject all cookies"], path);
    }
  });
});

test("other dialogs and banners with a price are left alone", async () => {
  const dialog = (text, ...labels) => `<div role="dialog" style="${FIXED}"><p>${text}</p>${buttons(...labels)}</div>`;
  const pages = {
    "/meeting": page(dialog("Anna invites you to a meeting.", "Accept", "Reject", "Cancel")),
    "/delete": page(dialog("Delete all cookies of this account?", "Cancel", "Delete")),
    "/price": page(banner(`${WE_USE} Read without ads for 5 a month.`, "Accept all", "Reject all cookies")),
    "/accept": page(banner(WE_USE, "Accept all")),
    "/clear": page(banner(WE_USE, "Accept all", "Reject all cookies")),
  };
  await withPlatter(pages, async ({ open }) => {
    const names = Object.keys(pages);
    const tabs = [];
    for (const name of names) tabs.push(await open(SITE + name));
    // The clear banner proves that the extension is at work in this browser.
    await until(async () => (await clicks(tabs.at(-1))).length > 0, "no click on the clear banner");
    for (const tab of tabs) {
      await tab.bringToFront();
      await tab.waitForTimeout(1_200);
    }
    for (const [i, name] of names.slice(0, -1).entries()) {
      assert.deepEqual(await clicks(tabs[i]), [], name);
      assert.ok(await tabs[i].getByRole("button").first().isVisible(), `${name} is still visible`);
    }
  });
});

test("nothing is clicked while auto-reject is off", async () => {
  await withPlatter({ "/none": page(""), "/banner": page(banner(WE_USE, "Accept all", "Reject all cookies")) }, async ({ open, popup, worker }) => {
    await open(`${SITE}/none`);
    const view = await popup();
    await view.locator("#auto-reject:checked:enabled").waitFor();
    await view.locator("#auto-reject").uncheck();
    await until(() => worker.evaluate(async () => (await chrome.storage.local.get("autoReject")).autoReject === false), "not saved");
    const tab = await open(`${SITE}/banner`);
    await tab.waitForTimeout(1_500);
    assert.deepEqual(await clicks(tab), []);
    // On again and reloaded, the same page is rejected: the extension was at work all along.
    await view.locator("#auto-reject").check();
    await until(() => worker.evaluate(async () => (await chrome.storage.local.get("autoReject")).autoReject === true), "not saved");
    await tab.reload();
    await until(async () => (await clicks(tab)).length > 0, "no click after it was switched on");
    assert.deepEqual(await clicks(tab), ["Reject all cookies"]);
  });
});
