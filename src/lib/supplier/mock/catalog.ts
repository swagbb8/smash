import type { SupplierProductDetail } from "../types";

// Deterministic sandbox catalog. Clearly labelled as MOCK data: the storefront shows it only in dev/test
// unless an owner explicitly publishes it. Used to exercise the full pipeline without a real supplier.
export const MOCK_CATEGORIES = [
  "Clothing", "Electronics", "Automotive", "Pet Supplies", "Home Decor", "Tools", "Beauty", "Kitchen",
] as const;

const NOUNS: Record<(typeof MOCK_CATEGORIES)[number], string[]> = {
  Clothing: ["Cotton hoodie", "Running shorts", "Knit beanie", "Crew socks", "Denim jacket"],
  Electronics: ["USB-C cable", "Bluetooth speaker", "Phone stand", "LED desk lamp", "Wireless earbuds"],
  Automotive: ["Seat cover set", "Phone mount", "Tire pressure gauge", "Trunk organizer", "Dash cam"],
  "Pet Supplies": ["Chew toy", "Pet bowl", "Leash", "Grooming brush", "Cat tunnel"],
  "Home Decor": ["Ceramic vase", "Throw blanket", "Wall clock", "Candle set", "Picture frame"],
  Tools: ["Socket set", "Cordless drill bit set", "Tape measure", "Pliers", "Work light"],
  Beauty: ["Lip balm set", "Hair clips", "Face mask pack", "Makeup brush set", "Hand cream"],
  Kitchen: ["Silicone spatula", "Knife sharpener", "Food storage set", "Coffee mug", "Cutting board"],
};

const ADJ = ["Compact", "Classic", "Premium", "Everyday", "Portable", "Minimal", "Heavy-duty", "Soft"];

function hash(n: number) {
  // small deterministic PRNG step
  let x = n * 2654435761;
  x ^= x >>> 13;
  return Math.abs(x);
}

export function mockProduct(index: number): SupplierProductDetail {
  const cat = MOCK_CATEGORIES[index % MOCK_CATEGORIES.length];
  const nouns = NOUNS[cat];
  const noun = nouns[hash(index) % nouns.length];
  const adj = ADJ[hash(index + 7) % ADJ.length];
  const cost = 300 + (hash(index + 3) % 4000); // cents
  const stock = hash(index + 11) % 9 === 0 ? 0 : 20 + (hash(index + 5) % 300);
  const title = `${adj} ${noun} (Sandbox #${index})`;
  return {
    externalId: `MOCK-${index}`,
    title,
    description: `${title}. Sandbox item generated for testing.`,
    imageUrls: [`https://placehold.co/800x800?text=${encodeURIComponent(noun)}`],
    category: cat,
    sellPriceCents: cost * 2,
    variants: [
      { externalVariantId: `MOCK-${index}-V1`, optionLabel: "Standard", costCents: cost, stock, weightGrams: 250 },
      { externalVariantId: `MOCK-${index}-V2`, optionLabel: "Large", costCents: cost + 150, stock: Math.floor(stock / 2), weightGrams: 400 },
    ],
    originCountry: "CN",
    restricted: false,
    recalled: false,
  };
}

export function mockCatalog(count: number): SupplierProductDetail[] {
  return Array.from({ length: count }, (_, i) => mockProduct(i + 1));
}
