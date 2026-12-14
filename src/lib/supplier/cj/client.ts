// Low-level CJdropshipping HTTP client.
// Source: developers.cjdropshipping.com (API 2.0).
//  - Base URL: https://developers.cjdropshipping.com/api2.0/v1
//  - Auth: POST /authentication/getAccessToken {apiKey} -> accessToken, refreshToken (180 days)
//  - Refresh: POST /authentication/refreshAccessToken {refreshToken}
//  - Header on every authenticated call: CJ-Access-Token
//  - Limits: 1 req/s for token calls; per-user limit depends on sales level (1-6 req/s).

import { SupplierError } from "../types";

export const CJ_BASE_URL = "https://developers.cjdropshipping.com/api2.0/v1";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CJClientOptions {
  apiKey: string;
  requestsPerSecond?: number; // from your CJ sales level; default 1 (safest)
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
  /** Per-call deadline (headers and body). Default 30 s. */
  timeoutMs?: number;
}

interface TokenState {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number; // epoch ms
}

interface CJEnvelope<T> {
  code: number;
  result: boolean;
  message?: string;
  data: T;
  requestId?: string;
  success?: boolean;
}

const CJ_TIMEOUT_MS = 30_000;

export class CJClient {
  private token: TokenState | null = null;
  private lastCallAt = 0;
  private readonly minIntervalMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly baseUrl: string;
  private tokenPromise: Promise<TokenState> | null = null;
  /** Serialises throttle(): concurrent calls queue up instead of all reading the same lastCallAt and firing together. */
  private gate: Promise<void> = Promise.resolve();

  constructor(private readonly opts: CJClientOptions) {
    const rps = Math.max(0.2, opts.requestsPerSecond ?? 1);
    this.minIntervalMs = Math.ceil(1000 / rps);
    this.fetchImpl = opts.fetchImpl ?? ((i, init) => fetch(i, init));
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.baseUrl = opts.baseUrl ?? CJ_BASE_URL;
  }

  private throttle(): Promise<void> {
    const turn = this.gate.then(async () => {
      const wait = this.lastCallAt + this.minIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastCallAt = this.now();
    });
    this.gate = turn.catch(() => {});
    return turn;
  }

  /**
   * CJ answers 429 when calls come too fast. Back off and try again (2 s, 4 s, 8 s) before giving up, so a busy
   * moment does not end a whole import run.
   */
  private async rawRequest<T>(path: string, init: RequestInit & { auth?: boolean }): Promise<CJEnvelope<T>> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.rawRequestOnce<T>(path, init);
      } catch (e) {
        const limited = e instanceof SupplierError && e.message === "CJ rate limit reached";
        if (!limited || attempt >= 3) throw e;
        await this.sleep(2000 * 2 ** attempt);
      }
    }
  }

  private async rawRequestOnce<T>(path: string, init: RequestInit & { auth?: boolean }): Promise<CJEnvelope<T>> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (init.auth !== false) {
      const t = await this.ensureToken();
      headers["CJ-Access-Token"] = t.accessToken;
    }
    // Pace right before the request goes out (after any token fetch), so the spacing is between real calls.
    await this.throttle();
    // A hung CJ endpoint must not stall a job forever: each call has a 30 s deadline (headers and body).
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new SupplierError(`CJ did not answer within ${Math.round((this.opts.timeoutMs ?? CJ_TIMEOUT_MS) / 1000)}s on ${path}`, "cj", true)); }, this.opts.timeoutMs ?? CJ_TIMEOUT_MS); });
    deadline.catch(() => {});
    let res: Response;
    let raw: string;
    try {
      [res, raw] = await Promise.race([
        (async () => {
          const r = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, signal: ac.signal, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
          return [r, await r.text()] as [Response, string];
        })(),
        deadline,
      ]);
    } catch (e) {
      if (e instanceof SupplierError) throw e;
      throw new SupplierError(`CJ network error on ${path}`, "cj", true);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 429) {
      throw new SupplierError("CJ rate limit reached", "cj", true);
    }
    if (!res.ok) {
      throw new SupplierError(`CJ HTTP ${res.status} on ${path}`, "cj", res.status >= 500);
    }
    let body: CJEnvelope<T>;
    try {
      body = JSON.parse(raw) as CJEnvelope<T>;
    } catch {
      throw new SupplierError(`CJ returned a malformed (non-JSON) response on ${path}`, "cj", true);
    }
    if (!body || typeof body !== "object") throw new SupplierError(`CJ returned an empty response on ${path}`, "cj", true);
    if (body.result === false || body.code !== 200) {
      throw new SupplierError(`CJ error ${body.code} on ${path}: ${body.message ?? "unknown"}`, "cj", false, typeof body.code === "number" ? body.code : Number(body.code) || undefined);
    }
    return body;
  }

  private async ensureToken(): Promise<TokenState> {
    if (this.token && this.token.accessExpiresAt - this.now() > 24 * 3600 * 1000) {
      return this.token;
    }
    if (!this.tokenPromise) {
      this.tokenPromise = this.fetchToken().finally(() => {
        this.tokenPromise = null;
      });
    }
    return this.tokenPromise;
  }

  private async fetchToken(): Promise<TokenState> {
    // Token endpoints are not authenticated with CJ-Access-Token.
    const body = await this.rawRequest<{
      accessToken: string;
      refreshToken: string;
      accessTokenExpiryDate: string;
    }>(
      this.token?.refreshToken ? "/authentication/refreshAccessToken" : "/authentication/getAccessToken",
      {
        method: "POST",
        auth: false,
        body: JSON.stringify(
          this.token?.refreshToken ? { refreshToken: this.token.refreshToken } : { apiKey: this.opts.apiKey },
        ),
      },
    );
    this.token = {
      accessToken: body.data.accessToken,
      refreshToken: body.data.refreshToken,
      accessExpiresAt: Date.parse(body.data.accessTokenExpiryDate),
    };
    return this.token;
  }

  get<T>(path: string): Promise<CJEnvelope<T>> {
    return this.rawRequest<T>(path, { method: "GET" });
  }

  post<T>(path: string, payload: unknown): Promise<CJEnvelope<T>> {
    return this.rawRequest<T>(path, { method: "POST", body: JSON.stringify(payload) });
  }

  del<T>(path: string): Promise<CJEnvelope<T>> {
    return this.rawRequest<T>(path, { method: "DELETE" });
  }
}
