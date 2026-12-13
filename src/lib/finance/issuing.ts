import type { PrismaClient } from "@prisma/client";
import { VERIFIED_MAX_AGE_MS } from "./bank";

/**
 * Stripe Issuing: a virtual card funded from the Stripe balance, put on file at card-billed suppliers, so customer
 * sales pay suppliers directly. Stripe must approve Issuing for the account first (contact Stripe); until then every
 * call here reports UNAVAILABLE and nothing else changes.
 *
 * - Balance: the Issuing balance from Stripe's own balance object (verified, never an estimate).
 * - Cards: one virtual card per supplier with Stripe spending limits (per authorization and daily). Only the last four
 *   digits are stored; SMASH never asks Stripe for the full number or security code.
 * - Real-time authorization: SMASH approves a charge only when the card is one of its own, nothing is paused, the
 *   merchant name matches the supplier, the amount fits orders SMASH actually sent that supplier in the last 72 hours
 *   (less charges already approved), and the verified Issuing balance covers it. Anything else is declined.
 */
export type IssuingApi = {
  balance: { retrieve(): Promise<{ issuing?: { available?: { amount: number; currency: string }[] } }> };
  issuing: {
    cards: { create(p: Record<string, unknown>): Promise<{ id: string; last4: string; status: string }> };
    authorizations: { approve(id: string): Promise<unknown>; decline(id: string): Promise<unknown> };
  };
};

/** Merchant names suppliers charge under, matched case-insensitively. */
export const MERCHANT_PATTERNS: Record<string, RegExp> = {
  printful: /printful/i, printify: /printify/i, prodigi: /prodigi|pwinty/i, cj: /cj ?drop|cjdropshipping/i, gooten: /gooten/i,
};

export async function refreshIssuingBalance(db: PrismaClient, stripe: IssuingApi, now = new Date()) {
  try {
    const b = await stripe.balance.retrieve();
    if (!b.issuing) throw new Error("Issuing is not enabled on this Stripe account");
    const cents = (b.issuing.available ?? []).filter((x) => x.currency === "usd").reduce((n, x) => n + x.amount, 0);
    await db.financeConnection.upsert({ where: { code: "stripe-issuing" }, create: { code: "stripe-issuing", availableCents: cents, checkedAt: now, status: "CONNECTED" }, update: { availableCents: cents, checkedAt: now, status: "CONNECTED", lastError: null } });
    return cents;
  } catch (e) {
    await db.financeConnection.upsert({ where: { code: "stripe-issuing" }, create: { code: "stripe-issuing", status: "UNAVAILABLE", lastError: (e as Error).message.slice(0, 200) }, update: { status: "UNAVAILABLE", lastError: (e as Error).message.slice(0, 200) } });
    return null;
  }
}

export async function createSupplierCard(db: PrismaClient, stripe: IssuingApi, p: { cardholderId: string; supplierCode: string; perAuthCents: number; dailyCents: number }) {
  if (!MERCHANT_PATTERNS[p.supplierCode]) throw new Error(`no merchant rule for ${p.supplierCode}`);
  const card = await stripe.issuing.cards.create({
    cardholder: p.cardholderId, currency: "usd", type: "virtual", status: "active",
    spending_controls: { spending_limits: [{ amount: p.perAuthCents, interval: "per_authorization" }, { amount: p.dailyCents, interval: "daily" }] },
    metadata: { smash_supplier: p.supplierCode },
  });
  await db.issuingCard.create({ data: { id: card.id, supplierCode: p.supplierCode, last4: card.last4, perAuthCents: p.perAuthCents, dailyCents: p.dailyCents, status: card.status } });
  return { id: card.id, last4: card.last4 };
}

export type IssuingAuthorization = { id: string; amount: number; currency?: string; card: { id: string }; merchant_data?: { name?: string | null } };

export async function decideIssuingAuthorization(db: PrismaClient, a: IssuingAuthorization, now = new Date()): Promise<{ approve: boolean; reason: string }> {
  const card = await db.issuingCard.findUnique({ where: { id: a.card.id } });
  if (!card || card.status !== "active") return { approve: false, reason: "not a SMASH supplier card" };
  const controls = await db.controlSettings.findUnique({ where: { id: "singleton" }, select: { emergencyShutdown: true } });
  if (controls?.emergencyShutdown) return { approve: false, reason: "emergency pause is on" };
  if ((a.currency ?? "usd").toLowerCase() !== "usd") return { approve: false, reason: "not USD" };
  if (!MERCHANT_PATTERNS[card.supplierCode]?.test(a.merchant_data?.name ?? "")) return { approve: false, reason: `merchant "${a.merchant_data?.name ?? "?"}" is not ${card.supplierCode}` };
  if (a.amount > card.perAuthCents) return { approve: false, reason: "over the per-charge limit" };
  const since = new Date(now.getTime() - 72 * 3600_000);
  const sent = await db.supplierOrder.aggregate({ where: { supplier: { code: card.supplierCode }, status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] }, createdAt: { gte: since } }, _sum: { costCents: true } });
  const approved = await db.auditLog.findMany({ where: { action: "issuing.authorization.approved", createdAt: { gte: since } }, select: { detail: true } });
  const used = approved.filter((x) => (x.detail as { card?: string })?.card === card.id).reduce((n, x) => n + Number((x.detail as { amount?: number })?.amount ?? 0), 0);
  const allowance = Math.floor(((sent._sum.costCents ?? 0) * 110) / 100) + 200 - used; // 10% + $2 for supplier-side tax and rounding
  if (a.amount > allowance) return { approve: false, reason: "no matching order SMASH sent to this supplier" };
  const bal = await db.financeConnection.findUnique({ where: { code: "stripe-issuing" } });
  if (!bal?.checkedAt || now.getTime() - bal.checkedAt.getTime() > VERIFIED_MAX_AGE_MS || (bal.availableCents ?? 0) < a.amount) return { approve: false, reason: "card balance not verified or too low" };
  return { approve: true, reason: "matches an order SMASH sent" };
}

/** Handles issuing_authorization.request: decides and answers Stripe through the API. */
export async function handleIssuingAuthorizationRequest(db: PrismaClient, stripe: IssuingApi, a: IssuingAuthorization, now = new Date()) {
  const d = await decideIssuingAuthorization(db, a, now);
  if (d.approve) await stripe.issuing.authorizations.approve(a.id); else await stripe.issuing.authorizations.decline(a.id);
  await db.auditLog.create({ data: { actor: "system", action: d.approve ? "issuing.authorization.approved" : "issuing.authorization.declined", detail: { card: a.card.id, amount: a.amount, reason: d.reason } } });
  return d;
}
