import { brand } from "@/config/brand";

export function money(cents: number, currency = brand.currency): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
}

/**
 * A variant's option label without the product title in front of it. CJ often names variants with the whole product
 * title ("Women's Crew Neck Casual Long Sleeve Shirt Khaki S"), which fills a phone screen with repeated text; the
 * option buttons only need "Khaki S". Returns the label unchanged when it does not start with the title.
 */
export function shortOptionLabel(productTitle: string, label: string): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const title = norm(productTitle);
  if (!title || !norm(label).startsWith(title)) return label;
  const words = label.trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    if (norm(words.slice(0, i + 1).join(" ")) === title) {
      const rest = words.slice(i + 1).join(" ").replace(/^[\s\-–—:,/|]+/, "").trim();
      return rest || label;
    }
  }
  return label;
}
