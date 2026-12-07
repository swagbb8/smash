// Storefront department links shown in the header, the home page and the shop filter.
// Each slug is a top-level department seeded by seedTaxonomy() (src/lib/catalog/taxonomy.ts); a department page and
// the shop filter include all of its subcategories. Keep in step with REQUIRED_DEPARTMENT_SLUGS.
export const STOREFRONT_CATEGORIES = [
  { slug: "supplements", name: "Supplements" },
  { slug: "energy-drinks", name: "Energy Drinks" },
  { slug: "groceries", name: "Groceries" },
  { slug: "clothing", name: "Clothing" },
  { slug: "electronics", name: "Electronics" },
  { slug: "automotive", name: "Automotive" },
  { slug: "pet-supplies", name: "Pets" },
  { slug: "fitness-equipment", name: "Fitness" },
  { slug: "home", name: "Home" },
  { slug: "beauty", name: "Beauty" },
  { slug: "toys", name: "Toys" },
  { slug: "tools", name: "Tools" },
  { slug: "office", name: "Office" },
  { slug: "outdoors", name: "Outdoors" },
] as const;
