import { describe, expect, it } from "vitest";
import { choose, clampBudget, PROJECTS, type Candidate } from "../build/projects";

const t = PROJECTS.find((p) => p.key === "home-gym")!;
const c = (id: string, price: number): Candidate => ({ productId: id, slug: id, title: id, image: "https://x/y.jpg", variantId: `v${id}`, priceCents: price });
function pools(over: Record<string, Candidate[]> = {}) {
  const m = new Map<string, Candidate[]>();
  for (const s of t.slots) m.set(s.role, over[s.role] ?? [c(`${s.role}-best`, 6_000), c(`${s.role}-mid`, 3_000), c(`${s.role}-cheap`, 1_500)]);
  return m;
}

describe("Build Mode selection", () => {
  it("fills required slots first, stays within budget, and uses leftover money for better picks", () => {
    const r = choose(t, 30_000, pools());
    expect(r.missing).toEqual([]);
    expect(r.itemsCents).toBeLessThanOrEqual(30_000);
    expect(r.slots.filter((s) => s.required).every((s) => s.pick)).toBe(true);
    expect(r.slots.find((s) => s.role === "Weights")!.pick!.productId).toBe("Weights-best");
  });

  it("on a tight budget keeps the required items, drops optional ones, and says when an item is above its share", () => {
    const r = choose(t, 5_000, pools());
    expect(r.slots.filter((s) => s.required).every((s) => s.pick)).toBe(true);
    expect(r.slots.filter((s) => !s.required && s.pick)).toHaveLength(0);
    expect(r.slots.some((s) => s.overBudget)).toBe(true); // shows the difference instead of hiding it
  });

  it("keeps the customer's swap and never uses one product twice", () => {
    const r = choose(t, 30_000, pools(), { Mat: "Mat-cheap" });
    const mat = r.slots.find((s) => s.role === "Mat")!;
    expect(mat).toMatchObject({ swapped: true });
    expect(mat.pick!.productId).toBe("Mat-cheap");
    const ids = r.slots.flatMap((s) => (s.pick ? [s.pick.productId] : []));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reports a required slot with no product instead of inventing one", () => {
    const r = choose(t, 30_000, pools({ Weights: [] }));
    expect(r.missing).toEqual(["Weights"]);
    expect(r.slots.find((s) => s.role === "Weights")!.pick).toBeNull();
  });

  it("keeps budgets in a sensible range", () => {
    expect(clampBudget(t, 10)).toBe(t.minBudgetCents);
    expect(clampBudget(t, NaN)).toBe(t.defaultBudgetCents);
    expect(clampBudget(t, 99_999_999)).toBe(500_000);
  });
});

import { evaluateNeverSell } from "../compliance/never-sell";
describe("safety rules found by sampling the live catalogue", () => {
  it("blocks adult products and holds over-the-counter drugs, without catching ordinary items", () => {
    const ids = (title: string) => evaluateNeverSell({ title }).map((m) => m.ruleId ?? (m as { id?: string }).id);
    expect(JSON.stringify(evaluateNeverSell({ title: "Female Vibrating Toys Realistic Penises" }))).toContain("adult-products");
    expect(JSON.stringify(evaluateNeverSell({ title: "EELHOE Eye Drops Relieve Redness And Blurred Eyes" }))).toContain("otc-drugs");
    expect(JSON.stringify(evaluateNeverSell({ title: "Vibration Plate Exercise Machine" }))).not.toContain("adult-products");
    expect(JSON.stringify(evaluateNeverSell({ title: "Strap On Backpack Rain Cover" }))).not.toContain("adult-products");
    expect(JSON.stringify(evaluateNeverSell({ title: "Drop Leaf Dining Table" }))).not.toContain("otc-drugs");
    void ids;
  });
});
