type Category =
  | "necessary"
  | "functional"
  | "analytics"
  | "advertising"
  | "social"
  | "unknown";

type Source = "exact" | "vendor" | "pattern" | "domain" | "unknown";

type Decision = "allow" | "refuse";
type UnknownRecord = Record<string, unknown>;

type Classification = {
  category: Category;
  desc: string;
  owner: string | null;
  intrusive: boolean;
  source: Source;
  inferred: boolean;
};

type DecisionInfo = Omit<Classification, "source" | "inferred"> & {
  source?: Source;
  inferred?: boolean;
};

type SafeCookie = Omit<chrome.cookies.Cookie, "value">;

// A browser answer whose fields the code has not checked yet.
type Unchecked<T> = { [K in keyof T]?: unknown };

type SafeCookieChange = Omit<chrome.cookies.CookieChangeInfo, "cookie"> & {
  cookie: SafeCookie;
};

type HostPlace = {
  storeId: string;
  host: string;
};

type KeyPlace = {
  storeId: string;
  key: string | null;
};

type Page = {
  tabId: number;
  scheme: "http" | "https";
  host: string;
};

type PolicyMap = Partial<Record<Category, Decision>>;
type AcknowledgementMap = Partial<Record<Category, true>>;
type SitePolicyMap = Record<string, Record<string, PolicyMap>>;
type SiteAcknowledgementMap = Record<string, Record<string, AcknowledgementMap>>;

type SavedState = {
  policy: Record<string, unknown>;
  storedPolicy: Record<string, unknown>;
  siteChoices: Record<string, unknown>;
  siteChoiceAcks: Record<string, unknown>;
  policyAcks: Record<string, unknown>;
  autoReject: unknown;
};

type Choice = {
  decision: Decision | undefined;
  origin: "site" | "global" | "default";
};

type DecisionOutcome = {
  action: "keep" | "delete";
  origin: "site" | "global" | "default";
  reason:
    | "unknown-site"
    | "unknown-category"
    | "necessary"
    | "allowed"
    | "unknown-source"
    | "unknown-decision"
    | "confirmed"
    | "name-guess"
    | "domain-guess"
    | "unidentified";
};

type ChooseMessage = Page & {
  type: "choose";
  storeId: string;
  category: Category;
  decision: Decision;
  acknowledge: boolean;
};

type SweepMessage = Page & {
  type: "sweep";
  storeId: string;
  category: Category;
};

type ChooseAnswer =
  | {
      ok: true;
    }
  | {
      ok: false;
      error?: string;
      needsWarning?: true;
    };

type SweepAnswer = {
  removed: number;
  kept: number;
  failed: number;
  blocked?: number;
  error?: true;
  pageChanged?: true;
};

// One piece of the page's text, in the order in which it is shown.
type TextBlock = {
  kind: "heading" | "paragraph" | "item" | "cell";
  text: string;
  // Only for an item of a list inside another list: 2 or more.
  level?: number;
  // Only inside a table: texts with the same number are in the same row.
  row?: number;
  // Only for the whole text of a row's first cell.
  first?: true;
};

type PageLink = { label: string; address: string };
type PrivacyLinks = { url: string; links: PageLink[]; more: boolean };

// What "Unblock this page" did: hidden layers, and if the page can scroll again.
type Unblocked = { url: string; hidden: number; scroll: boolean };

type PageReading =
  | {
      ok: true;
      url: string;
      title: string;
      lang: string;
      hiddenText: boolean;
      gaps: boolean;
      blocks: TextBlock[];
    }
  | {
      ok: false;
      reason: "empty" | "hidden" | "too-long";
    };
