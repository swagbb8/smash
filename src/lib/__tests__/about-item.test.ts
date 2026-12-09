import { describe, expect, it } from "vitest";
import { aboutThisItem } from "../catalog/about";

describe("about this item", () => {
  it("drops a line that only repeats the name and never shows raw supplier HTML", () => {
    const raw = `<p>Dog Bed</p><p><img src="https://example.com/a.jpg" style="max-width:100%;"/></p>`;
    expect(aboutThisItem(raw, "Dog Bed", () => raw)).toEqual({ lines: [], specs: [], plain: "" });
  });
  it("keeps real sentences and specs", () => {
    const raw = `<p>Soft plush bed that keeps your dog warm.</p><p>Material: Polyester</p><p>Size: 60x60cm</p>`;
    const r = aboutThisItem(raw, "Dog Bed", () => raw);
    expect(r.lines).toEqual(["Soft plush bed that keeps your dog warm."]);
    expect(r.specs).toEqual([["Material", "Polyester"], ["Size", "60x60cm"]]);
  });
  it("uses a plain-text fallback only when it says more than the name", () => {
    expect(aboutThisItem("", "Lamp", () => "Lamp").plain).toBe("");
    expect(aboutThisItem("", "Lamp", () => "Warm light for reading.").plain).toBe("Warm light for reading.");
  });
});
