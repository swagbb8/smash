"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { createCoupon, setCouponActive } from "@/lib/promotions/admin";
import { validateCouponDraft } from "@/lib/promotions/validate";

export async function createCouponAction(formData: FormData) {
  await requireAdmin();
  const checked = validateCouponDraft({
    code: formData.get("code"),
    type: formData.get("type"),
    value: formData.get("value"),
    expiresOn: formData.get("expiresOn"),
    minSpend: formData.get("minSpend"),
  });
  if (!checked.ok) redirect(`/admin/coupons?error=${encodeURIComponent(checked.error)}`);
  const r = await createCoupon(db, checked.value);
  if (!r.ok) redirect(`/admin/coupons?error=${encodeURIComponent(r.error)}`);
  await db.auditLog.create({ data: { actor: "owner", action: "coupon.create", detail: { id: r.id, code: checked.value.code } } });
  revalidatePath("/admin/coupons");
  redirect(`/admin/coupons?msg=${encodeURIComponent(`Created ${checked.value.code}`)}`);
}

export async function toggleCouponAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("couponId") ?? "");
  const active = formData.get("active") === "true";
  const existing = await db.coupon.findUnique({ where: { id }, select: { id: true } });
  if (!existing) redirect(`/admin/coupons?error=${encodeURIComponent("Coupon not found")}`);
  const c = await setCouponActive(db, id, active);
  await db.auditLog.create({ data: { actor: "owner", action: "coupon.toggle", detail: { id, code: c.code, active } } });
  revalidatePath("/admin/coupons");
  redirect(`/admin/coupons?msg=${encodeURIComponent(`${c.code} ${active ? "enabled" : "disabled"}`)}`);
}
