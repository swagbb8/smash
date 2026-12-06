"use server";

import { headers } from "next/headers";
import { db } from "@/lib/db";
import { clientIp } from "@/lib/security/request";
import { lookupOrder, type TrackedOrder } from "@/lib/track/lookup";

export type TrackState =
  | { status: "idle" }
  | { status: "invalid" }
  | { status: "not-found" }
  | { status: "throttled" }
  | { status: "found"; order: TrackedOrder };

/** The order number and email travel in the POST body, not the URL, so they stay out of logs and history. */
export async function trackOrderAction(_prev: TrackState, formData: FormData): Promise<TrackState> {
  const r = await lookupOrder(db, {
    number: String(formData.get("number") ?? ""),
    email: String(formData.get("email") ?? ""),
    ip: clientIp(await headers()),
  });
  if (r.ok) return { status: "found", order: r.order };
  return { status: r.reason === "not-found" ? "not-found" : r.reason === "throttled" ? "throttled" : "invalid" };
}
