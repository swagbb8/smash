// Recently viewed products, kept in the sm_recent cookie. Pure helpers only: no database, no cookies API.
// The cookie is read during render and written only from the route handler at /api/recent.

export const RECENT_COOKIE = "sm_recent";
export const RECENT_LIMIT = 12;
export const RECENT_MAX_AGE_DAYS = 30;

const SLUG_PATTERN = /^[a-z0-9-]{1,120}$/;

export function isProductSlug(value: unknown): value is string {
  return typeof value === "string" && SLUG_PATTERN.test(value);
}

/** Reads the cookie value. Drops anything that is not a slug, drops repeats, keeps the first occurrence, caps the length. */
export function parseRecent(raw: string | null | undefined, limit = RECENT_LIMIT): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    if (!isProductSlug(part) || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
    if (out.length === limit) break;
  }
  return out;
}

/** Moves a slug to the front. The result has no duplicates and never more than `limit` entries. */
export function pushRecent(list: string[], slug: string, limit = RECENT_LIMIT): string[] {
  if (!isProductSlug(slug)) return parseRecent(list.join(","), limit);
  const out = [slug];
  const seen = new Set<string>([slug]);
  for (const s of list) {
    if (!isProductSlug(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length === limit) break;
  }
  return out;
}

export function serializeRecent(list: string[]): string {
  return list.join(",");
}
