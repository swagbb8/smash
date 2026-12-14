import { describe, expect, it } from "vitest";
import { shortOptionLabel } from "../format";

describe("shortOptionLabel", () => {
  it("drops the product title that CJ repeats in variant names", () => {
    expect(shortOptionLabel("Women's Crew Neck Casual Long Sleeve Shirt", "Women's Crew Neck Casual Long Sleeve Shirt Khaki S")).toBe("Khaki S");
    expect(shortOptionLabel("Phone Stand Holder", "Phone Stand Holder - Black")).toBe("Black");
  });
  it("keeps labels that do not start with the title, and never returns an empty label", () => {
    expect(shortOptionLabel("Phone Stand Holder", "Black / Large")).toBe("Black / Large");
    expect(shortOptionLabel("Phone Stand Holder", "Phone Stand Holder")).toBe("Phone Stand Holder");
    expect(shortOptionLabel("Phone Stand", "Phone Standing Desk Red")).toBe("Phone Standing Desk Red"); // not a whole-word match
  });
});
