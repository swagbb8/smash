import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { issueRefund, RefundError, type RefundGateway } from "../payments/refunds";
import { getSupportPolicy, type SupportPolicyValue } from "../support/policy";

export const RETURN_REASONS: Record<string, string> = {
  DAMAGED: "Arrived damaged",
  DEFECTIVE: "Does not work",
  WRONG_ITEM: "Wrong item sent",
  NOT_AS_DESCRIBED: "Not as described",
  NO_LONGER_NEEDED: "No longer needed",
  OTHER: "Other",
};
/** Reasons where the store (or its supplier) made the mistake: no restocking fee when the policy waives it. */
export const OUR_FAULT_REASONS = ["DAMAGED", "DEFECTIVE", "WRONG_ITEM", "NOT_AS_DESCRIBED"];
export const RETURNABLE_ORDER_STATUSES = ["SHIPPED", "DELIVERED", "PARTIALLY_REFUNDED"];
export const OPEN_RETURN_STATUSES = ["REQUESTED", "APPROVED", "RECEIVED", "REFUNDING"];

export const RETURN_STATUS_TEXT: Record<string, string> = {
  REQUESTED: "Waiting for approval",
  APPROVED: "Approved: send the item back",
  DENIED: "Not approved",
  RECEIVED: "Item received",
  REFUNDING: "Refund in progress",
  REFUNDED: "Refunded",
  REPLACEMENT_SENT: "Replacement on its way",
  CLOSED: "Closed",
};

export function newRmaNumber(): string {
  const d = new Date();
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `RMA-${stamp}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

/** Customer photos are links only: nothing is uploaded or fetched by the store. HTTPS, no credentials, at most 3. */
export function validatePhotoUrls(raw: string[]): { ok: true; urls: string[] } | { ok: false; error: string } {
  const urls = raw.map((u) => u.trim()).filter(Boolean);
  if (urls.length > 3) return { ok: false, error: "Add at most 3 photo links." };
  for (const u of urls) {
    let parsed: URL;
    try { parsed = new URL(u); } catch { return { ok: false, error: "Photo links must be full web addresses." }; }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || u.length > 500) return { ok: false, error: "Photo links must be https:// addresses." };
  }
  return { ok: true, urls };
}

export interface ReturnMoneyInput {
  lines: { unitPriceCents: number; quantity: number }[];
  orderSubtotalCents: number;
  orderDiscountCents: number;
  orderTaxCents: number;
  orderTotalCents: number;
  orderRefundedCents: number;
  restockingFeeBps: number;
  waiveFee: boolean;
  /** Owner override of the fee in cents; wins over the policy percentage. */
  feeOverrideCents?: number | null;
}
export interface ReturnMoney { goodsCents: number; discountShareCents: number; taxShareCents: number; feeCents: number; refundCents: number }

/**
 * Refund for returned goods: price paid after the order discount's share, plus the tax on those goods,
 * minus the restocking fee. Never more than what is still unrefunded on the order, never negative.
 * Shipping is not refunded here; the owner can add a separate manual refund for it.
 */
export function computeReturnRefund(i: ReturnMoneyInput): ReturnMoney {
  const goods = i.lines.reduce((n, l) => n + l.unitPriceCents * l.quantity, 0);
  const discountShare = i.orderSubtotalCents > 0 ? Math.round((i.orderDiscountCents * goods) / i.orderSubtotalCents) : 0;
  const net = Math.max(0, goods - discountShare);
  const netBase = i.orderSubtotalCents - i.orderDiscountCents;
  const taxShare = netBase > 0 ? Math.round((i.orderTaxCents * net) / netBase) : 0;
  let fee = i.feeOverrideCents != null ? i.feeOverrideCents : i.waiveFee ? 0 : Math.round((net * i.restockingFeeBps) / 10_000);
  fee = Math.min(Math.max(0, fee), net);
  const remaining = Math.max(0, i.orderTotalCents - i.orderRefundedCents);
  const refund = Math.min(Math.max(0, net + taxShare - fee), remaining);
  return { goodsCents: goods, discountShareCents: discountShare, taxShareCents: taxShare, feeCents: fee, refundCents: refund };
}

export interface ReturnRequestInput {
  orderId: string;
  items: { orderItemId: string; quantity: number }[];
  reasonCode: string;
  details?: string;
  preferred?: string;
  photoUrls?: string[];
}

export async function requestReturn(db: PrismaClient, input: ReturnRequestInput, now = new Date()): Promise<{ ok: true; id: string; number: string } | { ok: false; error: string }> {
  if (!(input.reasonCode in RETURN_REASONS)) return { ok: false, error: "Choose a reason for the return." };
  const preferred = input.preferred === "REPLACEMENT" ? "REPLACEMENT" : "REFUND";
  const photos = validatePhotoUrls(input.photoUrls ?? []);
  if (!photos.ok) return photos;
  const wanted = input.items.filter((i) => Number.isInteger(i.quantity) && i.quantity > 0);
  if (wanted.length === 0) return { ok: false, error: "Choose at least one item to return." };
  const order = await db.order.findUnique({ where: { id: input.orderId }, include: { items: true } });
  if (!order) return { ok: false, error: "Order not found." };
  if (!RETURNABLE_ORDER_STATUSES.includes(order.status)) return { ok: false, error: "Returns can be requested once an order has shipped." };
  const policy = await getSupportPolicy(db);
  const deadline = new Date(order.createdAt.getTime() + policy.returnWindowDays * 86_400_000);
  if (now > deadline) return { ok: false, error: `The ${policy.returnWindowDays}-day return window for this order has closed. Please contact support.` };
  const prior = await db.returnItem.findMany({ where: { return: { orderId: order.id, status: { notIn: ["DENIED", "CLOSED"] } } }, select: { orderItemId: true, quantity: true } });
  const taken = new Map<string, number>();
  for (const p of prior) taken.set(p.orderItemId, (taken.get(p.orderItemId) ?? 0) + p.quantity);
  const merged = new Map<string, number>();
  for (const w of wanted) merged.set(w.orderItemId, (merged.get(w.orderItemId) ?? 0) + w.quantity);
  for (const [itemId, qty] of merged) {
    const it = order.items.find((x) => x.id === itemId);
    if (!it) return { ok: false, error: "One of the chosen items is not on this order." };
    if (qty + (taken.get(itemId) ?? 0) > it.quantity) return { ok: false, error: "You already have a return open for some of that quantity." };
  }
  const row = await db.returnRequest.create({
    data: {
      number: newRmaNumber(), orderId: order.id, reasonCode: input.reasonCode, details: (input.details ?? "").trim().slice(0, 2000),
      preferred, photoUrls: photos.urls,
      items: { create: [...merged].map(([orderItemId, quantity]) => ({ orderItemId, quantity })) },
    },
  });
  await db.orderEvent.create({ data: { orderId: order.id, type: "RETURN_REQUESTED", message: `return ${row.number} requested: ${RETURN_REASONS[input.reasonCode]}` } });
  return { ok: true, id: row.id, number: row.number };
}

async function moneyFor(db: PrismaClient, returnId: string, policy: SupportPolicyValue, feeOverrideCents?: number | null) {
  const r = await db.returnRequest.findUniqueOrThrow({ where: { id: returnId }, include: { items: true, order: { include: { items: true } } } });
  const lines = r.items.map((ri) => {
    const oi = r.order.items.find((x) => x.id === ri.orderItemId);
    return { unitPriceCents: oi?.unitPriceCents ?? 0, quantity: ri.quantity };
  });
  const money = computeReturnRefund({
    lines, orderSubtotalCents: r.order.subtotalCents, orderDiscountCents: r.order.discountCents, orderTaxCents: r.order.taxCents,
    orderTotalCents: r.order.totalCents, orderRefundedCents: r.order.refundedCents,
    restockingFeeBps: policy.restockingFeeBps, waiveFee: policy.waiveRestockingWhenOurFault && OUR_FAULT_REASONS.includes(r.reasonCode), feeOverrideCents,
  });
  return { r, money };
}

/** Builds the instructions the customer sees: RMA number, address, who pays shipping, and the owner's own text. */
export function buildLabelInstructions(rma: string, policy: SupportPolicyValue): string {
  const lines = [
    `Return authorisation ${rma}. Write this number on the outside of the package or include it inside.`,
    policy.returnAddress ? `Send the item to: ${policy.returnAddress}` : "A return address will be sent to you by email.",
    policy.returnShippingPaidBy === "STORE" ? "We cover return shipping; a prepaid label will be sent to you." : "Return shipping is at your cost. Use a tracked service and keep the receipt.",
  ];
  if (policy.returnInstructions) lines.push(policy.returnInstructions);
  return lines.join("\n");
}

export async function approveReturn(db: PrismaClient, id: string, opts: { note?: string; feeOverrideCents?: number | null } = {}): Promise<boolean> {
  const policy = await getSupportPolicy(db);
  const { r, money } = await moneyFor(db, id, policy, opts.feeOverrideCents);
  const n = await db.returnRequest.updateMany({
    where: { id, status: "REQUESTED" },
    data: { status: "APPROVED", approvedAt: new Date(), adminNote: opts.note ?? null, restockingFeeCents: money.feeCents, labelInstructions: buildLabelInstructions(r.number, policy) },
  });
  if (n.count === 1) {
    await db.orderEvent.create({ data: { orderId: r.orderId, type: "RETURN_APPROVED", message: `return ${r.number} approved` } });
    const { email } = await db.order.findUniqueOrThrow({ where: { id: r.orderId }, select: { email: true } });
    const { queueReturnInstructions } = await import("../email/events");
    await queueReturnInstructions(db, { orderId: r.orderId, returnKey: r.number, email, steps: buildLabelInstructions(r.number, policy).split("\n"), address: policy.returnAddress || undefined });
  }
  return n.count === 1;
}

export async function denyReturn(db: PrismaClient, id: string, reason: string): Promise<boolean> {
  const r = await db.returnRequest.findUniqueOrThrow({ where: { id }, select: { orderId: true, number: true } });
  const n = await db.returnRequest.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "DENIED", denyReason: reason.slice(0, 500), resolvedAt: new Date() } });
  if (n.count === 1) await db.orderEvent.create({ data: { orderId: r.orderId, type: "RETURN_DENIED", message: `return ${r.number} not approved` } });
  return n.count === 1;
}

export async function markReturnReceived(db: PrismaClient, id: string, condition: string): Promise<boolean> {
  const r = await db.returnRequest.findUniqueOrThrow({ where: { id }, select: { orderId: true, number: true } });
  const n = await db.returnRequest.updateMany({ where: { id, status: "APPROVED" }, data: { status: "RECEIVED", receivedAt: new Date(), receivedCondition: condition.slice(0, 300) } });
  if (n.count === 1) await db.orderEvent.create({ data: { orderId: r.orderId, type: "RETURN_RECEIVED", message: `return ${r.number} received` } });
  return n.count === 1;
}

/** Refunds a received return. The RECEIVED -> REFUNDING claim stops a double click from refunding twice. */
export async function refundReturn(
  db: PrismaClient,
  id: string,
  deps: { mode: "test" | "live" | "none"; gateway: () => RefundGateway; feeOverrideCents?: number | null },
): Promise<{ ok: true; refundCents: number } | { ok: false; error: string }> {
  const claim = await db.returnRequest.updateMany({ where: { id, status: "RECEIVED" }, data: { status: "REFUNDING" } });
  if (claim.count !== 1) return { ok: false, error: "This return is not waiting for a refund." };
  try {
    const policy = await getSupportPolicy(db);
    const fee = deps.feeOverrideCents ?? undefined;
    const stored = await db.returnRequest.findUniqueOrThrow({ where: { id }, select: { restockingFeeCents: true } });
    const { r, money } = await moneyFor(db, id, policy, fee !== undefined ? fee : stored.restockingFeeCents);
    if (money.refundCents <= 0) throw new RefundError("nothing left to refund on this order");
    const res = await issueRefund(db, { orderId: r.orderId, amountCents: money.refundCents, reason: `return ${r.number}`, mode: deps.mode, gateway: deps.gateway, source: "RETURN", sourceId: id });
    await db.returnRequest.update({ where: { id }, data: { status: "REFUNDED", resolution: "REFUND", refundCents: money.refundCents, restockingFeeCents: money.feeCents, refundId: res.refundId, resolvedAt: new Date() } });
    return { ok: true, refundCents: money.refundCents };
  } catch (e) {
    await db.returnRequest.updateMany({ where: { id, status: "REFUNDING" }, data: { status: "RECEIVED" } });
    return { ok: false, error: e instanceof RefundError ? e.message : "The refund could not be started." };
  }
}

/** Replacement instead of money. No supplier order is placed automatically: the owner places it (and it costs money). */
export async function sendReplacement(db: PrismaClient, id: string, note: string): Promise<boolean> {
  const r = await db.returnRequest.findUniqueOrThrow({ where: { id }, select: { orderId: true, number: true } });
  const n = await db.returnRequest.updateMany({ where: { id, status: "RECEIVED" }, data: { status: "REPLACEMENT_SENT", resolution: "REPLACEMENT", adminNote: note.slice(0, 500), resolvedAt: new Date() } });
  if (n.count === 1) await db.orderEvent.create({ data: { orderId: r.orderId, type: "ATTENTION", message: `return ${r.number}: replacement approved; place the replacement order with the supplier by hand` } });
  return n.count === 1;
}

export async function customerReturnView(db: PrismaClient, orderId: string) {
  const rows = await db.returnRequest.findMany({ where: { orderId }, orderBy: { createdAt: "desc" }, take: 10 });
  return rows.map((r) => ({
    number: r.number,
    statusText: RETURN_STATUS_TEXT[r.status] ?? r.status.toLowerCase(),
    status: r.status,
    instructions: r.status === "APPROVED" ? r.labelInstructions : null,
    denyReason: r.status === "DENIED" ? r.denyReason : null,
    refundCents: r.status === "REFUNDED" ? r.refundCents : 0,
  }));
}
