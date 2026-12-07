"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { setReviewPublished } from "@/lib/reviews/service";

/** Hides or shows one review. Hidden reviews stay in the database and leave every average and list. */
export async function setReviewVisibilityAction(formData: FormData) {
  await requireAdmin();
  const reviewId = String(formData.get("reviewId") ?? "");
  const published = formData.get("published") === "true";
  const existing = await db.review.findUnique({ where: { id: reviewId }, select: { id: true } });
  if (!existing) redirect(`/admin/reviews?msg=${encodeURIComponent("Review not found")}`);
  const r = await setReviewPublished(db, reviewId, published);
  await db.auditLog.create({ data: { actor: "owner", action: "review.visibility", detail: { reviewId, published } } });
  revalidatePath(`/product/${r.product.slug}`);
  revalidatePath("/admin/reviews");
  redirect(`/admin/reviews?msg=${encodeURIComponent(published ? "Review shown" : "Review hidden")}`);
}
