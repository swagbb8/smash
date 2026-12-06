// Storefront category slugs shown in the header and on the home page.
// Each slug must match a Category.slug row in the database (the seeded catalogue uses exactly these eight).
export const STOREFRONT_CATEGORIES = [
  { slug: "clothing", name: "Clothing" },
  { slug: "electronics", name: "Electronics" },
  { slug: "automotive", name: "Automotive" },
  { slug: "pet-supplies", name: "Pet Supplies" },
  { slug: "home-decor", name: "Home Decor" },
  { slug: "tools", name: "Tools" },
  { slug: "beauty", name: "Beauty" },
  { slug: "kitchen", name: "Kitchen" },
] as const;
