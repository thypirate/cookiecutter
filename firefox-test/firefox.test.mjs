import assert from "node:assert/strict";
import test from "node:test";
import { sleep, until, withFirefox } from "./helpers.mjs";

const banner = (text = "We use cookies to improve your experience.") => `
  <div id="onetrust-consent-sdk"><div role="dialog" aria-label="Cookie banner" style="position:fixed;bottom:0;left:0;right:0;background:#fff;color:#000;padding:20px">
    <p>${text}</p>
    <button type="button" id="onetrust-reject-all-handler" onclick="top.document.title+=' rejected'">Reject all</button>
    <button type="button" onclick="top.document.title+=' accepted'">Accept all</button>
  </div></div>`;
const page = (body) => `<!doctype html><title>open</title>${body}`;
const BOXED = "plain (embedded) (container),sessionid (container),theme (container)";
const KEEP = "; Path=/; Max-Age=9999";

test("Firefox: a clear banner is rejected, also on an old page without a doctype, and a price or a hidden button is left alone", async () => {
  const pages = {
    "/new": page(banner()),
    "/old": `<title>open</title><p>Hello</p>${banner()}`,
    "/paid": page(banner("We use cookies. Or subscribe for 5 euros a month.")),
    "/covered": page(`${banner()}<div style="position:fixed;inset:0;z-index:9;background:#fff">Something else</div>`),
    "/glass": page(`${banner()}<div style="position:fixed;inset:0;z-index:9;background:#fff;pointer-events:none">Something else</div>`),
    "/below": page(`<div style="height:4200px"></div><iframe src="/new" style="width:650px;height:400px"></iframe>`),
  };
  await withFirefox(pages, async ({ open, evaluate, popup }) => {
    const title = (context) => evaluate(context, () => document.title);
    for (const address of Object.keys(pages)) {
      const context = await open("news.test", address);
      const clear = ["/new", "/old"].includes(address);
      if (clear) await until(async () => (await title(context)) !== "open", `${address} was not answered`);
      else await sleep(3_000);
      if (address === "/new") {
        const result = await popup(`
          await until(() => document.querySelector("#banner-result").textContent);
          return document.querySelector("#banner-result").textContent;`);
        assert.equal(result, "Since this page loaded, we pressed the reject button of a cookie banner.");
      }
      if (address === "/new") await sleep(6_000); // No second click until the extension stops.
      assert.equal(await title(context), clear ? "open rejected" : "open", address);
    }
  });
});

test("Firefox: refused cookies go, also embedded ones, and a login cookie and another container stay", async () => {
  const pages = {
    "/": {
      html: page(`<p>Shop</p><iframe src="http://ads.test:PORT/ad"></iframe>`),
      cookies: [`_ga=1${KEEP}`, `sessionid=2${KEEP}`, `theme=dark${KEEP}`],
    },
    "/ad": page(`<script>for (const name of ["_fbp", "plain"]) document.cookie = name + "=1${KEEP}";</script>`),
  };
  await withFirefox(pages, async ({ open, popup, cookies, wereSet, container }) => {
    await open("shop.test", "/", await container());
    await open("shop.test", "/");
    const left = async () => (await cookies()).join();
    await until(async () => (await left()) === `plain (embedded),${BOXED},sessionid,theme`.split(",").sort().join(), `left: ${await left()}`);
    const set = await wereSet();
    for (const name of ["_ga", "_fbp"]) assert.equal(set.filter((one) => one === name).length, 2, `${name} was set`);

    const text = await popup(`
      const row = await until(() => [...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "Refuse"));
      row.click();
      (await button("Refuse anyway")).click();
      await until(() => !/\\btheme\\b/.test(document.body.innerText));
      return document.body.innerText;`);
    assert.match(text, /sessionid/);
    await until(async () => (await left()) === `plain (embedded),${BOXED},sessionid`.split(",").sort().join(), `left: ${await left()}`);
  });
});

test("Firefox: Unblock this page hides the cover and lets the page scroll", async () => {
  const cover = `<style>html, body { overflow: hidden }</style><p style="height:4000px">${"Text. ".repeat(400)}</p>
    <div id="cover" style="position:fixed;inset:0;z-index:9;background:#000">Join us</div>`;
  await withFirefox({ "/": page(cover) }, async ({ open, popup, evaluate, wheel }) => {
    const context = await open("news.test", "/");
    const moved = () => evaluate(context, () => scrollY);
    await wheel(context, 300);
    await sleep(500);
    assert.equal(await moved(), 0, "the page could already scroll");
    await popup(`(await button("Unblock this page")).click(); await until(() => /We hid what covered/.test(document.body.innerText));`);
    const [display, overflow] = await evaluate(context, () => [getComputedStyle(document.querySelector("#cover")).display, getComputedStyle(document.documentElement).overflowY]);
    assert.equal(display, "none");
    assert.notEqual(overflow, "hidden");
    await until(async () => { await wheel(context, 300); return (await moved()) > 0; }, "the page does not scroll");
  });
});

test("Firefox: a policy is explained and followed, and nothing is sent", async () => {
  const sentences = ["We collect your email address when you create an account.", "We do not sell your personal data.", "We may share your personal data with our partners.", "We keep your personal data for two years.", "We use cookies to measure visits."];
  const policy = page(`<h1>Privacy policy</h1>${[...sentences, ...sentences].map((text) => `<p>${text}</p>`).join("")}`);
  await withFirefox({ "/policy": policy }, async ({ open, popup, hits }) => {
    await open("news.test", "/policy");
    const before = await popup(`(await button("Explain this page")).click(); await button("Follow"); return [document.body.innerText, Object.keys(await content.wrappedJSObject.browser.storage.local.get(null)).length];`);
    assert.match(before[0], /Sounds like no: selling data\./);
    assert.equal(before[1], 0, "saved before the click");
    const after = await popup(`(await button("Follow")).click(); await button("Unfollow"); return Object.keys(await content.wrappedJSObject.browser.storage.local.get(null));`);
    assert.equal(after.length, 1);
    assert.match(after[0], /^followed:http:\/\/news\.test:\d+\/policy$/);
    assert.deepEqual(hits.filter((hit) => !/^GET news\.test:\d+\/favicon\.ico$/.test(hit)).map((hit) => hit.replace(/:\d+/, "")), ["GET news.test/policy"]);
  });
});
