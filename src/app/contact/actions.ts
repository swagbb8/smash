"use server";

import { headers } from "next/headers";
import { db } from "@/lib/db";
import { clientIp } from "@/lib/security/request";
import { submitContact } from "@/lib/support/tickets";

export type ContactState = { status: "idle" } | { status: "sent"; number: string | null } | { status: "error"; message: string };

export async function contactAction(_prev: ContactState, formData: FormData): Promise<ContactState> {
  const r = await submitContact(db, {
    name: formData.get("name"), email: formData.get("email"), subject: formData.get("subject"), message: formData.get("message"),
    orderNumber: formData.get("orderNumber"), website: formData.get("website"), ip: clientIp(await headers()),
  });
  if (!r.ok) return { status: "error", message: r.error };
  return { status: "sent", number: r.number };
}
