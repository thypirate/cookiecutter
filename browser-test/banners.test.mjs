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
    "/frame": page(`<iframe src="/plain" style="position:fixed;top:0;left:0;width:600px;height:400px"></iframe>`),
  }, async ({ open }) => {
    for (const path of ["/plain", "/shadow", "/frame"]) {
      const tab = await open(SITE + path);
      const target = path === "/frame" ? tab.frames()[1] : tab;
      await until(async () => (await clicks(target)).length > 0, `${path}: no click`);
      assert.deepEqual(await clicks(target), ["Reject all cookies"], path);
    }
  });
});

test("the popup says when a banner was rejected or hidden, also in a frame", async () => {
  const rejected =
    "Since this page loaded, we pressed the reject button of a cookie banner.";
  const hidden =
    "Since this page loaded, we hid something that looked like a cookie banner. We pressed no button in it.";
  const clear = page(banner(WE_USE, "Accept all", "Reject all cookies"));
  const known = page(`<div id="onetrust-consent-sdk" style="${FIXED}"><p>${WE_USE}</p>${buttons("Accept all")}</div>`);
  await withPlatter({
    "/reject": clear,
    "/hidden": known,
    "/message": page(`<div id="sp_message_container_1" style="${FIXED}"><iframe title="SP Consent Message" src="/asks" style="width:600px;height:200px"></iframe></div>`),
    "/asks": page(`<p>${WE_USE}</p>${buttons("Accept all")}`),
    "/frame": page(`<iframe src="/reject" style="position:fixed;top:0;left:0;width:600px;height:400px"></iframe>`),
  }, async ({ open, popup }) => {
    for (const [path, text, wait] of [
      ["/reject", rejected, 5_000],
      ["/hidden", hidden, 9_000],
      ["/message", hidden, 9_000],
      ["/frame", rejected, 5_000],
    ]) {
      const tab = await open(SITE + path);
      const target = path === "/frame" ? tab.frames()[1] : tab;
      if (text === hidden) {
        await target.locator("#onetrust-consent-sdk, #sp_message_container_1").waitFor({ state: "hidden", timeout: wait });
      } else {
        await until(async () => (await clicks(target)).length > 0, `${path}: no click`, wait);
      }
      const view = await popup();
      await view.locator("#banner-result").getByText(text, { exact: true }).waitFor();
      assert.equal(await view.locator("#banner-result").textContent(), text);
      await view.close();
    }
    // A site can change its address without loading a page. The text must stay true.
    const tab = await open(`${SITE}/reject`);
    await until(async () => (await clicks(tab)).length > 0, "no click");
    await tab.evaluate(() => history.pushState({}, "", "/next"));
    const view = await popup();
    await view.locator("#banner-result").getByText(rejected, { exact: true }).waitFor();
  });
});

test("the popup stays silent about leftovers of a banner that nobody could see", async () => {
  const part = (name, style) => `<div ${name}><div style="${FIXED};${style}"><p>${WE_USE}</p>${buttons("Accept all")}</div></div>`;
  const leftovers = part('id="onetrust-consent-sdk"', "display:none") + part('id="CybotCookiebotDialog"', "bottom:auto;top:-900px") +
    part('class="cky-consent-container"', "opacity:0") + '<div id="didomi-host"></div>';
  await withPlatter({ "/": page(leftovers) }, async ({ open, popup }) => {
    const tab = await open(`${SITE}/`);
    await tab.locator("#didomi-host[style*=none]").waitFor({ state: "attached", timeout: 10_000 });
    const view = await popup();
    await view.waitForTimeout(1_000);
    assert.equal(await view.locator("#banner-result").textContent(), "");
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

test("a button that nobody can see is not clicked", async () => {
  const clear = banner(WE_USE, "Accept all", "Reject all cookies");
  const pages = {
    "/plain": page(clear),
    "/covered": page(`${clear}<div style="position:fixed;inset:0;z-index:9;background:#fff">Something else</div>`),
    "/glass": page(`${clear}<div style="position:fixed;inset:0;z-index:9;background:#fff;pointer-events:none">Something else</div>`),
    "/added": page(`${clear}<style>body::after{content:"";position:fixed;inset:0;z-index:9;background:#000;pointer-events:none}</style>`),
    "/drawn": page(`${clear}<svg viewBox="0 0 9 9" preserveAspectRatio="none" style="position:fixed;inset:0;width:100%;height:100%;z-index:9;pointer-events:none"><rect width="9" height="9"/></svg>`),
    "/nested": page(`${clear}<div style="position:fixed;inset:0;z-index:9;pointer-events:none"><div style="position:absolute;inset:0;z-index:-1;background:#000"></div></div>`),
    "/behind": page(`${clear}<div style="position:fixed;inset:0;z-index:-1;background:#eee;pointer-events:none"></div><style>body::before{content:"";position:fixed;inset:0;z-index:-1;background:#eee;pointer-events:none}</style>`),
    "/cut": page(clear.replace("<button type=\"button\">Reject", "<button type=\"button\" style=\"position:relative;top:0\">Reject").replace(/(<button[^>]*>Reject all cookies<\/button>)/, `<div style="height:1px;overflow:hidden">$1</div>`)),
    "/edge": page(clear.replace("bottom:0", "bottom:auto;top:calc(100vh - 1px)").replace(`<p>${WE_USE}</p>`, `<p style="float:right;margin:0">${WE_USE}</p>`)),
    "/below": page(`<div style="height:4200px"></div><iframe src="http://other.test/plain" style="width:650px;height:400px"></iframe>`),
    "/other": page(`<iframe src="http://other.test/plain" style="position:fixed;top:0;left:0;width:650px;height:400px"></iframe>`),
  };
  await withPlatter(pages, async ({ open }) => {
    const shown = await open(`${SITE}/other`);
    await until(async () => (await clicks(shown.frames()[1])).length > 0, "no click in a frame of another site that is on screen");
    const behind = await open(`${SITE}/behind`);
    await until(async () => (await clicks(behind)).length > 0, "no click although the layers are behind the banner");
    for (const path of ["/covered", "/glass", "/added", "/drawn", "/nested", "/cut", "/edge", "/below"]) {
      const tab = await open(SITE + path);
      const target = path === "/below" ? tab.frames()[1] : tab;
      await tab.waitForTimeout(2_000);
      assert.deepEqual(await clicks(target), [], path);
      if (path !== "/below") continue;
      await tab.evaluate(() => document.querySelector("iframe").scrollIntoView());
      await until(async () => (await clicks(target)).length > 0, "no click after scrolling to the frame");
    }
  });
});
