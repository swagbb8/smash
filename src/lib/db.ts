import { PrismaClient } from "@prisma/client";

const READ_OPERATIONS = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);
const CONNECTION_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);
const CONNECTION_TEXT = /closed the connection|terminating connection|connection reset|connection refused|can't reach database|server closed|broken pipe/i;

/** True for errors that mean the connection was lost, not that the query itself was wrong. */
export function isConnectionLoss(e: unknown): boolean {
  const err = e as { code?: string; message?: string; name?: string };
  if (err?.code && CONNECTION_CODES.has(err.code)) return true;
  return (err?.name === "PrismaClientUnknownRequestError" || err?.name === "PrismaClientInitializationError") && CONNECTION_TEXT.test(err.message ?? "");
}

export interface ReadRetryOptions {
  /** Retries after the first failed read. */
  attempts?: number;
  waitMs?: number;
  /** Consecutive connection-loss errors after which the client's pool is reset with $disconnect(). */
  resetAfter?: number;
}

/**
 * Recovery from a dropped database connection (restart, failover, idle cut by a proxy).
 *
 * Measured against Postgres 16 with pg_terminate_backend on the pool's connections (src/lib/__tests__/resilience.test.ts):
 * usually the next 1 to 2 queries fail and the pool then reconnects; but in 2 of 25 drops the client stayed on a dead
 * connection and answered P1017 to every query for more than 11 seconds (40 attempts) until $disconnect() reset it.
 * Without handling, both cases are 500s for shoppers, and the second lasts until the process restarts.
 *
 * So: model READS are retried as fresh requests, and after `resetAfter` consecutive connection-loss errors (reads or
 * writes) the pool is reset once; the next query reconnects. Writes are never retried, because a write may have
 * committed before the connection dropped; the caller sees the error.
 */
export function withReadRetry(client: PrismaClient, opts: ReadRetryOptions = {}): PrismaClient {
  const attempts = opts.attempts ?? 8;
  const waitMs = opts.waitMs ?? 15;
  const resetAfter = opts.resetAfter ?? 3;
  let consecutive = 0;
  let resetting: Promise<void> | null = null;

  const noteLoss = async () => {
    consecutive++;
    if (consecutive >= resetAfter && !resetting) {
      resetting = client.$disconnect().catch(() => {}).finally(() => { resetting = null; consecutive = 0; });
    }
    if (resetting) await resetting;
  };
  const delegateOf = (model: string) =>
    (client as unknown as Record<string, Record<string, (a: unknown) => Promise<unknown>>>)[model.charAt(0).toLowerCase() + model.slice(1)];

  return client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const isRead = READ_OPERATIONS.has(operation);
          try {
            const r = await query(args);
            consecutive = 0;
            return r;
          } catch (first) {
            if (!isConnectionLoss(first)) throw first;
            await noteLoss();
            if (!isRead) throw first;
            // Retries are new requests through the base client: re-running `query` can stay on the broken connection.
            const delegate = delegateOf(model);
            for (let i = 1; ; i++) {
              await new Promise((r) => setTimeout(r, waitMs * i));
              try {
                const r = await delegate[operation](args);
                consecutive = 0;
                return r;
              } catch (e) {
                if (!isConnectionLoss(e)) throw e;
                await noteLoss();
                if (i >= attempts) throw e;
              }
            }
          }
        },
      },
    },
  }) as unknown as PrismaClient;
}

// Singleton to avoid exhausting connections during Next.js hot reload.
const g = globalThis as unknown as { prisma?: PrismaClient };
export const db = g.prisma ?? withReadRetry(new PrismaClient());
if (process.env.NODE_ENV !== "production") g.prisma = db;
