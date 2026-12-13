"use server";
import { refreshStoredIntegrations } from "@/lib/ops/stored-config";

import { headers } from "next/headers";
import { db } from "@/lib/db";
import { clientIp } from "@/lib/security/request";
import { lookupOrder, type TrackedOrder } from "@/lib/track/lookup";
import { verifyOrderAccess } from "@/lib/track/verify";
import { createCancellationRequest, processCancellation } from "@/lib/returns/cancellation";
import { requestReturn } from "@/lib/returns/rma";
import { getSupportPolicy } from "@/lib/support/policy";
import { getActiveAdapters } from "@/lib/runtime";
import { getStripe, stripeMode } from "@/lib/payments/stripe";

export type TrackState =
  | { status: "idle" }
  | { status: "invalid" }
  | { status: "not-found" }
  | { status: "throttled" }
  | { status: "found"; order: TrackedOrder; email: string };

/** The order number and email travel in the POST body, not the URL, so they stay out of logs and history. */
export async function trackOrderAction(_prev: TrackState, formData: FormData): Promise<TrackState> {
  const r = await lookupOrder(db, {
    number: String(formData.get("number") ?? ""),
    email: String(formData.get("email") ?? ""),
    ip: clientIp(await headers()),
  });
  if (r.ok) return { status: "found", order: r.order, email: String(formData.get("email") ?? "") };
  return { status: r.reason === "not-found" ? "not-found" : r.reason === "throttled" ? "throttled" : "invalid" };
}

export type ActionState = { ok: boolean; message: string } | null;

/** Cancel before shipment. Needs the order number AND email again; nothing here trusts the page that rendered the form. */
export async function requestCancellationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const v = await verifyOrderAccess(db, { number: String(formData.get("number") ?? ""), email: String(formData.get("email") ?? ""), ip: clientIp(await headers()) });
  if (!v.ok) return { ok: false, message: "We could not verify that order. Look it up again." };
  const r = await createCancellationRequest(db, v.orderId, { source: "CUSTOMER", reason: String(formData.get("reason") ?? "") });
  if (!r.ok) return { ok: false, message: r.error };
  const policy = await getSupportPolicy(db);
  if (policy.autoCancelBeforeShipment && !r.existing) {
    // Carried out right away; if a supplier cannot be cancelled by API the request is flagged for the owner instead.
    await refreshStoredIntegrations();
    await processCancellation(db, r.id, { adapters: await getActiveAdapters(), mode: stripeMode(), gateway: () => getStripe({ allowLive: process.env.ALLOW_LIVE_STRIPE === "true" }) as never });
  }
  return { ok: true, message: "Your cancellation request is in. Look up your order again to see where it stands." };
}

export async function requestReturnAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const v = await verifyOrderAccess(db, { number: String(formData.get("number") ?? ""), email: String(formData.get("email") ?? ""), ip: clientIp(await headers()) });
  if (!v.ok) return { ok: false, message: "We could not verify that order. Look it up again." };
  const items = formData.getAll("item").map(String).map((id) => ({ orderItemId: id, quantity: Math.floor(Number(formData.get(`qty_${id}`) ?? 1)) }));
  const r = await requestReturn(db, {
    orderId: v.orderId,
    items,
    reasonCode: String(formData.get("reason") ?? ""),
    details: String(formData.get("details") ?? ""),
    preferred: String(formData.get("preferred") ?? "REFUND"),
    photoUrls: String(formData.get("photos") ?? "").split(/\s+/).filter(Boolean),
  });
  if (!r.ok) return { ok: false, message: r.error };
  return { ok: true, message: `Return ${r.number} requested. We will review it and update this page. Look up your order again to see its status.` };
}
