import type { PrismaClient } from "@prisma/client";
import type { SupplierAdapter } from "../supplier/types";
import { SupplierError } from "../supplier/types";

const WINDOW_MS = 60_000;

/**
 * Requests per minute allowed for a supplier, across every process (worker, cron, admin).
 * Override with RATE_<CODE>_PER_MIN. CJ follows CJ_REQUESTS_PER_SECOND (default 1, as in the CJ client).
 */
export function supplierRatePerMinute(code: string, env: Record<string, string | undefined> = process.env): number {
  const explicit = Number(env[`RATE_${code.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PER_MIN`]);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  if (code === "cj") return Math.max(1, Math.min(6, Number(env.CJ_REQUESTS_PER_SECOND) || 1)) * 60;
  return code === "mock" ? 60_000 : 600;
}

/**
 * Takes n requests from the supplier's budget for the current one-minute window. One atomic upsert, so concurrent
 * processes cannot overspend. Returns whether it was granted and how long until the window resets.
 */
export async function takeBudget(db: PrismaClient, supplier: string, n: number, perMinute: number, now = Date.now()): Promise<{ granted: boolean; retryAfterMs: number }> {
  const start = Math.floor(now / WINDOW_MS) * WINDOW_MS;
  const rows = await db.$queryRaw<{ used: number }[]>`
    INSERT INTO "RateWindow" ("supplier","windowStart","used") VALUES (${supplier}, ${new Date(start)}, ${n})
    ON CONFLICT ("supplier","windowStart") DO UPDATE SET "used" = "RateWindow"."used" + ${n}
      WHERE "RateWindow"."used" + ${n} <= ${perMinute}
    RETURNING "used"`;
  return { granted: rows.length > 0 && n <= perMinute, retryAfterMs: start + WINDOW_MS - now };
}

/** Thrown when a supplier's shared request budget is spent. Callers stop and resume later instead of skipping work. */
export class RateBudgetError extends SupplierError {
  constructor(supplier: string, perMinute: number) {
    super(`rate budget exhausted for ${supplier} (${perMinute}/min)`, supplier, true);
    this.name = "RateBudgetError";
  }
}

const BUDGETED = ["searchProducts", "getProduct", "getFreight", "getTracking", "listCatalogPage"] as const;

/**
 * Wraps an adapter so read calls draw from the shared per-supplier budget, waiting for the next window when it is
 * spent and failing (retryable) after maxWaitMs. Order creation is deliberately not delayed or counted.
 */
export function withRateBudget(
  db: PrismaClient,
  adapter: SupplierAdapter,
  opts: { perMinute?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): SupplierAdapter {
  const perMinute = opts.perMinute ?? supplierRatePerMinute(adapter.code);
  const maxWait = opts.maxWaitMs ?? 90_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const wait = async () => {
    const began = now();
    for (;;) {
      const r = await takeBudget(db, adapter.code, 1, perMinute, now());
      if (r.granted) return;
      const pause = r.retryAfterMs + Math.floor(Math.random() * 250);
      if (now() - began + pause > maxWait) throw new RateBudgetError(adapter.code, perMinute);
      await sleep(pause);
    }
  };
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof v !== "function") return v;
      if ((BUDGETED as readonly string[]).includes(prop as string)) {
        return async (...args: unknown[]) => {
          await wait();
          try {
            return await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          } catch (e) {
            // Failed supplier calls feed the reliability score (API error rate).
            await countError(db, adapter.code, now()).catch(() => {});
            throw e;
          }
        };
      }
      return v.bind(target);
    },
  });
}

async function countError(db: PrismaClient, supplier: string, now: number) {
  const start = new Date(Math.floor(now / WINDOW_MS) * WINDOW_MS);
  await db.$executeRaw`UPDATE "RateWindow" SET "errors" = "errors" + 1 WHERE "supplier" = ${supplier} AND "windowStart" = ${start}`;
}

/** Calls and failed calls for a supplier since `since` (windows are kept for 48 hours). */
export async function apiCallStats(db: PrismaClient, supplier: string, since: Date) {
  const r = await db.rateWindow.aggregate({ _sum: { used: true, errors: true }, where: { supplier, windowStart: { gte: since } } });
  return { calls: r._sum.used ?? 0, errors: r._sum.errors ?? 0 };
}

export async function pruneRateWindows(db: PrismaClient, now = Date.now()): Promise<number> {
  return (await db.rateWindow.deleteMany({ where: { windowStart: { lt: new Date(now - 48 * 3_600_000) } } })).count;
}
