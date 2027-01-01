// Followed policies: the only page text that we save, and only after "Follow".
// Used by the popup alone. Everything stays in storage.local on this device.
import browser from "./browser.js";
import { withChoiceLock } from "./storage.js";

type SavedVersion = { at: number; blocks: TextBlock[]; hiddenText: boolean; gaps: boolean };
type SavedPolicy = { title: string; versions: SavedVersion[] };
export type Followed = { address: string; title: string; at: number | null };
export type FollowResult = { ok: true } | { ok: false; error: string };

// One record for each address, so that one write never touches another policy.
const PREFIX = "followed:";
const MAX_ADDRESS = 2000;
const MAX_RECORD = 256 * 1024;
const MAX_TOTAL = 5 * 1024 * 1024;

// A path of ordinary words. No session, mail address or hidden query fits it.
const PLAIN_PATH = /^[\p{L}\p{N}\p{M}/._~ ()+,'!:-]*$/u;
// A long mix of letters and digits is a code, and it can belong to one visitor.
const CODE = /(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{16,}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i;

function isPlainPath(path: string): boolean {
  try {
    const text = decodeURIComponent(path);
    return PLAIN_PATH.test(text) && !CODE.test(text);
  } catch {
    return false;
  }
}

// The address without the place on the page. Null when it has parts that can be
// about the visitor, or that decide what the page shows.
export function addressToFollow(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return null;
  if (parsed.username || parsed.password || url.split("#")[0]?.includes("?") || /^#[!/]/.test(parsed.hash)) return null;
  if (!isPlainPath(parsed.pathname)) return null;
  const address = parsed.origin + parsed.pathname;
  return address.length > MAX_ADDRESS ? null : address;
}

function sizeOf(key: string, record: unknown): number {
  return new TextEncoder().encode(JSON.stringify([key, record])).length;
}

async function savedRecords(): Promise<[string, unknown][]> {
  const all: UnknownRecord = await browser.storage.local.get(null);
  return Object.entries(all).filter(([key]) => key.startsWith(PREFIX));
}

// A damaged record is listed too, so that it can be deleted.
function describe(key: string, record: unknown): Followed {
  const address = key.slice(PREFIX.length);
  const { title, versions } = (record && typeof record === "object" ? record : {}) as UnknownRecord;
  const last: unknown = Array.isArray(versions) ? versions.at(-1) : null;
  const { at } = (last && typeof last === "object" ? last : {}) as UnknownRecord;
  return {
    address,
    title: typeof title === "string" && title ? title : address,
    at: typeof at === "number" && !Number.isNaN(new Date(at).getTime()) ? at : null,
  };
}

// Another popup can follow, unfollow or delete too.
export function onFollowedChange(listener: () => void): void {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(changes).some((key) => key.startsWith(PREFIX))) listener();
  });
}

export async function getFollowed(): Promise<Followed[]> {
  return (await savedRecords())
    .map(([key, record]) => describe(key, record))
    .sort((one, other) => (one.address < other.address ? -1 : 1));
}

export async function findFollowed(address: string): Promise<Followed | null> {
  const key = PREFIX + address;
  const found: UnknownRecord = await browser.storage.local.get(key);
  return Object.hasOwn(found, key) ? describe(key, found[key]) : null;
}

// Saves the first version. It never replaces one that is already there.
export function follow(address: string, reading: PageReading & { ok: true }, at: number): Promise<FollowResult> {
  return withChoiceLock<FollowResult>(async () => {
    const key = PREFIX + address;
    const { title, blocks, hiddenText, gaps } = reading;
    const record: SavedPolicy = { title, versions: [{ at, blocks, hiddenText, gaps }] };
    const size = sizeOf(key, record);
    if (size > MAX_RECORD) return { ok: false, error: "too-big" };
    const records = await savedRecords();
    if (records.some(([saved]) => saved === key)) return { ok: false, error: "already" };
    const total = records.reduce((sum, [saved, one]) => sum + sizeOf(saved, one), size);
    if (total > MAX_TOTAL) return { ok: false, error: "full" };
    await browser.storage.local.set({ [key]: record });
    return { ok: true };
  }) as Promise<FollowResult>;
}

export function unfollow(address: string): Promise<FollowResult> {
  return withChoiceLock<FollowResult>(async () => {
    await browser.storage.local.remove(PREFIX + address);
    return { ok: true };
  }) as Promise<FollowResult>;
}

// Answers, settings and followed policies. Never the cookies of the browser.
export function deleteEverything(): Promise<FollowResult> {
  return withChoiceLock<FollowResult>(async () => {
    await browser.storage.local.clear();
    return { ok: true };
  }) as Promise<FollowResult>;
}
