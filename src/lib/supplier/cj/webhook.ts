import { createHmac, timingSafeEqual } from "node:crypto";
import { queueShipped } from "../../email/events";
import type { PrismaClient } from "@prisma/client";
import type { CJClient } from "./client";
import { retryDelayMs } from "../../automation/backoff";
import { createCancellationRequest } from "../../returns/cancellation";

/**
 * CJ webhook support.
 * Spec (developers.cjdropshipping.com/en/api/start/webhook.html and api2/api/webhook.html):
 *  - Signature: base64(HMAC-SHA256(rawBody, key = openId)), compared with the `sign` header.
 *    The signing key is openId, not the API key. Use the raw body bytes.
 *  - Must answer 200 within 3 seconds. No retries are sent, so reconciliation polling is still needed.
 *  - Messages carry messageId (may repeat, so dedupe on it), type, messageType, params.
 */

export function signCJBody(rawBody: string, openId: string): string {
  return createHmac("sha256", openId).update(rawBody, "utf8").digest("base64");
}

export function verifyCJSignature(rawBody: string, sign: string | null, openId: string | undefined): boolean {
  if (!sign || !openId) return false;
  const expected = Buffer.from(signCJBody(rawBody, openId));
  const got = Buffer.from(sign);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export interface CJMessage {
  messageId: string;
  type: string;
  messageType?: string;
  openId?: string;
  params?: Record<string, unknown>;
}

export interface CJHandleResult {
  status: "PROCESSED" | "IGNORED" | "DUPLICATE" | "FAILED";
  detail?: string;
}

/** Parses the LOGISTIC trackingStatus stream. logisticsTrackEvents arrives as a JSON string. */
function parseTrackEvents(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") {
    try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  return [];
}

/**
 * Handles one message. Idempotent: the WebhookEvent unique key (source, messageId) means a repeated
 * message returns DUPLICATE without re-applying effects.
 */
export async function handleCJMessage(db: PrismaClient, msg: CJMessage): Promise<CJHandleResult> {
  try {
    await db.webhookEvent.create({
      data: { source: "cj", messageId: msg.messageId, type: msg.type, messageType: msg.messageType, payload: msg as object },
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return { status: "DUPLICATE" };
    throw e;
  }
  try {
    return await applyCJMessage(db, msg);
  } catch (e) {
    await db.webhookEvent.updateMany({
      where: { source: "cj", messageId: msg.messageId },
      data: { status: "FAILED", error: (e as Error).message.slice(0, 500), attempts: 1, nextAttemptAt: new Date(Date.now() + retryDelayMs(1, CJ_RETRY_BASE_MS, CJ_RETRY_CAP_MS)) },
    });
    return { status: "FAILED", detail: (e as Error).message };
  }
}

export const MAX_CJ_ATTEMPTS = 6;
export const CJ_RETRY_BASE_MS = 60_000;
export const CJ_RETRY_CAP_MS = 60 * 60_000;

/**
 * Applies one stored message and marks its WebhookEvent. Throws on failure so the caller can record FAILED.
 * Every effect is idempotent, so re-running after a partial failure is safe.
 */
export async function applyCJMessage(db: PrismaClient, msg: CJMessage): Promise<CJHandleResult> {
  {
    const p = (msg.params ?? {}) as Record<string, unknown>;
    if (msg.type === "LOGISTIC") {
      const cjOrderId = String(p.orderId ?? "");
      const trackingNumber = typeof p.trackingNumber === "string" ? p.trackingNumber : undefined;
      const so = cjOrderId ? await db.supplierOrder.findFirst({ where: { externalOrderId: cjOrderId, supplier: { code: "cj" } } }) : null;
      if (!so) return await markEvent(db, msg.messageId, "IGNORED", "no matching supplier order");
      await db.supplierOrder.update({
        where: { id: so.id },
        data: { trackingNumber: trackingNumber ?? so.trackingNumber, carrier: typeof p.trackingProvider === "string" ? p.trackingProvider : so.carrier },
      });
      const events = parseTrackEvents(p.logisticsTrackEvents);
      await db.orderEvent.create({
        data: { orderId: so.orderId, type: "TRACKING", message: `CJ tracking ${trackingNumber ?? "pending"} status ${String(p.trackingStatus ?? "?")} (${events.length} events)` },
      });
      // Only a tracking number moves the order to SHIPPED. The trackingStatus code map is not yet verified.
      if (trackingNumber) {
        await db.supplierOrder.update({ where: { id: so.id }, data: { status: "SHIPPED" } });
        await db.order.updateMany({ where: { id: so.orderId, status: { in: ["SUBMITTED_TO_SUPPLIER", "PAID", "PARTIALLY_SHIPPED"] } }, data: { status: "SHIPPED" } });
        if (so.status !== "SHIPPED") {
          const o = await db.order.findUnique({ where: { id: so.orderId }, select: { email: true } });
          if (o) await queueShipped(db, { orderId: so.orderId, supplierOrderId: so.id, email: o.email }).catch((e) => console.error("shipped email not queued:", (e as Error).message));
        }
      }
      return await markEvent(db, msg.messageId, "PROCESSED");
    }
    if (msg.type === "ORDER") {
      const cjOrderId = String(p.cjOrderId ?? "");
      const so = cjOrderId ? await db.supplierOrder.findFirst({ where: { externalOrderId: cjOrderId, supplier: { code: "cj" } } }) : null;
      if (so) {
        await db.orderEvent.create({ data: { orderId: so.orderId, type: "SUPPLIER_STATUS", message: `CJ order status ${String(p.orderStatus ?? "?")}` } });
        if (/^cancel+ed$/i.test(String(p.orderStatus ?? "")) && so.status !== "SHIPPED" && so.status !== "CANCELLED") {
          // CJ cancelled an order we placed: stop treating it as live and queue a supplier-side cancellation
          // request so the customer is refunded (automatically only if the owner policy allows it).
          await db.supplierOrder.update({ where: { id: so.id }, data: { status: "CANCELLED", flaggedAt: new Date() } });
          await db.orderEvent.create({ data: { orderId: so.orderId, type: "ATTENTION", message: "CJ cancelled this supplier order; the customer needs a refund or a re-order" } });
          await createCancellationRequest(db, so.orderId, { source: "SUPPLIER", reason: "supplier cancelled the order" });
        }
        if (typeof p.trackNumber === "string" && p.trackNumber) {
          await db.supplierOrder.update({ where: { id: so.id }, data: { trackingNumber: p.trackNumber } });
        }
      }
      return await markEvent(db, msg.messageId, so ? "PROCESSED" : "IGNORED", so ? undefined : "unknown cjOrderId");
    }
    if (msg.type === "STOCK" || msg.type === "PRODUCT" || msg.type === "VARIANT") {
      // Mark affected listings for re-check by the next sync cycle. Never change prices or publish here.
      const pid = typeof p.pid === "string" ? p.pid : undefined;
      if (pid) {
        await db.supplierListing.updateMany({ where: { externalId: pid, supplier: { code: "cj" } }, data: { lastCheckedAt: null } });
      }
      return await markEvent(db, msg.messageId, "PROCESSED");
    }
    return await markEvent(db, msg.messageId, "IGNORED", `unhandled type ${msg.type}`);
  }
}

/**
 * Worker sweep: CJ never redelivers, so a FAILED message would be lost. Re-applies failed messages with
 * exponential backoff until MAX_CJ_ATTEMPTS, after which the row stays FAILED for the owner to see.
 */
export async function reprocessFailedCJEvents(db: PrismaClient, now = new Date()) {
  const due = await db.webhookEvent.findMany({
    where: { source: "cj", status: "FAILED", attempts: { lt: MAX_CJ_ATTEMPTS }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    orderBy: { receivedAt: "asc" },
    take: 50,
  });
  const report = { attempted: 0, processed: 0, failed: 0, exhausted: await db.webhookEvent.count({ where: { source: "cj", status: "FAILED", attempts: { gte: MAX_CJ_ATTEMPTS } } }) };
  for (const row of due) {
    const claim = await db.webhookEvent.updateMany({ where: { id: row.id, status: "FAILED", attempts: row.attempts }, data: { status: "PROCESSING", attempts: { increment: 1 }, lockedUntil: new Date(now.getTime() + 60_000) } });
    if (claim.count !== 1) continue;
    report.attempted++;
    try {
      await applyCJMessage(db, row.payload as unknown as CJMessage);
      report.processed++;
    } catch (e) {
      report.failed++;
      await db.webhookEvent.update({ where: { id: row.id }, data: { status: "FAILED", error: (e as Error).message.slice(0, 500), lockedUntil: null, nextAttemptAt: new Date(now.getTime() + retryDelayMs(row.attempts + 1, CJ_RETRY_BASE_MS, CJ_RETRY_CAP_MS)) } });
    }
  }
  return report;
}

async function markEvent(db: PrismaClient, messageId: string, status: "PROCESSED" | "IGNORED", error?: string): Promise<CJHandleResult> {
  await db.webhookEvent.updateMany({ where: { source: "cj", messageId }, data: { status, error: error ?? null, processedAt: new Date() } });
  return { status: status === "PROCESSED" ? "PROCESSED" : "IGNORED", detail: error };
}

/**
 * Registers callback URLs for the required topics: product, stock, order, logistics.
 * Endpoint: POST /webhook/set with CJ-Access-Token. Localhost is rejected by CJ.
 */
export async function registerCJWebhooks(client: CJClient, callbackUrl: string, topics: string[] = ["product", "stock", "order", "logistics"]) {
  if (!callbackUrl.startsWith("https://") || /localhost|127\.0\.0\.1/.test(callbackUrl)) {
    throw new Error("CJ requires a public HTTPS callback URL");
  }
  const body: Record<string, { type: "ENABLE" | "CANCEL"; callbackUrls: string[] }> = {};
  for (const t of topics) body[t] = { type: "ENABLE", callbackUrls: [callbackUrl] };
  const res = await client.post<boolean>("/webhook/set", body);
  return res.data === true;
}
