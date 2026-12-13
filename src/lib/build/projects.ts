import { Prisma, type PrismaClient } from "@prisma/client";
import { sellableProductSql } from "../storefront/visibility";
import { prepareCheckout } from "../payments/checkout";

/**
 * SMASH Build Mode: a whole project for a budget, filled from the live catalogue by plain rules (no AI):
 *  1. Each slot gets a share of the budget by weight. Required slots are filled first.
 *  2. A slot takes its best-ranked match (real supplier first, then popularity) that fits its share, or the cheapest
 *     match if nothing fits (marked over budget).
 *  3. Optional slots are added while the remaining budget allows.
 *  4. Money left over upgrades slots to their best match that still fits.
 * Swaps the customer chooses are kept. Shipping comes from the same calculation checkout uses. Nothing is invented:
 * a slot with no matching product says so.
 */
export interface ProjectSlot { role: string; phrases: string[]; exclude?: string[]; weight: number; required: boolean }
export interface ProjectTemplate { key: string; title: string; pitch: string; departments: string[]; defaultBudgetCents: number; minBudgetCents: number; slots: ProjectSlot[] }

export const PROJECTS: ProjectTemplate[] = [
  { key: "gaming-setup", title: "Gaming setup", pitch: "Everything around the screen: hands, ears, light.", departments: ["electronics", "home"], defaultBudgetCents: 50_000, minBudgetCents: 8_000, slots: [
    { role: "Headset", phrases: ["gaming headset", "headset"], exclude: ["holder", "stand", "case"], weight: 22, required: true },
    { role: "Keyboard", phrases: ["mechanical keyboard", "gaming keyboard", "keyboard"], exclude: ["case", "cover", "stand", "piano"], weight: 18, required: true },
    { role: "Mouse", phrases: ["gaming mouse", "wireless mouse", "mouse"], exclude: ["pad", "trap", "toy", "bungee"], weight: 14, required: true },
    { role: "Mouse pad", phrases: ["mouse pad", "desk mat", "mousepad"], weight: 6, required: true },
    { role: "Controller", phrases: ["game controller", "gamepad", "controller"], exclude: ["holder", "charger", "skin", "case"], weight: 16, required: false },
    { role: "Light", phrases: ["led strip", "light bar", "rgb light", "ambient light"], weight: 8, required: false },
    { role: "Headset stand", phrases: ["headset stand", "headphone stand", "headphone holder"], weight: 5, required: false },
    { role: "Cooling", phrases: ["cooling pad", "laptop cooler", "phone cooler"], weight: 6, required: false },
  ] },
  { key: "fishing-kit", title: "Fishing kit", pitch: "Rod to tackle box, ready for the water.", departments: ["outdoors", "tools", "home", "fitness-equipment"], defaultBudgetCents: 15_000, minBudgetCents: 4_000, slots: [
    { role: "Rod", phrases: ["fishing rod", "spinning rod", "telescopic rod"], exclude: ["holder", "rack", "bag", "bracket", "stand", "clip", "tip", "guide"], weight: 30, required: true },
    { role: "Reel", phrases: ["fishing reel", "spinning reel", "baitcasting reel"], weight: 25, required: true },
    { role: "Lures", phrases: ["fishing lure", "lures", "bait"], exclude: ["box"], weight: 12, required: true },
    { role: "Tackle box", phrases: ["tackle box", "fishing box", "tackle bag"], weight: 12, required: true },
    { role: "Line", phrases: ["fishing line", "braided line", "fluorocarbon"], weight: 8, required: false },
    { role: "Pliers", phrases: ["fishing pliers", "lip grip", "fish gripper"], weight: 6, required: false },
    { role: "Net", phrases: ["landing net", "fishing net"], weight: 7, required: false },
  ] },
  { key: "puppy-starter", title: "Puppy starter kit", pitch: "Day one with a new dog, covered.", departments: ["pet-supplies"], defaultBudgetCents: 12_000, minBudgetCents: 3_000, slots: [
    { role: "Bed", phrases: ["dog bed", "pet bed", "dog mat"], weight: 25, required: true },
    { role: "Harness or collar", phrases: ["dog harness", "dog collar", "harness"], exclude: ["cat"], weight: 14, required: true },
    { role: "Leash", phrases: ["dog leash", "leash", "lead"], exclude: ["cat"], weight: 10, required: true },
    { role: "Bowls", phrases: ["dog bowl", "pet bowl", "feeder", "water bowl"], exclude: ["cat"], weight: 10, required: true },
    { role: "Chew toy", phrases: ["chew toy", "dog toy", "squeaky"], weight: 8, required: true },
    { role: "Grooming", phrases: ["pet brush", "grooming brush", "dog brush", "deshedding"], weight: 9, required: false },
    { role: "Waste bags", phrases: ["poop bag", "waste bag", "poop bags"], weight: 4, required: false },
    { role: "Crate or carrier", phrases: ["dog crate", "pet carrier", "dog carrier", "playpen"], weight: 20, required: false },
  ] },
  { key: "car-detailing", title: "Car detailing kit", pitch: "Inside and out, without a trip to the car wash.", departments: ["automotive", "tools", "home"], defaultBudgetCents: 10_000, minBudgetCents: 3_000, slots: [
    { role: "Car vacuum", phrases: ["car vacuum", "handheld vacuum", "portable vacuum"], weight: 32, required: true },
    { role: "Microfiber towels", phrases: ["microfiber towel", "microfiber towels", "microfiber cloth", "drying towel", "car towel", "car towels", "car wash towel", "cleaning towel"], exclude: ["dog", "pet", "sheet", "bathrobe", "hair"], weight: 12, required: true },
    { role: "Wash mitt", phrases: ["wash mitt", "car wash glove", "wash sponge"], weight: 8, required: true },
    { role: "Detail brushes", phrases: ["detailing brush", "detail brush", "cleaning brush"], weight: 9, required: true },
    { role: "Interior organizer", phrases: ["seat organizer", "trunk organizer", "car organizer"], weight: 12, required: false },
    { role: "Phone mount", phrases: ["car phone holder", "phone mount", "car mount"], weight: 10, required: false },
    { role: "Seat cushion", phrases: ["seat cushion", "seat cover"], weight: 12, required: false },
  ] },
  { key: "home-gym", title: "Home gym", pitch: "Strength and mobility in the corner of a room.", departments: ["fitness-equipment", "outdoors", "home"], defaultBudgetCents: 30_000, minBudgetCents: 5_000, slots: [
    { role: "Weights", phrases: ["dumbbell", "dumbbells", "kettlebell"], exclude: ["rack", "keychain"], weight: 30, required: true },
    { role: "Bands", phrases: ["resistance band", "resistance bands", "loop band"], weight: 10, required: true },
    { role: "Mat", phrases: ["yoga mat", "exercise mat", "fitness mat"], weight: 12, required: true },
    { role: "Pull-up bar", phrases: ["pull up bar", "pull-up bar", "chin up bar"], weight: 14, required: false },
    { role: "Jump rope", phrases: ["jump rope", "skipping rope"], weight: 5, required: false },
    { role: "Foam roller", phrases: ["foam roller", "massage roller"], weight: 8, required: false },
    { role: "Grip", phrases: ["lifting straps", "grip strength", "hand gripper", "lifting gloves"], weight: 6, required: false },
    { role: "Ab roller", phrases: ["ab roller", "ab wheel"], weight: 7, required: false },
  ] },
  { key: "bedroom-makeover", title: "Bedroom makeover", pitch: "Light, soft things and a new feel.", departments: ["home"], defaultBudgetCents: 20_000, minBudgetCents: 4_000, slots: [
    { role: "Lighting", phrases: ["led strip", "night light", "table lamp", "sunset lamp", "star projector"], weight: 18, required: true },
    { role: "Throw blanket", phrases: ["throw blanket", "blanket"], exclude: ["dog", "cat", "pet", "baby"], weight: 16, required: true },
    { role: "Pillows", phrases: ["throw pillow", "pillow cover", "cushion cover", "pillow"], exclude: ["dog", "cat", "pet"], weight: 12, required: true },
    { role: "Curtains", phrases: ["curtain", "curtains", "blackout"], weight: 18, required: false },
    { role: "Rug", phrases: ["area rug", "rug", "carpet"], exclude: ["car", "pad"], weight: 20, required: false },
    { role: "Wall decor", phrases: ["wall art", "tapestry", "wall decor", "canvas print"], weight: 10, required: false },
    { role: "Storage", phrases: ["storage basket", "organizer", "bedside caddy"], weight: 8, required: false },
  ] },
  { key: "home-office", title: "Home office", pitch: "A desk you want to sit at.", departments: ["electronics", "home", "office"], defaultBudgetCents: 25_000, minBudgetCents: 5_000, slots: [
    { role: "Desk lamp", phrases: ["desk lamp", "monitor light", "screen bar"], weight: 14, required: true },
    { role: "Keyboard", phrases: ["wireless keyboard", "keyboard"], exclude: ["case", "cover", "piano"], weight: 16, required: true },
    { role: "Mouse", phrases: ["wireless mouse", "ergonomic mouse", "mouse"], exclude: ["pad", "trap", "toy"], weight: 12, required: true },
    { role: "Monitor or laptop stand", phrases: ["laptop stand", "monitor stand", "monitor riser"], weight: 14, required: true },
    { role: "Desk mat", phrases: ["desk mat", "desk pad", "mouse pad"], weight: 6, required: false },
    { role: "Organizer", phrases: ["desk organizer", "pen holder", "cable organizer"], weight: 6, required: false },
    { role: "Webcam", phrases: ["webcam", "web camera"], weight: 16, required: false },
    { role: "Charging", phrases: ["charging station", "wireless charger", "usb hub"], weight: 10, required: false },
  ] },
  { key: "camping-for-two", title: "Camping for two", pitch: "A night outside for two people.", departments: ["outdoors", "fitness-equipment", "home", "tools"], defaultBudgetCents: 35_000, minBudgetCents: 8_000, slots: [
    { role: "Tent", phrases: ["camping tent", "tent"], exclude: ["stake", "peg", "light", "lamp", "pole"], weight: 34, required: true },
    { role: "Sleeping bag", phrases: ["sleeping bag", "sleeping bags"], exclude: ["socks", "boots", "liner"], weight: 18, required: true },
    { role: "Lantern", phrases: ["camping lantern", "lantern", "camping light"], weight: 8, required: true },
    { role: "Chairs", phrases: ["camping chair", "folding chair"], weight: 12, required: false },
    { role: "Sleeping pad", phrases: ["sleeping pad", "camping mat", "air mattress"], weight: 12, required: false },
    { role: "Cookware", phrases: ["camping cookware", "camping pot", "mess kit"], weight: 8, required: false },
    { role: "Headlamp", phrases: ["headlamp", "head lamp"], weight: 5, required: false },
  ] },
];

export type Candidate = { productId: string; slug: string; title: string; image: string; variantId: string; priceCents: number };
export type BuiltSlot = { role: string; required: boolean; pick: Candidate | null; overBudget: boolean; alternatives: Candidate[]; swapped: boolean };
export type BuiltProject = {
  template: ProjectTemplate; budgetCents: number; slots: BuiltSlot[]; itemsCents: number; shippingCents: number | null;
  totalCents: number; leftCents: number; missing: string[];
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrasePattern = (phrases: string[]) => `\\m(${phrases.map((p) => escapeRegex(p.trim())).join("|")})\\M`;

/** Matching, sellable, in-stock products with a photo, best ranked first (real supplier, then popularity). */
export async function candidates(db: PrismaClient, slot: ProjectSlot, departments: string[], limit = 12): Promise<Candidate[]> {
  const exclude = slot.exclude?.length ? Prisma.sql`AND NOT (p."title" ~* ${phrasePattern(slot.exclude)})` : Prisma.empty;
  return db.$queryRaw<Candidate[]>(Prisma.sql`
    SELECT p."id" AS "productId", p."slug", p."title", p."imageUrls"[1] AS "image", v."id" AS "variantId", v."priceCents"
    FROM "Product" p
    JOIN LATERAL (SELECT v."id", v."priceCents" FROM "Variant" v WHERE v."productId" = p."id" AND v."available" ORDER BY v."priceCents" ASC LIMIT 1) v ON true
    WHERE ${sellableProductSql()}
      AND p."ingestibleKind" IS NULL
      AND p."imageUrls"[1] LIKE 'https://%'
      AND p."categoryId" IN (
        WITH RECURSIVE tree(id) AS (
          SELECT c."id" FROM "Category" c WHERE c."slug" IN (${Prisma.join(departments)})
          UNION SELECT ch."id" FROM "Category" ch JOIN tree t ON ch."parentId" = t.id
        ) SELECT id FROM tree)
      AND p."title" ~* ${phrasePattern(slot.phrases)}
      ${exclude}
    ORDER BY EXISTS (
        SELECT 1 FROM "SupplierListing" sl JOIN "Supplier" s ON s."id" = sl."supplierId"
        WHERE sl."productId" = p."id" AND sl."status" = 'PUBLISHED' AND s."kind" <> 'MOCK' AND s."code" <> 'mock'
      ) DESC, p."trendScore" DESC, p."createdAt" DESC, p."id"
    LIMIT ${limit}`);
}

export function projectFor(key: string) { return PROJECTS.find((p) => p.key === key) ?? null; }

export function clampBudget(t: ProjectTemplate, cents: number) {
  if (!Number.isFinite(cents) || cents <= 0) return t.defaultBudgetCents;
  return Math.min(Math.max(Math.round(cents), t.minBudgetCents), 500_000);
}

/** Pure selection from candidate lists (exported for tests). */
export function choose(t: ProjectTemplate, budgetCents: number, pools: Map<string, Candidate[]>, swaps: Record<string, string> = {}): Omit<BuiltProject, "shippingCents" | "totalCents"> {
  const totalWeight = t.slots.reduce((n, s) => n + s.weight, 0);
  const share = (s: ProjectSlot) => Math.floor((budgetCents * s.weight) / totalWeight);
  const used = new Set<string>();
  const chosen = new Map<string, { pick: Candidate; over: boolean; swapped: boolean }>();
  let left = budgetCents;
  const take = (s: ProjectSlot, c: Candidate, over: boolean, swapped = false) => { chosen.set(s.role, { pick: c, over, swapped }); used.add(c.productId); left -= c.priceCents; };

  // Customer swaps first.
  for (const s of t.slots) {
    const want = swaps[s.role];
    const c = want ? (pools.get(s.role) ?? []).find((x) => x.productId === want) : undefined;
    if (c && !used.has(c.productId)) take(s, c, false, true);
  }
  // Required slots: best match within the slot's share (with 15% give), else the cheapest match.
  for (const s of t.slots.filter((x) => x.required && !chosen.has(x.role))) {
    const pool = (pools.get(s.role) ?? []).filter((c) => !used.has(c.productId));
    if (!pool.length) continue;
    const fit = pool.find((c) => c.priceCents <= Math.floor((share(s) * 115) / 100));
    const pick = fit ?? [...pool].sort((a, b) => a.priceCents - b.priceCents)[0];
    take(s, pick, !fit);
  }
  // Optional slots, biggest first, while money remains.
  for (const s of [...t.slots].filter((x) => !x.required && !chosen.has(x.role)).sort((a, b) => b.weight - a.weight)) {
    const pool = (pools.get(s.role) ?? []).filter((c) => !used.has(c.productId) && c.priceCents <= left);
    const pick = pool.find((c) => c.priceCents <= Math.max(share(s), Math.floor(left / 2))) ?? null;
    if (pick) take(s, pick, false);
  }
  // Upgrades: spend what is left on better-ranked picks that still fit (never touching swaps).
  for (const s of t.slots) {
    const cur = chosen.get(s.role);
    if (!cur || cur.swapped) continue;
    const pool = pools.get(s.role) ?? [];
    const better = pool.slice(0, pool.findIndex((c) => c.productId === cur.pick.productId)).find((c) => !used.has(c.productId) && c.priceCents - cur.pick.priceCents <= left);
    if (better) { used.delete(cur.pick.productId); left += cur.pick.priceCents; take(s, better, cur.over && better.priceCents > Math.floor((share(s) * 115) / 100)); }
  }

  const slots: BuiltSlot[] = t.slots.map((s) => {
    const c = chosen.get(s.role);
    const alternatives = (pools.get(s.role) ?? []).filter((x) => x.productId !== c?.pick.productId && !used.has(x.productId)).slice(0, 3);
    return { role: s.role, required: s.required, pick: c?.pick ?? null, overBudget: !!c?.over, alternatives, swapped: !!c?.swapped };
  });
  const itemsCents = slots.reduce((n, s) => n + (s.pick?.priceCents ?? 0), 0);
  return { template: t, budgetCents, slots, itemsCents, leftCents: budgetCents - itemsCents, missing: slots.filter((s) => s.required && !s.pick).map((s) => s.role) };
}

export async function buildProject(db: PrismaClient, key: string, budgetCents: number, swaps: Record<string, string> = {}): Promise<BuiltProject | null> {
  const t = projectFor(key);
  if (!t) return null;
  const budget = clampBudget(t, budgetCents);
  const pools = new Map<string, Candidate[]>();
  for (const s of t.slots) pools.set(s.role, await candidates(db, s, t.departments));
  const r = choose(t, budget, pools, swaps);
  // Shipping from the same rules checkout uses (tax depends on the address, so it is added at checkout).
  let shippingCents: number | null = null;
  const lines = r.slots.filter((s) => s.pick).map((s) => ({ variantId: s.pick!.variantId, quantity: 1 }));
  if (lines.length) {
    try { shippingCents = (await prepareCheckout(db, lines, { estimate: true })).shippingCents; } catch { shippingCents = null; }
  }
  return { ...r, shippingCents, totalCents: r.itemsCents + (shippingCents ?? 0) };
}
