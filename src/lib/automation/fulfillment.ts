import { businessFunds } from "../finance/business-funds";
import { cardSourceAccount, postEntry, supplierPaymentEntry } from "../finance/ledger";
import { PREPAID_FUNDING, effectiveDailyCap, lockSpend, supplierSpendToday } from "./spend-policy";
import { Prisma, type OrderStatus, type PrismaClient } from "@prisma/client";
import { queueDelivered, queueShipped } from "../email/events";
import { raiseOwnerAlert } from "../email/owner-alerts";
import type { SupplierAdapter } from "../supplier/types";
import { SupplierError } from "../supplier/types";
import { canSubmitSupplierOrder, type ControlState } from "../commerce/controls";
import { canTransition, transitionOrder, type OrderDb } from "../payments/order-state";
import { retryDelayMs } from "./backoff";
import { checkOrderLimits, holdOrderForApproval, isApproved } from "./limits";

/** One initial attempt plus three retries. The fourth failure flags the order for the owner. */
export const MAX_SUPPLIER_ATTEMPTS = 4;
export const SUPPLIER_RETRY_BASE_MS = 5 * 60_000;
export const SUPPLIER_RETRY_CAP_MS = 6 * 60 * 60_000;
/** A PENDING row older than this is treated as an interrupted call. createOrder is idempotent, so it is safe to retry. */
export const STALE_PENDING_MS = 15 * 60_000;

const SUBMITTABLE: OrderStatus[] = ["PAID", "ON_HOLD", "SUBMITTED_TO_SUPPLIER"];

export interface RoutingChoice {
  externalVariantId: string;
  supplierId: string;
  supplierCode: string;
  costCents: number;
  shippingCents: number;
  deliveryDaysMax: number | null;
  score: number;
}

/**
 * Chooses the supplier for each order line: cheapest landed cost among published,
 * in-stock listings, with a reliability weight so a flaky supplier loses ties.
 */
const FUNDING_PENALTY: Record<string, number> = { CARD_AUTO_BILLING: 1, PREPAID_AUTOMATIC_TOPUP: 1, INVOICE_TERMS: 1, CONNECTED_ACCOUNT: 1, PREPAID_MANUAL_TOPUP: 1.03, MANUAL_PAYMENT: 1.08, UNSUPPORTED: 1.08 };

export async function routeVariant(db: PrismaClient, variantId: string, quantity: number): Promise<RoutingChoice | null> {
  const svs = await db.supplierVariant.findMany({
    where: { variantId, stock: { gte: quantity }, listing: { status: "PUBLISHED" } },
    include: { listing: { include: { supplier: { include: { reliability: true } } } } },
  });
  const candidates: RoutingChoice[] = svs
    // Suspended suppliers (reliability below the owner's threshold) get no new orders; others are used instead.
    .filter((sv) => sv.listing.supplier.enabled && !sv.listing.supplier.reliability?.suspendedAt)
    .map((sv) => {
      const rel = sv.listing.supplier.reliability?.score ?? 0.5;
      const landed = sv.costCents + sv.listing.shippingCents;
      return {
        externalVariantId: sv.externalVariantId,
        supplierId: sv.listing.supplierId,
        supplierCode: sv.listing.supplier.code,
        costCents: sv.costCents,
        shippingCents: sv.listing.shippingCents,
        deliveryDaysMax: sv.listing.deliveryDaysMax,
        // lower is better: landed cost penalised by unreliability (up to +25%) and by how much owner effort paying the
        // supplier takes (automatic billing 0%, a wallet the owner tops up +3%, manual payment +8%)
        score: landed * (1 + (1 - rel) * 0.25) * FUNDING_PENALTY[sv.listing.supplier.fundingType],
      };
    })
    .sort((a, b) => a.score - b.score);
  return candidates[0] ?? null;
}

export interface SubmitResult {
  supplierCode: string;
  outcome: "SUBMITTED" | "SKIPPED" | "FAILED";
  reason?: string;
}

export interface SubmitOptions {
  /** Clock for backoff decisions. Defaults to now. Tests pass a later time to skip a wait. */
  now?: Date;
  /** Owner-initiated resubmission: ignores backoff and clears a flag on a failed row. */
  manual?: boolean;
}

type OrderLine = { id: string; variantId: string; quantity: number; variant: { sku: string } };
type Line = { item: OrderLine; externalVariantId: string; quantity: number; unitCost: number; unitFreight: number; assigned: boolean };
type Group = { code: string; supplierId: string; lines: Line[]; cost: number; freight: number };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

class SpendRaceLost extends Error {
  constructor(public readonly reason: string) { super(reason); }
}

/**
 * The shared supplier spending policy (spend-policy.ts) for one supplier order: per-order cap always; the daily cap
 * here only for suppliers that bill when the order is submitted. Prepaid-wallet orders spend nothing until they are
 * paid, and the payment worker applies the same daily cap then.
 */
async function spendDecision(tx: Pick<PrismaClient, "supplier" | "supplierOrder" | "automationSettings" | "$executeRaw">, controls: ControlState, costCents: number, supplierId: string, now: Date, excludeId?: string) {
  const sup = await tx.supplier.findUnique({ where: { id: supplierId }, select: { fundingType: true } });
  const prepaid = !!sup && (PREPAID_FUNDING as readonly string[]).includes(sup.fundingType);
  const auto = await tx.automationSettings.findUnique({ where: { id: "singleton" }, select: { maxSupplierSpendPerDayCents: true } });
  const cap = effectiveDailyCap(controls.dailySupplierSpendCapCents, auto?.maxSupplierSpendPerDayCents);
  const spent = prepaid ? 0 : await supplierSpendToday(tx, now, excludeId);
  return canSubmitSupplierOrder({ ...controls, dailySupplierSpendCapCents: prepaid ? Number.MAX_SAFE_INTEGER : cap }, { orderCostCents: costCents, spentTodayCents: spent, alreadySubmitted: false });
}

/** Re-checks the spending policy under the shared lock, counting orders and payments other workers are making right now. */
async function lockedSpendGate(tx: Tx, controls: ControlState, costCents: number, supplierId: string, now: Date, excludeId?: string) {
  await lockSpend(tx);
  const gate = await spendDecision(tx, controls, costCents, supplierId, now, excludeId);
  if (!gate.allowed) throw new SpendRaceLost(gate.reason);
}

/** Reserves supplier stock for, and records, every unit in the group that is not yet assigned to a supplier order. */
async function assignLines(tx: Tx, supplierOrderId: string, supplierId: string, lines: Line[]) {
  for (const l of lines) {
    if (l.assigned) continue;
    // Conditional decrement: two paid orders racing for a supplier's last unit cannot both reserve it.
    const n = await tx.$executeRaw`
      UPDATE "SupplierVariant" SET "stock" = "stock" - ${l.quantity}
      WHERE "variantId" = ${l.item.variantId} AND "externalVariantId" = ${l.externalVariantId} AND "stock" >= ${l.quantity}
        AND "listingId" IN (SELECT "id" FROM "SupplierListing" WHERE "supplierId" = ${supplierId})`;
    if (n !== 1) throw new StockRaceLost(l.item.variant.sku);
    await tx.fulfillmentAssignment.upsert({
      where: { orderItemId_supplierOrderId: { orderItemId: l.item.id, supplierOrderId } },
      create: { orderItemId: l.item.id, supplierOrderId, supplierId, externalVariantId: l.externalVariantId, quantity: l.quantity, unitCostCents: l.unitCost },
      update: { quantity: { increment: l.quantity } },
    });
  }
}

class FundsWait extends Error {
  constructor(public readonly availableCents: number, public readonly why: string) { super("waiting for business funds"); }
}
const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

/**
 * Card-billed suppliers are paid from business money only (business-funds.ts): settled sales already paid out to
 * the business bank, plus an approved float in Funded automatic mode. Not enough means the order waits; it is never
 * paid from the owner's personal money. Other suppliers are funded their own way (CJ wallet, manual payment).
 */
async function lockedFundsGate(tx: Tx, supplierId: string, costCents: number, excludeId?: string) {
  const sup = await tx.supplier.findUnique({ where: { id: supplierId }, select: { fundingType: true, code: true } });
  if (sup?.fundingType !== "CARD_AUTO_BILLING") return null;
  const mode = sup.code === "mock" ? "TEST" as const : "LIVE" as const;
  const f = await businessFunds(tx, mode, { excludeSupplierOrderId: excludeId, costCents });
  if (!f.ok) throw new FundsWait(f.availableCents, f.reason);
  return { mode, code: sup.code };
}

class StockRaceLost extends Error {
  constructor(public readonly sku: string) { super(`stock for ${sku} was taken by another order`); }
}

/**
 * After a reservation, a variant with no in-stock published supplier left is taken off sale at once, instead of
 * selling units that do not exist until the next sync.
 */
async function markSoldOutVariants(db: PrismaClient, variantIds: string[]) {
  if (variantIds.length === 0) return;
  await db.$executeRaw`
    UPDATE "Variant" v SET "available" = false
    WHERE v."id" IN (${Prisma.join(variantIds)}) AND v."available" = true AND NOT EXISTS (
      SELECT 1 FROM "SupplierVariant" sv JOIN "SupplierListing" sl ON sl."id" = sv."listingId"
      WHERE sv."variantId" = v."id" AND sv."stock" > 0 AND sl."status" = 'PUBLISHED')`;
}

/** Writes an event unless the same event (type and message) is already on the order. Keeps repeated sweeps quiet. */
async function recordOnce(db: OrderDb, orderId: string, type: string, message: string) {
  const existing = await db.orderEvent.findFirst({ where: { orderId, type, message }, select: { id: true } });
  if (!existing) await db.orderEvent.create({ data: { orderId, type, message } });
}

/**
 * Submits one order's lines to suppliers. Idempotent: a SupplierOrder row keyed by
 * `${orderId}:${supplierCode}` is created before the supplier call, so a retry can never
 * create a second supplier order. A failed row is retried with backoff until MAX_SUPPLIER_ATTEMPTS,
 * then flagged (ATTENTION event) and left for the owner.
 */
export async function submitOrderToSuppliers(
  db: PrismaClient,
  orderId: string,
  adapters: Map<string, SupplierAdapter>,
  controls: ControlState,
  opts: SubmitOptions = {},
): Promise<SubmitResult[]> {
  const now = opts.now ?? new Date();
  const order = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { include: { variant: true } } },
  });
  if (!SUBMITTABLE.includes(order.status)) return [{ supplierCode: "-", outcome: "SKIPPED", reason: `order status ${order.status}` }];
  // Never spend supplier money on an order whose payment is being disputed (the owner can still send it by hand).
  if (!opts.manual && order.status !== "SUBMITTED_TO_SUPPLIER") {
    const { hasOpenDispute } = await import("../payments/disputes");
    if (await hasOpenDispute(db, order.id)) return [{ supplierCode: "-", outcome: "SKIPPED", reason: "chargeback open on this order" }];
  }

  // Compliance guard: never send a recalled, blocked or held product to a supplier. Orders not yet submitted are held for the owner.
  if (order.status !== "SUBMITTED_TO_SUPPLIER") {
    const unsafe = await db.product.findMany({
      where: { id: { in: order.items.map((i) => i.productId) }, complianceStatus: { in: ["QUARANTINED", "BLOCKED"] } },
      select: { title: true, complianceStatus: true },
    });
    if (unsafe.length) {
      const msg = `compliance hold: ${unsafe.map((u) => `${u.title} (${u.complianceStatus.toLowerCase()})`).join(", ")}; review before fulfilling or refund the customer`;
      await transitionOrder(db, orderId, "ON_HOLD", { type: "ON_HOLD", message: msg });
      return [{ supplierCode: "-", outcome: "SKIPPED", reason: msg }];
    }
  }

  // Units already given to a supplier order stay with it: once submitted they are never routed again automatically,
  // so a retry or a stock change cannot send them to a second supplier. Only units with no live assignment are routed
  // (new units, units held back by a limit, or units whose supplier order the supplier CANCELLED).
  const assignments = await db.fulfillmentAssignment.findMany({
    where: { orderItem: { orderId } },
    include: { supplierOrder: { select: { status: true } }, supplier: { select: { code: true } } },
  });
  const groups = new Map<string, Group>();
  const add = (code: string, supplierId: string, line: Line) => {
    const g = groups.get(code) ?? { code, supplierId, lines: [], cost: 0, freight: 0 };
    g.lines.push(line);
    g.cost += line.unitCost * line.quantity;
    g.freight += line.unitFreight * line.quantity;
    groups.set(code, g);
  };
  for (const item of order.items) {
    const live = assignments.filter((x) => x.orderItemId === item.id && x.supplierOrder.status !== "CANCELLED");
    for (const x of live) add(x.supplier.code, x.supplierId, { item, externalVariantId: x.externalVariantId, quantity: x.quantity, unitCost: x.unitCostCents, unitFreight: 0, assigned: true });
    const remaining = item.quantity - live.reduce((n, x) => n + x.quantity, 0);
    if (remaining <= 0) continue;
    const choice = await routeVariant(db, item.variantId, remaining);
    if (!choice) {
      const msg = `no in-stock supplier for ${item.variant.sku}`;
      if (order.status === "SUBMITTED_TO_SUPPLIER") {
        // Part of the order is already with suppliers, so it cannot be held. The owner must decide.
        await recordOnce(db, orderId, "ATTENTION", `${msg}; part of this order is already submitted`);
      } else {
        await transitionOrder(db, orderId, "ON_HOLD", { type: "ON_HOLD", message: msg });
      }
      return [{ supplierCode: "-", outcome: "FAILED", reason: `no supplier for ${item.variant.sku}` }];
    }
    add(choice.supplierCode, choice.supplierId, {
      item, externalVariantId: choice.externalVariantId, quantity: remaining,
      unitCost: choice.costCents + choice.shippingCents, unitFreight: choice.shippingCents, assigned: false,
    });
  }

  // A failed row whose supplier no longer wins routing would never be retried, so flag it for the owner once.
  const keys = [...groups.values()].map((g) => `${orderId}:${g.code}`);
  const superseded = await db.supplierOrder.findMany({
    where: { orderId, status: "FAILED", flaggedAt: null, idempotencyKey: { notIn: keys } },
  });
  for (const s of superseded) {
    await db.supplierOrder.update({ where: { id: s.id }, data: { flaggedAt: now } });
    await recordOnce(db, orderId, "ATTENTION", `supplier order ${s.idempotencyKey} failed and routing has moved; review before resubmitting`);
  }

  // Owner automation limits (spend per order, spend per day, orders per hour). Only for automatic, first-time
  // submissions: an order already partly with suppliers, an owner-approved order and an owner's manual
  // submission are not held here. The hard gates below still apply to all of them.
  const anyExisting = await db.supplierOrder.count({ where: { orderId } });
  const funding = await db.automationSettings.findUnique({ where: { id: "singleton" }, select: { fundingMode: true, supplierCardSource: true } });
  // Manual mode: every new order waits for the owner, whatever its cost.
  if (funding?.fundingMode === "MANUAL" && !opts.manual && order.status !== "SUBMITTED_TO_SUPPLIER" && anyExisting === 0 && !(await isApproved(db, orderId))) {
    await holdOrderForApproval(db, orderId, { hold: true, limit: "manual-mode", detail: "manual mode is on: every order waits for your approval" }, now);
    return [{ supplierCode: "-", outcome: "SKIPPED", reason: "held for owner approval: manual mode" }];
  }
  if (!opts.manual && order.status !== "SUBMITTED_TO_SUPPLIER" && anyExisting === 0 && !(await isApproved(db, orderId))) {
    const est = [...groups.values()].reduce((n, g) => n + g.cost, 0);
    const decision = await checkOrderLimits(db, est, now);
    if (decision.hold) {
      await holdOrderForApproval(db, orderId, decision, now);
      return [{ supplierCode: "-", outcome: "SKIPPED", reason: `held for owner approval: ${decision.detail}` }];
    }
  }

  const results: SubmitResult[] = [];
  for (const g of groups.values()) {
    const idempotencyKey = `${orderId}:${g.code}`;
    const existing = await db.supplierOrder.findUnique({ where: { idempotencyKey } });
    const stalePending = existing?.status === "PENDING" && existing.updatedAt < new Date(now.getTime() - STALE_PENDING_MS);
    const retryable = existing && (existing.status === "FAILED" || stalePending);
    if (existing && !retryable) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: "already submitted or in progress" });
      continue;
    }
    if (existing && !opts.manual) {
      if (existing.flaggedAt) {
        results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: `flagged for owner: ${existing.lastError ?? "retries exhausted"}` });
        continue;
      }
      if (existing.nextAttemptAt && existing.nextAttemptAt > now) {
        results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: `retry scheduled after ${existing.nextAttemptAt.toISOString()}` });
        continue;
      }
    }
    const adapter = adapters.get(g.code);

    // Spend gate (shared policy across every supplier and payment method); re-checked under the lock when claiming.
    const gate = await spendDecision(db, controls, g.cost, g.supplierId, now, existing?.id);
    if (!gate.allowed) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: gate.reason });
      await recordOnce(db, orderId, "SUPPLIER_HELD", `${g.code}: ${gate.reason}`);
      // A spending limit holding orders back needs the owner's approval to move; other holds (not authorised yet) are routine.
      if (gate.reason.startsWith("exceeds")) {
        const day = now.toISOString().slice(0, 10);
        await raiseOwnerAlert(db, { kind: "spend.limit", dedupeKey: `spend.limit:${g.code}:${gate.reason}:${day}`, subject: "Spending limit reached: orders are on hold", message: `A ${g.code} order was held because it ${gate.reason}. Held orders wait for you: raise the limit in Settings or approve them. Latest held order id: ${orderId}.` }, now);
      }
      continue;
    }
    if (!adapter) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: "adapter not active" });
      continue;
    }

    // Claim the row before calling the supplier. Only one caller can move it to PENDING, so two workers
    // (or a webhook and a worker) cannot both submit the same supplier order.
    const inProgress = { supplierCode: g.code, outcome: "SKIPPED" as const, reason: "already submitted or in progress" };
    let so: { id: string; attempts: number };
    let cardBilled: { mode: "TEST" | "LIVE"; code: string } | null = null;
    const onStockRace = async (e: StockRaceLost) => {
      // Another order took the last unit between routing and reservation. Hold this order for restock.
      const msg = `no in-stock supplier for ${e.sku} (last unit taken by another order)`;
      const cur = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
      if (canTransition(cur.status, "ON_HOLD")) await transitionOrder(db, orderId, "ON_HOLD", { type: "ON_HOLD", message: msg });
      else await recordOnce(db, orderId, "ATTENTION", msg);
      results.push({ supplierCode: g.code, outcome: "FAILED", reason: `no supplier for ${e.sku}` });
    };
    try {
      // The claim, the spend re-check, the stock reservation and the line assignments commit together.
      const claimed = await db.$transaction(async (tx) => {
        await lockedSpendGate(tx, controls, g.cost, g.supplierId, now, existing?.id);
        cardBilled = await lockedFundsGate(tx, g.supplierId, g.cost, existing?.id);
        if (!existing) {
          const row = await tx.supplierOrder.create({
            data: { orderId, supplierId: g.supplierId, idempotencyKey, status: "PENDING", costCents: g.cost, shippingCents: g.freight },
            select: { id: true, attempts: true },
          });
          await assignLines(tx, row.id, g.supplierId, g.lines);
          return row;
        }
        const retryReset = opts.manual ? { attempts: 0, flaggedAt: null, nextAttemptAt: null } : {};
        const newFreight = g.lines.filter((l) => !l.assigned).reduce((n, l) => n + l.unitFreight * l.quantity, 0);
        const c = await tx.supplierOrder.updateMany({
          where: {
            id: existing.id,
            OR: [{ status: "FAILED" }, { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - STALE_PENDING_MS) } }],
          },
          data: { status: "PENDING", lastError: null, costCents: g.cost, shippingCents: existing.shippingCents + newFreight, ...retryReset },
        });
        if (c.count !== 1) return null;
        await assignLines(tx, existing.id, g.supplierId, g.lines);
        return { id: existing.id, attempts: opts.manual ? 0 : existing.attempts };
      });
      if (!claimed) { results.push(inProgress); continue; }
      so = claimed;
      if (g.lines.some((l) => !l.assigned)) await markSoldOutVariants(db, g.lines.map((l) => l.item.variantId));
    } catch (e) {
      if (e instanceof StockRaceLost) { await onStockRace(e); continue; }
      if (e instanceof FundsWait) {
        const msg = `${g.code}: waiting for business money (${usd(Math.max(0, e.availableCents))} available, ${usd(g.cost)} needed): ${e.why}`;
        results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: msg });
        await recordOnce(db, orderId, "SUPPLIER_HELD", msg);
        await raiseOwnerAlert(db, { kind: "spend.limit", dedupeKey: `funds-wait:${now.toISOString().slice(0, 10)}`, subject: "Orders are waiting for business money", message: `At least one order is waiting for verified business money. It goes out by itself when settled sales arrive or a verified balance covers it. To send orders sooner, connect the bank (read-only) or switch to Funded automatic with an approved float.` }, now);
        continue;
      }
      if (e instanceof SpendRaceLost) {
        results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: e.reason });
        await recordOnce(db, orderId, "SUPPLIER_HELD", `${g.code}: ${e.reason}`);
        continue;
      }
      if ((e as { code?: string }).code !== "P2002") throw e;
      results.push(inProgress);
      continue;
    }
    try {
      const addr = order.shippingAddress as Record<string, string>;
      const res = await adapter.createOrder({
        idempotencyKey,
        orderNumber: order.number,
        shipping: {
          countryCode: addr.country ?? "US",
          province: addr.state ?? "",
          city: addr.city ?? "",
          address: `${addr.line1 ?? ""} ${addr.line2 ?? ""}`.trim(),
          zip: addr.postal_code,
          customerName: addr.name ?? "",
          phone: addr.phone,
        },
        items: g.lines.map((l) => ({ externalVariantId: l.externalVariantId, quantity: l.quantity })),
        shippingMethod: "Standard",
      });
      // The supplier has accepted the order, so record it first. The order move is best effort and never undoes this row.
      await db.$transaction(async (tx) => {
        // For a card-billed order the status change and the booked charge happen under the spending lock, so another
        // worker checking business money never sees this order as neither in flight nor charged.
        if (cardBilled) await lockSpend(tx);
        await tx.supplierOrder.update({
          where: { id: so.id },
          data: {
            status: res.status === "CONFIRMED" ? "CONFIRMED" : "SUBMITTED", externalOrderId: res.externalOrderId, costCents: res.costCents || g.cost, nextAttemptAt: null,
            // Created unpaid: the payment worker (supplier-payments.ts) pays it from the wallet, or the owner does.
            ...(res.paymentRef && adapter.payOrder ? { paymentRef: res.paymentRef, paymentStatus: "UNPAID" as const } : {}),
          },
        });
        // A card-billed supplier charges the card on file for this order: book it now, so the business money
        // available to the next order is already reduced.
        if (cardBilled) {
          await postEntry(tx, { ...supplierPaymentEntry({ mode: cardBilled.mode, supplierOrderId: so.id, supplierCode: cardBilled.code, orderId, costCents: res.costCents || g.cost, shippingCents: g.freight, paidAt: now, paidFrom: cardSourceAccount(funding?.supplierCardSource ?? "BUSINESS_DEBIT") }), source: "supplier:charge", memo: `${cardBilled.code} order charged to the card on file` });
        }
        const current = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
        if (current.status === "SUBMITTED_TO_SUPPLIER" || canTransition(current.status, "SUBMITTED_TO_SUPPLIER")) {
          await transitionOrder(tx, orderId, "SUBMITTED_TO_SUPPLIER", { type: "SUBMITTED", message: `${g.code} order placed` });
        } else {
          await tx.orderEvent.create({ data: { orderId, type: "ATTENTION", message: `${g.code} order placed while the order was ${current.status}; review` } });
        }
      });
      results.push({ supplierCode: g.code, outcome: "SUBMITTED" });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      const attempts = so.attempts + 1;
      const exhausted = attempts >= MAX_SUPPLIER_ATTEMPTS;
      const retryAt = new Date(now.getTime() + retryDelayMs(attempts, SUPPLIER_RETRY_BASE_MS, SUPPLIER_RETRY_CAP_MS));
      await db.$transaction(async (tx) => {
        await tx.supplierOrder.update({
          where: { id: so.id },
          data: {
            status: "FAILED",
            lastError: msg,
            attempts,
            nextAttemptAt: exhausted ? null : retryAt,
            flaggedAt: exhausted ? now : null,
          },
        });
        await tx.orderEvent.create({
          data: exhausted
            ? { orderId, type: "ATTENTION", message: `${g.code}: failed ${attempts} times, last error: ${msg}. Needs owner action.` }
            : { orderId, type: "SUPPLIER_FAILED", message: `${g.code}: ${msg} (attempt ${attempts} of ${MAX_SUPPLIER_ATTEMPTS}; next try after ${retryAt.toISOString()})` },
        });
        await tx.supplierReliability.upsert({
          where: { supplierId: g.supplierId },
          update: { failureCount: { increment: 1 }, score: 0.45 },
          create: { supplierId: g.supplierId, failureCount: 1, score: 0.45 },
        });
      });
      results.push({ supplierCode: g.code, outcome: "FAILED", reason: e instanceof SupplierError && e.retryable ? `retryable: ${msg}` : msg });
    }
  }
  return results;
}

/**
 * Worker sweep. Re-submits orders that have a failed (or interrupted) supplier row whose retry time has come.
 * Exhausted rows are not touched here; they were flagged when the last attempt failed.
 */
export async function retryDueSupplierOrders(db: PrismaClient, adapters: Map<string, SupplierAdapter>, controls: ControlState, now = new Date()) {
  const due = await db.supplierOrder.findMany({
    where: {
      flaggedAt: null,
      OR: [
        { status: "FAILED", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - STALE_PENDING_MS) } },
      ],
    },
    select: { orderId: true },
    take: 100,
  });
  const orderIds = [...new Set(due.map((d) => d.orderId))];
  const out: { orderId: string; results: SubmitResult[] }[] = [];
  for (const orderId of orderIds) out.push({ orderId, results: await submitOrderToSuppliers(db, orderId, adapters, controls, { now }) });
  return out;
}

/**
 * Pulls tracking for every submitted supplier order and stores the supplier's answer on the row.
 * Only data the supplier returned is stored. Suppliers without a verified tracking endpoint throw;
 * those rows are left unchanged and reported.
 */
export async function syncTracking(db: PrismaClient, adapters: Map<string, SupplierAdapter>, now = new Date()) {
  const open = await db.supplierOrder.findMany({
    where: { status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] }, externalOrderId: { not: null } },
    include: { supplier: true },
  });
  const report = { checked: 0, updated: 0, errors: [] as string[] };
  for (const so of open) {
    const adapter = adapters.get(so.supplier.code);
    if (!adapter) continue;
    report.checked++;
    try {
      const t = await adapter.getTracking(so.externalOrderId!);
      if (!t) continue;
      const shipped = t.status === "SHIPPED" || t.status === "DELIVERED";
      await db.$transaction(async (tx) => {
        await tx.supplierOrder.update({
          where: { id: so.id },
          data: {
            trackingNumber: t.trackingNumber ?? so.trackingNumber,
            carrier: t.carrier ?? so.carrier,
            trackingStatus: t.status,
            trackingCheckedAt: now,
            status: shipped ? "SHIPPED" : so.status,
          },
        });
        if (!shipped) return;
        const current = await tx.order.findUniqueOrThrow({ where: { id: so.orderId }, select: { status: true, email: true } });
        // One "shipped" email per supplier shipment, keyed by the shipment, so repeated polls never repeat it.
        if (so.status !== "SHIPPED") await queueShipped(tx, { orderId: so.orderId, supplierOrderId: so.id, email: current.email });
        const notYetShipped = await tx.supplierOrder.count({ where: { orderId: so.orderId, status: { notIn: ["SHIPPED", "CANCELLED"] } } });
        const target: OrderStatus = notYetShipped > 0 ? "PARTIALLY_SHIPPED" : t.status === "DELIVERED" ? "DELIVERED" : "SHIPPED";
        // Tracking can lag behind an owner refund or a later state. Skip any move the state machine refuses.
        if (current.status === target || !canTransition(current.status, target)) return;
        const moved = await transitionOrder(tx, so.orderId, target, { type: "SHIPPED", message: `${so.supplier.code} tracking ${t.trackingNumber ?? "pending"}` });
        if (moved.changed && target === "DELIVERED") await queueDelivered(tx, { orderId: so.orderId, email: current.email });
      });
      report.updated++;
    } catch (e) {
      report.errors.push(`${so.supplier.code}:${so.externalOrderId} ${(e as Error).message}`);
    }
  }
  return report;
}

