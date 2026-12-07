// Department taxonomy: two levels (department, subcategory). The tree is seeded into the Category table by
// seedTaxonomy() (src/lib/catalog/seed-taxonomy.ts). `kind` routes a node through the ingestible gate; children
// inherit the department's kind unless they set their own.
export type IngestibleKind = "FOOD" | "SUPPLEMENT" | "ENERGY_DRINK" | "PET_FOOD";

export interface DepartmentChild { slug: string; name: string; kind?: IngestibleKind | null; aliases?: string[] }
export interface Department {
  slug: string;
  name: string;
  blurb: string;
  /** Kept for existing callers: true when the department itself is an ingestible department. */
  ingestible: boolean;
  kind?: IngestibleKind;
  /** Extra supplier category spellings that map straight to this department. */
  aliases?: string[];
  children?: DepartmentChild[];
}

export const DEPARTMENTS: Department[] = [
  { slug: "supplements", name: "Supplements & Sports Nutrition", ingestible: true, kind: "SUPPLEMENT",
    blurb: "Protein, creatine, pre-workout and vitamins. Every listing shows its Supplement Facts and the FDA-style disclaimer.",
    aliases: ["sports nutrition", "dietary supplements", "health supplements"],
    children: [
      { slug: "protein-powders-creatine", name: "Protein Powders & Creatine", aliases: ["protein powder", "creatine"] },
      { slug: "pre-workout", name: "Pre-Workout", aliases: ["preworkout"] },
      { slug: "workout-supplements", name: "Workout Supplements", aliases: ["amino acids", "bcaa"] },
      { slug: "vitamins-wellness", name: "Vitamins & Wellness", aliases: ["vitamins", "multivitamin"] },
    ] },
  { slug: "energy-drinks", name: "Energy Drinks", ingestible: true, kind: "ENERGY_DRINK",
    blurb: "Energy and sports drinks. Caffeine per serving and age notices are shown on every listing.",
    aliases: ["energy drink", "sports drinks", "beverages energy"],
    children: [
      { slug: "energy-drink-cans", name: "Energy Drink Cans" },
      { slug: "sports-hydration", name: "Sports & Hydration Drinks", aliases: ["electrolyte", "hydration"] },
      { slug: "energy-shots", name: "Energy Shots & Mixes" },
    ] },
  { slug: "groceries", name: "Groceries", ingestible: true, kind: "FOOD",
    blurb: "Packaged food and drink. Ingredients, allergens and net quantity are shown on every listing.",
    aliases: ["grocery", "food", "food and drink", "beverages"],
    children: [
      { slug: "snacks", name: "Protein Bars & Snacks", aliases: ["snack", "protein bars", "protein bar"] },
      { slug: "pantry", name: "Pantry & Cooking", aliases: ["pantry"] },
      { slug: "coffee-tea", name: "Coffee & Tea", aliases: ["coffee", "tea"] },
    ] },
  { slug: "clothing", name: "Clothing", ingestible: false, blurb: "Apparel for every day.", aliases: ["apparel", "fashion"],
    children: [
      { slug: "mens-clothing", name: "Men's Clothing", aliases: ["mens", "men"] },
      { slug: "womens-clothing", name: "Women's Clothing", aliases: ["womens", "women"] },
      { slug: "shoes-accessories", name: "Shoes & Accessories", aliases: ["shoes", "accessories"] },
    ] },
  { slug: "electronics", name: "Electronics & Gaming", ingestible: false, blurb: "Cables, audio, lighting and gaming gear.", aliases: ["consumer electronics", "gaming", "phone accessories"] },
  { slug: "automotive", name: "Automotive Accessories", ingestible: false, blurb: "Interior and exterior accessories for cars.", aliases: ["car accessories", "auto"] },
  { slug: "pet-supplies", name: "Pet Supplies", ingestible: false, blurb: "Toys, bowls, grooming and food for pets.", aliases: ["pets", "pet"],
    children: [
      { slug: "pet-food-treats", name: "Pet Food & Treats", kind: "PET_FOOD", aliases: ["pet food", "dog food", "cat food", "pet treats"] },
      { slug: "pet-toys-accessories", name: "Pet Toys & Accessories", aliases: ["pet toys"] },
    ] },
  { slug: "fitness-equipment", name: "Fitness Equipment", ingestible: false, blurb: "Weights, bands, mats and training accessories.", aliases: ["fitness", "gym", "exercise equipment"] },
  { slug: "home", name: "Home", ingestible: false, blurb: "Furniture, decor and kitchen.", aliases: ["home and garden", "home & garden"],
    children: [
      { slug: "furniture", name: "Furniture" },
      { slug: "home-decor", name: "Home Decor", aliases: ["decor"] },
      { slug: "kitchen", name: "Kitchen", aliases: ["kitchen and dining", "kitchenware"] },
    ] },
  { slug: "beauty", name: "Beauty & Personal Care", ingestible: false, blurb: "Skin, hair and personal care.", aliases: ["personal care", "health and beauty"] },
  { slug: "toys", name: "Toys & Entertainment", ingestible: false, blurb: "Toys, games and hobbies.", aliases: ["toys and games", "games"] },
  { slug: "tools", name: "Tools & Hardware", ingestible: false, blurb: "Hand tools, power tool accessories and hardware.", aliases: ["hardware", "tools and home improvement"] },
  { slug: "office", name: "Office", ingestible: false, blurb: "Desk, stationery and office supplies.", aliases: ["office supplies", "stationery", "office products"],
    children: [
      { slug: "desk-accessories", name: "Desk Accessories" },
      { slug: "stationery", name: "Stationery & Supplies" },
    ] },
  { slug: "jewelry", name: "Jewelry", ingestible: false, blurb: "Necklaces, rings and watches.", aliases: ["jewellery", "watches"] },
  { slug: "outdoors", name: "Outdoors & Camping", ingestible: false, blurb: "Camping, hiking and garden.", aliases: ["outdoor", "outdoor and camping", "camping", "sports and outdoors"] },
];

export const REQUIRED_DEPARTMENT_SLUGS = [
  "supplements", "energy-drinks", "groceries", "clothing", "electronics", "automotive", "pet-supplies",
  "fitness-equipment", "home", "beauty", "toys", "tools", "office", "outdoors",
] as const;

export function allCategorySlugs(): string[] {
  return DEPARTMENTS.flatMap((d) => [d.slug, ...(d.children?.map((c) => c.slug) ?? [])]);
}

/** Ingestible kind of a taxonomy slug (child value, else the department's), or null for general merchandise. */
export function kindForSlug(slug: string): IngestibleKind | null {
  for (const d of DEPARTMENTS) {
    if (d.slug === slug) return d.kind ?? null;
    const c = d.children?.find((x) => x.slug === slug);
    if (c) return c.kind !== undefined ? c.kind : (d.kind ?? null);
  }
  return null;
}

export function isIngestibleSlug(slug: string): boolean {
  return kindForSlug(slug) !== null;
}

export function normaliseCategoryKey(s: string): string {
  return s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}

/** Built-in resolution of a supplier category string to a taxonomy slug: exact slug, name or alias. Null = unmapped. */
export function builtinCategorySlug(raw: string): string | null {
  const key = normaliseCategoryKey(raw);
  if (!key) return null;
  const nodes: { slug: string; names: string[] }[] = [];
  for (const d of DEPARTMENTS) {
    nodes.push({ slug: d.slug, names: [d.slug, d.name, ...(d.aliases ?? [])] });
    for (const c of d.children ?? []) nodes.push({ slug: c.slug, names: [c.slug, c.name, ...(c.aliases ?? [])] });
  }
  // Children are listed after parents; exact match on any node wins, first listed wins on ties.
  for (const n of nodes) if (n.names.some((x) => normaliseCategoryKey(x) === key)) return n.slug;
  return null;
}
