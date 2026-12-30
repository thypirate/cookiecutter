// AI assist (PLACEHOLDER).
//
// Goal: when the static knowledge base in cookie-db.js can't identify a cookie
// (category "unknown"), ask a model to guess its category and write a one-line
// plain-language description.
//
// This is intentionally a stub so the extension works fully offline today.
// It makes no network call.

import { CATEGORIES } from "./cookie-db.js";

type CookieIdentity = {
  name: string;
  domain: string;
};

type CookieDescription = {
  category: Exclude<Category, "unknown">;
  desc: string;
  owner?: string | null;
};

const ALLOWED = Object.keys(CATEGORIES).filter((c) => c !== "unknown") as Exclude<Category, "unknown">[];

// Simple in-memory cache so we never describe the same cookie twice per popup.
const cache = new Map<string, CookieDescription | null>();

/**
 * Describe an unidentified cookie.
 * @param {{name: string, domain: string}} cookie
 * @returns {Promise<{category: string, desc: string, owner?: string} | null>}
 *          null when AI is disabled or the call fails — caller keeps the
 *          existing "unknown" classification.
 */
export async function describeCookie(
  { name, domain }: CookieIdentity
): Promise<CookieDescription | null> {
  const key = `${domain}|${name}`;
  if (cache.has(key)) return cache.get(key) as CookieDescription | null;

  const result = await callModel({ name, domain });
  cache.set(key, result);
  return result;
}

async function callModel(_cookie: CookieIdentity): Promise<CookieDescription | null> {
  // PLACEHOLDER: no network call is made. Returns null so the UI falls back to
  // the cautious "Unidentified" treatment.
  return null;
}

export function buildPrompt({ name, domain }: CookieIdentity): string {
  return [
    "You classify browser cookies for a privacy tool.",
    `Cookie name: "${name}"`,
    `Set by domain: "${domain}"`,
    `Reply with JSON: {"category": one of ${JSON.stringify(ALLOWED)}, "desc": "<=15 word plain-language purpose", "owner": "<organization that sets it, or null>"}.`,
    "If unsure, pick the most privacy-protective category.",
  ].join("\n");
}
