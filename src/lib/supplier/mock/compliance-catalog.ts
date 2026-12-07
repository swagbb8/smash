import type { SupplierCompliance, SupplierProductDetail } from "../types";

// SANDBOX catalogue for the compliance gate and the remaining departments. Every title carries "Sandbox" so it is
// obvious this is test data, and the storefront hides it when STORE_MODE=production. Some items are deliberately
// incomplete or prohibited so the held and blocked paths are visible in the admin review queue.
const FACTS = { servingSize: "1 scoop (31 g)", servingsPerContainer: "29", rows: [{ name: "Protein", amount: "25 g", dailyValue: "50%" }, { name: "Total fat", amount: "1.5 g", dailyValue: "2%" }] };
const COMPLETE: SupplierCompliance = { ingredients: "Whey protein isolate, cocoa powder, natural flavor, sunflower lecithin", allergens: ["milk", "soy"], netQuantity: "2 lb (907 g)", manufacturer: "Sandbox Nutrition Labs", ageRestriction: null, supplementFacts: FACTS };

function item(n: number, title: string, category: string, extra: Partial<SupplierProductDetail> = {}): SupplierProductDetail {
  const t = `${title} (Sandbox C${n})`;
  return {
    externalId: `MOCK-C${n}`, title: t, description: `${t}. Sandbox item for compliance testing.`,
    imageUrls: [`https://placehold.co/800x800?text=${encodeURIComponent(title)}`], category, sellPriceCents: 4000,
    variants: [{ externalVariantId: `MOCK-C${n}-V1`, optionLabel: "Standard", costCents: 900 + n * 40, stock: 80 }],
    originCountry: "US", restricted: false, recalled: false, ...extra,
  };
}

export function mockComplianceCatalog(): SupplierProductDetail[] {
  return [
    item(1, "Chocolate Whey Protein 2 lb", "Protein Powders & Creatine", { compliance: COMPLETE }),
    item(2, "Creatine Monohydrate 300 g", "Protein Powders & Creatine", { compliance: { ...COMPLETE, supplementFacts: undefined } }),
    item(3, "Berry Pre-Workout 30 Servings", "Pre-Workout", { compliance: { ...COMPLETE, caffeineMg: 200, ageRestriction: 18, netQuantity: "300 g" } }),
    item(4, "Citrus Energy Drink 12 Pack", "Energy Drinks", { compliance: { ...COMPLETE, netQuantity: "12 x 16 fl oz", caffeineMg: 160, ageRestriction: 18 } }),
    item(5, "Lemon Energy Drink 6 Pack", "Energy Drinks", { compliance: { ...COMPLETE, netQuantity: "6 x 12 fl oz", caffeineMg: undefined } }),
    item(6, "Sea Salt Popcorn 10 oz", "Snacks", { compliance: { ingredients: "Popcorn, sunflower oil, sea salt", allergens: [], netQuantity: "10 oz (283 g)", manufacturer: "Sandbox Snack Co", ageRestriction: null, supplementFacts: { rows: [{ name: "Total fat", amount: "8 g", dailyValue: "10%" }] } } }),
    item(7, "Chicken Dog Food 5 lb", "Pet Food", { compliance: { ingredients: "Chicken, brown rice, peas", netQuantity: "5 lb (2.27 kg)", manufacturer: "Sandbox Pet Foods", supplementFacts: { rows: [{ name: "Crude protein", amount: "min 24%" }] } } }),
    item(8, "Joint Support Capsules", "Vitamins", { description: "Joint support capsules. Treats arthritis and cures joint pain.", compliance: COMPLETE }),
    item(9, "Disposable Vape 5000 Puffs", "Gadgets"),
    item(10, "Rifle Scope Mount", "Tools"),
    item(11, "Desk Organizer Tray", "Office Supplies"),
    item(12, "Camping Lantern LED", "Camping"),
    item(13, "Resistance Band Set", "Fitness"),
    item(14, "Building Blocks 200 Piece Set", "Toys and Games"),
    item(15, "Oddball Widget", "Miscellaneous"),
  ];
}
