type HeaderReader = { get(name: string): string | null };

/**
 * Client IP from edge headers. Netlify sets x-nf-client-connection-ip itself; other proxies should set
 * x-real-ip. X-Forwarded-For is client-controlled on its left side, so only its rightmost entry is used.
 * Returns null when no trusted value exists; callers then skip per-IP limits rather than share one bucket.
 */
export function clientIp(headers: HeaderReader): string | null {
  const edge = headers.get("x-nf-client-connection-ip") ?? headers.get("x-real-ip");
  if (edge?.trim()) return edge.trim();
  const xff = headers.get("x-forwarded-for");
  if (!xff) return null;
  const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

/**
 * Rejects browser requests whose Origin is another site (cross-site form posts). Requests without an
 * Origin header are allowed: they come from non-browser clients, and SameSite cookies still apply to them.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}
