import type { PrismaClient } from "@prisma/client";

export const EXPENSE_CATEGORIES = ["ADVERTISING", "SOFTWARE", "HOSTING", "PACKAGING", "PROFESSIONAL", "OTHER"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface ExpenseInput {
  category: ExpenseCategory;
  amountCents: number;
  date: string; // YYYY-MM-DD, UTC
  note: string;
  recurring: boolean;
}

export type ExpenseParse = { ok: true; value: ExpenseInput } | { ok: false; errors: string[] };

const MAX_AMOUNT_CENTS = 100_000_000; // $1,000,000

/** Validates a form submission. Amount is entered in dollars and stored as whole cents. */
export function parseExpenseForm(raw: { category?: string; amount?: string; date?: string; note?: string; recurring?: boolean }): ExpenseParse {
  const errors: string[] = [];
  const category = (raw.category ?? "") as ExpenseCategory;
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(category)) errors.push("Choose a category");

  let amountCents = 0;
  const amountText = (raw.amount ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amountText)) {
    errors.push("Amount must be a dollar figure such as 12.50");
  } else {
    amountCents = Math.round(Number(amountText) * 100);
    if (amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) errors.push("Amount must be more than $0 and at most $1,000,000");
  }

  const date = (raw.date ?? "").trim();
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (!isDate) errors.push("Date must be a real calendar date");

  const note = (raw.note ?? "").trim();
  if (note.length > 200) errors.push("Note must be 200 characters or fewer");

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { category, amountCents, date, note, recurring: raw.recurring === true } };
}

export async function addExpense(db: PrismaClient, input: ExpenseInput) {
  return db.expense.create({
    data: {
      category: input.category,
      amountCents: input.amountCents,
      date: new Date(`${input.date}T00:00:00.000Z`),
      note: input.note,
      recurring: input.recurring,
    },
  });
}

export async function deleteExpense(db: PrismaClient, id: string) {
  await db.expense.delete({ where: { id } });
}

export async function listExpenses(db: PrismaClient, limit = 200) {
  return db.expense.findMany({ orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: limit });
}
