// What the page tests share: one shop page that writes down every click.
export const SITE = "http://shop.test";
const TEXT = "<p>This sentence is the text of the page. </p>".repeat(60);
export const FIXED = "position:fixed;left:0;right:0;bottom:0;background:#fff";
const COUNT = "<script>window.clicks=[];document.addEventListener('click',(e)=>window.clicks.push(e.composedPath()[0].textContent),true)</script>";
export const buttons = (...labels) => labels.map((label) => `<button type="button">${label}</button>`).join("");
export const banner = (text, ...labels) => `<div style="${FIXED}"><p>${text}</p>${buttons(...labels)}</div>`;
export const page = (body) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Shop</title>${COUNT}<main>${TEXT}</main>${body}</html>`;
export const clicks = (target) => target.evaluate(() => window.clicks);
export const WE_USE = "We use cookies.";
