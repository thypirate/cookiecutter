// AI assist (PLACEHOLDER).
//
// Goal: when the static knowledge base in cookie-db.js can't identify a cookie
// (category "unknown"), ask a model to guess its category and write a one-line
// plain-language description.
//
// This is intentionally a stub so the extension works fully offline today.
// To make it real, fill in callModel() with an actual request and flip the
// `enabled` flag in settings. Keep the prompt strict so the model only ever
// returns one of the known categories.

import { CATEGORIES } from "./cookie-db.js";

const ALLOWED = Object.keys(CATEGORIES).filter((c) => c !== "unknown");

// Simple in-memory cache so we never describe the same cookie twice per popup.
const cache = new Map();

/**
 * Describe an unidentified cookie.
 * @param {{name: string, domain: string}} cookie
 * @returns {Promise<{category: string, desc: string, owner?: string} | null>}
 *          null when AI is disabled or the call fails — caller keeps the
 *          existing "unknown" classification.
 */
export async function describeCookie({ name, domain }) {
  const key = `${domain}|${name}`;
  if (cache.has(key)) return cache.get(key);

  const result = await callModel({ name, domain });
  cache.set(key, result);
  return result;
}

// --- Replace everything below to enable real AI ------------------------------

async function callModel(_cookie) {
  // PLACEHOLDER: no network call is made. Returns null so the UI falls back to
  // the cautious "Unidentified" treatment.
  //
  // Sketch of a real implementation:
  //
  //   const prompt = buildPrompt(_cookie);
  //   const res = await fetch(ENDPOINT, { method: "POST", body: ... });
  //   const { category, desc } = parse(res);
  //   if (!ALLOWED.includes(category)) return null;
  //   return { category, desc };
  //
  return null;
}

// Kept here so the eventual implementation has a ready-made, constrained prompt.
export function buildPrompt({ name, domain }) {
  return [
    "You classify browser cookies for a privacy tool.",
    `Cookie name: "${name}"`,
    `Set by domain: "${domain}"`,
    `Reply with JSON: {"category": one of ${JSON.stringify(ALLOWED)}, "desc": "<=15 word plain-language purpose", "owner": "<organization that sets it, or null>"}.`,
    "If unsure, pick the most privacy-protective category.",
  ].join("\n");
}
