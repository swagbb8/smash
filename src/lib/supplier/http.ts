import { SupplierError } from "./types";

// Shared JSON-over-HTTPS client for supplier REST APIs (Printful, Printify, BigBuy, Supliful, ...).
// - Only talks to the fixed https base URL given by the adapter (never a user-supplied URL).
// - Spaces requests (minimum interval) and honours per-path rate buckets.
// - Retries 429 / 5xx / network errors with exponential backoff, honouring Retry-After.
// - If a rate window would force a long wait, it stops with a retryable error instead of sleeping for
//   minutes, so an import records its cursor and resumes on the next run.
// - Error messages never include request headers, so credentials cannot leak into logs or the dashboard.

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends SupplierError {
  constructor(
    message: string,
    supplier: string,
    retryable: boolean,
    public readonly status: number,
    public readonly body?: unknown,
    public readonly kind: "auth" | "not_found" | "validation" | "conflict" | "rate_limit" | "server" | "network" | "other" = "other",
  ) {
    super(message, supplier, retryable);
    this.name = "HttpError";
  }
}

export interface RateBucket {
  /** Path prefix this bucket applies to; "" = every request. */
  match: string;
  /** When true, `match` must equal the whole path (use for sibling endpoints that share a prefix). */
  exact?: boolean;
  /** Maximum requests allowed in `perMs`. */
  max: number;
  perMs: number;
}

export interface HttpClientOptions {
  supplier: string;
  baseUrl: string;                       // must be https
  headers: () => Record<string, string>; // evaluated per request (tokens never stored in messages)
  fetchImpl?: FetchLike;
  buckets?: RateBucket[];
  maxRetries?: number;                   // retries after the first attempt (default 4)
  baseBackoffMs?: number;                // default 1000
  maxWaitMs?: number;                    // longest single sleep before giving up as retryable (default 60s)
  timeoutMs?: number;                    // per attempt, covering headers and body (default 30s). A hung supplier never stalls a job.
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Mutating calls are only retried on 429 (request was not processed) unless this is set. */
  idempotent?: boolean;
  /** Accept these non-2xx statuses and return them instead of throwing (e.g. 409 on duplicate). */
  acceptStatus?: number[];
}

export interface HttpResult<T> { status: number; data: T; headers: Headers }

export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export function classifyStatus(status: number): HttpError["kind"] {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 400 || status === 422) return "validation";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server";
  return "other";
}

/** Pulls a short human message out of the error envelopes the suppliers document. Never returns headers. */
export function extractMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return typeof body === "string" ? body.slice(0, 200) : undefined;
  const b = body as Record<string, unknown>;
  const err = b.error as Record<string, unknown> | string | undefined;
  const candidates = [
    typeof err === "string" ? err : undefined,
    err && typeof err === "object" ? (err.message as string | undefined) : undefined,
    b.message as string | undefined,
    b.detail as string | undefined,   // RFC 9457 (Supliful)
    b.title as string | undefined,
    b.result as string | undefined,   // Printful: {"code":404,"result":"Not Found",...}
    b.error_description as string | undefined,
  ];
  const first = candidates.find((c) => typeof c === "string" && c.trim());
  return first ? first.slice(0, 200) : undefined;
}

export class HttpClient {
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly history = new Map<RateBucket, number[]>();

  constructor(private readonly o: HttpClientOptions) {
    if (!/^https:\/\//.test(o.baseUrl)) throw new Error("supplier API base URL must be https");
    this.fetchImpl = o.fetchImpl ?? ((u, i) => fetch(u, i));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? (() => Date.now());
    this.random = o.random ?? Math.random;
  }

  private async waitForBuckets(path: string) {
    for (const b of this.o.buckets ?? []) {
      if (b.exact ? path !== b.match : !path.startsWith(b.match)) continue;
      const hist = this.history.get(b) ?? [];
      const t = this.now();
      const recent = hist.filter((x) => t - x < b.perMs);
      if (recent.length >= b.max) {
        const wait = recent[recent.length - b.max] + b.perMs - t;
        if (wait > (this.o.maxWaitMs ?? 60_000)) {
          throw new HttpError(`rate limit window for ${b.match || "API"} is exhausted; resume in about ${Math.ceil(wait / 1000)}s`, this.o.supplier, true, 429, undefined, "rate_limit");
        }
        await this.sleep(wait);
      }
      const t2 = this.now();
      this.history.set(b, [...recent.filter((x) => t2 - x < b.perMs), t2]);
    }
  }

  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<HttpResult<T>> {
    const url = new URL(this.o.baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const maxRetries = this.o.maxRetries ?? 4;
    const mutating = method !== "GET" && method !== "HEAD";
    let lastErr: HttpError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await this.waitForBuckets(path);
      let res: Response;
      let text: string;
      const timeoutMs = this.o.timeoutMs ?? 30_000;
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { ac.abort(); reject(new Error("timeout")); }, timeoutMs);
      });
      try {
        // The race also covers a fetch implementation that ignores the abort signal, and a body that never ends.
        [res, text] = await Promise.race([
          (async () => {
            const r = await this.fetchImpl(url.toString(), {
              method,
              headers: { Accept: "application/json", ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}), ...this.o.headers(), ...opts.headers },
              body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
              signal: ac.signal,
            });
            return [r, await r.text()] as [Response, string];
          })(),
          timedOut,
        ]);
      } catch (e) {
        const isTimeout = ac.signal.aborted || (e as Error).message === "timeout";
        lastErr = new HttpError(isTimeout ? `supplier did not answer within ${Math.round(timeoutMs / 1000)}s` : "network error contacting the supplier", this.o.supplier, true, 0, undefined, "network");
        // A mutating request that may have reached the supplier is not blindly repeated.
        if (mutating && !opts.idempotent) throw lastErr;
        if (attempt === maxRetries) throw lastErr;
        await this.sleep(this.backoff(attempt));
        continue;
      } finally {
        clearTimeout(timer);
        timedOut.catch(() => {});
      }
      let data: unknown = undefined;
      if (text) { try { data = JSON.parse(text); } catch { data = text; } }
      if (res.ok || opts.acceptStatus?.includes(res.status)) return { status: res.status, data: data as T, headers: res.headers };

      const kind = classifyStatus(res.status);
      const msg = extractMessage(data);
      const retryAfter = parseRetryAfter(res.headers.get("retry-after"), this.now());
      const retryable = kind === "rate_limit" || kind === "server";
      lastErr = new HttpError(
        `${this.o.supplier} HTTP ${res.status}${msg ? `: ${msg}` : ""}${kind === "auth" ? " (credentials rejected)" : ""}`,
        this.o.supplier, retryable, res.status, data, kind,
      );
      const safeToRepeat = kind === "rate_limit" || !mutating || opts.idempotent;
      if (!retryable || !safeToRepeat || attempt === maxRetries) throw lastErr;
      const wait = retryAfter ?? this.backoff(attempt);
      if (wait > (this.o.maxWaitMs ?? 60_000)) throw lastErr; // too long to sleep: surface as retryable, caller resumes later
      await this.sleep(wait);
    }
    throw lastErr ?? new HttpError("request failed", this.o.supplier, true, 0);
  }

  private backoff(attempt: number): number {
    const base = (this.o.baseBackoffMs ?? 1000) * 2 ** attempt;
    return Math.round(base * (0.5 + this.random() / 2));
  }

  get<T>(path: string, opts?: RequestOptions) { return this.request<T>("GET", path, { idempotent: true, ...opts }); }
  post<T>(path: string, body?: unknown, opts?: RequestOptions) { return this.request<T>("POST", path, { body, ...opts }); }
  del<T>(path: string, opts?: RequestOptions) { return this.request<T>("DELETE", path, opts); }
}

/** Money helpers shared by adapters. */
export function dollarsToCents(v: unknown): number {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
