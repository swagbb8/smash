import { describe, expect, it } from "vitest";
import { cleanProductTitle as c } from "../catalog/title";

describe("cleanProductTitle", () => {
  it("strips marketplace notes meant for other sellers", () => {
    expect(c("Exhaust Header For Ford 97-03 F150 LOBO 4.6L V8 Ban The Sale Of Amazon")).toBe("Exhaust Header For Ford 97-03 F150 LOBO 4.6L V8");
    expect(c("1Set Of Large Diamond Rings Luxury Fashion Set With Moissanite Silver Rings Prohibit Tk Sales")).toBe("Set Of Large Diamond Rings Luxury Fashion Set With Moissanite Silver Rings");
    expect(c("Bath Chair For Children Aged 6 Months And Above- Prohibition Of Selling On The Temu Platform")).toBe("Bath Chair For Children Aged 6 Months And Above");
    expect(c("Storage Shelves, Kitchen Shelves, Prohibited Platform Wayfair")).toBe("Storage Shelves, Kitchen Shelves");
    expect(c("20LB 2 HDRS Rubber Coated Solid Cast Iron Dumbbells, Not Shipped On Weekends")).toBe("20LB 2 HDRS Rubber Coated Solid Cast Iron Dumbbells");
    expect(c("Dog House, Pet House, Rabbit House, Duck House, Amazon Shipping, WalMart Banned, No Shipments On Weekends")).toBe("Dog House, Pet House, Rabbit House, Duck House");
    expect(c("Peel And Stick Flooring Tile, Water Resistant Vinyl Tile Flooring--Prohibited From Being Sold On Wayf")).toBe("Peel And Stick Flooring Tile, Water Resistant Vinyl Tile Flooring");
    expect(c("TA-A1 360 Degree Steering TV Antenna UV Dual Band, Forbidden Platform - Walmart, Amazon")).toBe("TA-A1 360 Degree Steering TV Antenna UV Dual Band");
    expect(c("4-layer Shelf, Closet Organizer, Not Available For Weekend Shipments")).toBe("4-layer Shelf, Closet Organizer");
  });

  it("undoes comma tricks in names and leading junk digits", () => {
    expect(c("Exhaust Header Fit For T,oyota 93-98 S,upra 3.0L Non-Turbo")).toBe("Exhaust Header Fit For Toyota 93-98 Supra 3.0L Non-Turbo");
    expect(c("1Wish Diamond Ring")).toBe("Wish Diamond Ring");
  });

  it("rejoins dimensions split by spaces, but leaves other spaced numbers alone", () => {
    expect(c("1 0 0x31x71cm Silver Stainless Steel Barbecue")).toBe("100x31x71cm Silver Stainless Steel Barbecue");
    expect(c("Faucet For 1 2 3 Compartment Sink")).toBe("Faucet For 1 2 3 Compartment Sink");
    expect(c("Rack 2 x 4 ft")).toBe("Rack 2 x 4 ft");
  });

  it("leaves normal titles alone", () => {
    for (const t of ["1080P HD Webcam", "Pet Toy Cotton Rope Ball", "Women's Slim-fit Pullover, Knitted Sweater", "Shaker Bottle 700ml"]) expect(c(t)).toBe(t);
  });
});
