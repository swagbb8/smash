// Department taxonomy. Each department has an ingestible flag that routes it through the compliance gate.
export interface Department {
  slug: string;
  name: string;
  ingestible: boolean;
  children?: { slug: string; name: string; ingestible?: boolean }[];
}

export const DEPARTMENTS: Department[] = [
  { slug: "clothing", name: "Clothing", ingestible: false, children: [
    { slug: "mens-clothing", name: "Men's Clothing" }, { slug: "womens-clothing", name: "Women's Clothing" },
  ] },
  { slug: "electronics", name: "Electronics & Gaming", ingestible: false },
  { slug: "automotive", name: "Automotive Accessories", ingestible: false },
  { slug: "supplements", name: "Sports Nutrition", ingestible: true, children: [
    { slug: "protein-powders-creatine", name: "Protein Powders & Creatine", ingestible: true },
    { slug: "pre-workout", name: "Pre-Workout", ingestible: true },
    { slug: "workout-supplements", name: "Workout Supplements", ingestible: true },
    { slug: "vitamins-wellness", name: "Vitamins & Wellness", ingestible: true },
  ] },
  { slug: "beverages", name: "Energy & Sports Drinks", ingestible: true },
  { slug: "snacks", name: "Protein Bars & Snacks", ingestible: true },
  { slug: "groceries", name: "Groceries", ingestible: true },
  { slug: "fitness-equipment", name: "Fitness Equipment", ingestible: false },
  { slug: "pet-supplies", name: "Pet Supplies", ingestible: false },
  { slug: "furniture", name: "Furniture", ingestible: false },
  { slug: "home-decor", name: "Home Decor", ingestible: false },
  { slug: "tools", name: "Tools & Hardware", ingestible: false },
  { slug: "beauty", name: "Beauty & Personal Care", ingestible: false },
  { slug: "toys", name: "Toys & Entertainment", ingestible: false },
  { slug: "jewelry", name: "Jewelry", ingestible: false },
  { slug: "outdoor", name: "Outdoor & Camping", ingestible: false },
];

export function allCategorySlugs(): string[] {
  return DEPARTMENTS.flatMap((d) => [d.slug, ...(d.children?.map((c) => c.slug) ?? [])]);
}

export function isIngestibleSlug(slug: string): boolean {
  for (const d of DEPARTMENTS) {
    if (d.slug === slug) return d.ingestible;
    const c = d.children?.find((x) => x.slug === slug);
    if (c) return c.ingestible ?? d.ingestible;
  }
  return false;
}
