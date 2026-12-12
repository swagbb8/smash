import type { LedgerMode, PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { getStripe, stripeMode } from "../payments/stripe";
import { sweepCheckoutReservations } from "../payments/checkout-reservations";
import { syncStripeLedger, type StripeLedgerClient } from "./stripe-sync";
import { ownerEarnings, type StripeFigures } from "./earnings";
import { executeOwnerPayout, getPayoutSettings, reconcileOwnerPayouts, type StripePayoutApi } from "./payouts";
import { refreshSupplierWallets } from "../automation/supplier-payments";
import { getActiveAdapters } from "../runtime";
import { warnWalletRunway } from "./wallet-forecast";
import type { ControlState } from "../commerce/controls";

const SYNC_EVERY_MS = 30 * 60_000;
const OPEN_DISPUTE = new Set(["needs_response", "under_review", "warning_needs_response", "warning_under_review"]);

/** The Stripe client the store may use right now (live only once the owner has switched live checkout on), with its ledger mode. */
export function ledgerStripe(controls: Pick<ControlState, "liveCheckoutEnabled">): { stripe: Stripe; mode: LedgerMode } | null {
  try {
    const stripe = getStripe({ allowLive: controls.liveCheckoutEnabled });
    return { stripe, mode: stripeMode() === "live" ? "LIVE" : "TEST" };
  } catch { return null; }
}

/** Stripe's available and pending USD balance and open dispute amounts. Null if any of it cannot be read. */
export async function stripeFigures(stripe: Stripe): Promise<StripeFigures> {
  try {
    const b = await stripe.balance.retrieve();
    const usd = (xs: { amount: number; currency: string }[]) => xs.filter((x) => x.currency === "usd").reduce((n, x) => n + x.amount, 0);
    const disputes = await stripe.disputes.list({ limit: 100 });
    const open = disputes.data.filter((d) => OPEN_DISPUTE.has(d.status)).reduce((n, d) => n + d.amount, 0);
    return { availableCents: usd(b.available), pendingCents: usd(b.pending), openDisputesCents: open };
  } catch { return null; }
}

/** Runs from the worker: releases dead checkout holds, syncs Stripe into the ledger, follows payouts, and makes the scheduled owner payout if authorized. */
export async function runFinanceSweep(db: PrismaClient, controls: ControlState, now = new Date()) {
  const s = ledgerStripe(controls);
  const out: Record<string, unknown> = {};
  out.reservations = await sweepCheckoutReservations(db, s?.stripe ?? null, now);
  out.walletRunwayDays = await warnWalletRunway(db, now).catch(() => null);
  if (!s) return out;
  const state = await db.ledgerSyncState.findUnique({ where: { key: `stripe:${s.mode}` } });
  if (!state?.syncedAt || state.resumeAfter || now.getTime() - state.syncedAt.getTime() > SYNC_EVERY_MS) {
    out.ledger = await syncStripeLedger(db, s.stripe as unknown as StripeLedgerClient, s.mode, { now, maxPages: 10 });
  }
  // Read-only follow-up always runs, even when payouts are off or paused.
  out.payouts = await reconcileOwnerPayouts(db, s.stripe as unknown as StripePayoutApi, now);
  const settings = await getPayoutSettings(db);
  if (settings.enabled && settings.authorizedAt && !controls.emergencyShutdown) {
    const mode = s.mode;
    out.ownerPayout = await executeOwnerPayout(db, s.stripe as unknown as StripePayoutApi, {
      mode, emergencyShutdown: controls.emergencyShutdown, now,
      // Worked out at the moment of paying, from fresh Stripe figures and refreshed wallets.
      earnings: async () => ownerEarnings(db, mode, await stripeFigures(s.stripe), await getPayoutSettings(db), new Date(), { refreshWallets: async () => refreshSupplierWallets(db, await getActiveAdapters(db)) }),
    });
  }
  return out;
}
