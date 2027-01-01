// Says in plain words what is known about one cookie. It decides nothing and
// never reads a value.

const DAY = 24 * 60 * 60 * 1000;

export type CookieExplanation = {
  does: string;
  from: string | null;
  stays: string;
};

function timeLeft(ms: number): string {
  const days = Math.round(ms / DAY);
  if (days < 1) return "less than a day";
  if (days === 1) return "about a day";
  if (days < 60) return `about ${days} days`;
  return `about ${Math.round(days / 30.4)} months`;
}

function howLong(cookie: SafeCookie, now: number): string {
  if (cookie.session === true) {
    return "Stays until you close the browser, or longer if it reopens your last pages.";
  }
  const end = new Date(Number(cookie.expirationDate ?? NaN) * 1000);
  const ms = end.getTime() - now;
  if (Number.isNaN(ms)) return "We don’t know how long it stays.";
  if (ms <= 0) return "Its time is over, so the browser will remove it.";
  const date = end.toLocaleDateString("en-GB", { dateStyle: "long" });
  return `Stays until ${date} (${timeLeft(ms)}), unless the site renews it.`;
}

export function explainCookie(cookie: SafeCookie, info: Classification, now: number): CookieExplanation {
  const guessed = info.source === "pattern";
  return {
    does: guessed ? `Our guess from the name: ${info.desc}` : info.desc,
    from: info.owner && (guessed ? `Maybe ${info.owner}` : info.owner),
    stays: howLong(cookie, now),
  };
}
