import type { PrismaClient } from "@prisma/client";
import type { SupplierAdapter } from "../supplier/types";
import { reconcilePendingRefunds } from "../payments/refund-recovery";
import { getStripe, stripeMode } from "../payments/stripe";
import { sweepCancellations } from "./cancellation";
import { reprocessFailedCJEvents } from "../supplier/cj/webhook";

/**
 * Recovery sweep run by the worker's retry job: failed CJ webhooks, unsettled refunds, stuck cancellations.
 * Each part is isolated. Stripe is only touched in test mode (the same rule issueRefund applies).
 */
export async function runReturnsSweep(db: PrismaClient, adapters: Map<string, SupplierAdapter>) {
  await (await import("../ops/stored-config")).refreshStoredIntegrations();
  const mode = stripeMode();
  const gateway = () => getStripe({ allowLive: process.env.ALLOW_LIVE_STRIPE === "true" }) as never;
  const isolate = <T>(label: string, p: Promise<T>) => p.catch((e) => ({ error: `${label}: ${(e as Error).message}` }));
  const cj = await isolate("cj", reprocessFailedCJEvents(db));
  const refunds = await isolate("refunds", reconcilePendingRefunds(db, { mode, gateway }));
  const cancellations = await isolate("cancellations", sweepCancellations(db, { adapters, mode, gateway }));
  return { cj, refunds, cancellations };
}
