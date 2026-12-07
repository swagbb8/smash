import { describe, it, expect } from "vitest";
import { keywordCategorySlug } from "@/lib/catalog/taxonomy";

describe("keyword category guesses", () => {
  it("maps common supplier category names to departments", () => {
    expect(keywordCategorySlug("Women's Jumpsuits")).toBe("womens-clothing");
    expect(keywordCategorySlug("Pool Cleaners", "Automatic Swimming Pool Cleaning Machine")).toBe("tools");
    expect(keywordCategorySlug("Phone Cases")).toBe("electronics");
    expect(keywordCategorySlug("", "Outdoor Patio Bench Seat")).toBe("furniture");
    expect(keywordCategorySlug("Dog Collars")).toBe("pet-toys-accessories");
  });
  it("never guesses anything that may be eaten or drunk", () => {
    expect(keywordCategorySlug("Dog Food")).toBeNull();
    expect(keywordCategorySlug("Pet Supplies", "Chicken Jerky Dog Treats")).toBeNull();
    expect(keywordCategorySlug("Sports", "Whey Protein Powder")).toBeNull();
    expect(keywordCategorySlug("Kitchen", "Energy Drink 12 Pack")).toBeNull();
  });
  it("returns null when nothing matches", () => {
    expect(keywordCategorySlug("Miscellaneous", "Oddball Widget")).toBeNull();
  });
});
