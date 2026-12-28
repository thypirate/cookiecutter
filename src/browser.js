// Tiny cross-browser shim.
// Firefox exposes the promise-based `browser.*` API natively.
// Chrome/Edge/Brave (MV3) expose `chrome.*`, which also returns promises
// when no callback is passed, so the same code runs on both.
const api = globalThis.browser ?? globalThis.chrome;
export default api;
