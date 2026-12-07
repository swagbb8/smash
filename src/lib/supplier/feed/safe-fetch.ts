import https from "node:https";
import net from "node:net";
import dns from "node:dns";
import type { LookupFunction } from "node:net";

// Hardened fetch for supplier feeds. A feed URL comes from the owner, but the file behind it is
// untrusted, so we protect against: plain HTTP, credentials in URLs, private/loopback/metadata
// addresses (SSRF), DNS rebinding (we validate the address at connect time), redirects to unsafe
// targets, oversized bodies, and slow servers.

export const MAX_FEED_BYTES = 50 * 1024 * 1024; // 50 MB per file
export const FEED_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;

/** True when an IP address is public and safe to contact. */
export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b] = address.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
    if (a === 169 && b === 254) return false;           // link-local, including cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0) || (b === 2))) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    if (a >= 224) return false;                         // multicast, reserved, broadcast
    return true;
  }
  if (family === 6) {
    const v = address.toLowerCase();
    if (v === "::" || v === "::1") return false;
    if (v.startsWith("fc") || v.startsWith("fd")) return false; // unique local
    if (v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb")) return false;
    if (v.startsWith("ff")) return false;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    return true;
  }
  return false;
}

/** Validates a feed URL before any network access. Throws with a reason. */
export function checkFeedUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error("feed URL is not a valid URL"); }
  if (u.protocol !== "https:") throw new Error("feed URL must use HTTPS");
  if (u.username || u.password) throw new Error("feed URL must not contain credentials");
  if (u.port && u.port !== "443") throw new Error("feed URL must use the default HTTPS port");
  if (u.hostname === "localhost" || u.hostname.endsWith(".localhost") || u.hostname.endsWith(".internal")) {
    throw new Error("feed host is not allowed");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicAddress(host)) throw new Error("feed address is not public");
  return u;
}

/** Stops reading once the limit is passed. Pure so it can be tested without a network. */
export function enforceSize(chunks: Buffer[], total: number, max = MAX_FEED_BYTES): number {
  if (total > max) throw new Error(`feed exceeds ${Math.round(max / 1048576)} MB limit`);
  return total;
}

/** Lookup that refuses non-public addresses at connect time. Defeats DNS rebinding. */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, family: 0 }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    if (addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(new Error("feed host resolves to a non-public address"), "", 0);
    }
    if ((options as { all?: boolean }).all) return callback(null, addresses as never, 0 as never);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

function getOnce(u: URL, headers: Record<string, string>): Promise<{ status: number; location?: string; body?: Buffer; contentType?: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { protocol: "https:", hostname: u.hostname, port: 443, path: `${u.pathname}${u.search}`, method: "GET", headers: { "User-Agent": "SMASH-feed-importer/1.0", Accept: "*/*", ...headers }, lookup: safeLookup, timeout: FEED_TIMEOUT_MS },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ status, location: res.headers.location });
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (c: Buffer) => {
          total += c.length;
          try { enforceSize(chunks, total); } catch (e) { req.destroy(); reject(e); return; }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status, body: Buffer.concat(chunks), contentType: res.headers["content-type"] }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => { req.destroy(new Error("feed request timed out")); });
    // The socket timeout above only fires on silence. A server that drips a byte at a time is stopped by this
    // overall deadline instead.
    const deadline = setTimeout(() => req.destroy(new Error("feed request timed out")), FEED_TIMEOUT_MS);
    req.on("close", () => clearTimeout(deadline));
    req.on("error", reject);
    req.end();
  });
}

/**
 * Headers allowed on a hop. The Authorization header belongs to the feed's own origin: it is dropped when a
 * redirect moves the request to another origin, so the supplier's credential never reaches a third host.
 */
export function headersForHop(origin: string, target: URL, headers: Record<string, string>): Record<string, string> {
  if (target.origin === origin) return headers;
  const { Authorization: _dropped, ...rest } = headers;
  return rest;
}

/** Fetches a feed and returns a Response-like object. Never logs headers (they carry credentials). */
export async function safeFeedFetch(rawUrl: string, init?: RequestInit): Promise<Response> {
  let u = checkFeedUrl(rawUrl);
  const originalOrigin = u.origin;
  const headers: Record<string, string> = {};
  const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
  if (auth) headers.Authorization = auth;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await getOnce(u, headersForHop(originalOrigin, u, headers));
    if (r.location) {
      u = checkFeedUrl(new URL(r.location, u).toString());
      continue;
    }
    return new Response(r.body ? new Uint8Array(r.body) : null, { status: r.status, headers: r.contentType ? { "content-type": r.contentType } : {} });
  }
  throw new Error("feed redirected too many times");
}
