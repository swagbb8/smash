"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { addExpense, deleteExpense, parseExpenseForm } from "@/lib/finance/expenses";

export async function addExpenseAction(formData: FormData) {
  await requireAdmin();
  const parsed = parseExpenseForm({
    category: String(formData.get("category") ?? ""),
    amount: String(formData.get("amount") ?? ""),
    date: String(formData.get("date") ?? ""),
    note: String(formData.get("note") ?? ""),
    recurring: formData.get("recurring") === "on",
  });
  if (!parsed.ok) redirect(`/admin/finance?msg=${encodeURIComponent(parsed.errors.join("; "))}`);
  await addExpense(db, parsed.value);
  await db.auditLog.create({ data: { actor: "owner", action: "expense.add", detail: { category: parsed.value.category, amountCents: parsed.value.amountCents, date: parsed.value.date, recurring: parsed.value.recurring } } });
  revalidatePath("/admin/finance");
  redirect(`/admin/finance?msg=${encodeURIComponent("Expense saved")}`);
}

export async function deleteExpenseAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  await deleteExpense(db, id);
  await db.auditLog.create({ data: { actor: "owner", action: "expense.delete", detail: { id } } });
  revalidatePath("/admin/finance");
  redirect(`/admin/finance?msg=${encodeURIComponent("Expense deleted")}`);
}
