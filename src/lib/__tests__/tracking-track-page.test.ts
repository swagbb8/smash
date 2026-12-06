import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { syncTracking } from "../automation/fulfillment";
import { shipmentView, customerTimeline, TRACKING_NOT_AVAILABLE } from "../payments/tracking-view";
import type { SupplierAdapter, SupplierTracking } from "../supplier/types";
import { TrackedOrderView } from "@/app/track/TrackedOrderView";
import { lookupOrder } from "@/lib/track/lookup";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
});

describe("shipment wording", () => {
  const base = { status: "SUBMITTED", trackingStatus: null, trackingNumber: null, carrier: null };

  it("says tracking is not yet available when the supplier has given no tracking number", () => {
    expect(shipmentView(base)).toEqual({ statusText: "Preparing shipment", trackingText: TRACKING_NOT_AVAILABLE });
  });

  it("shows the carrier only when the supplier reported one", () => {
    expect(shipmentView({ ...base, status: "SHIPPED", trackingStatus: "SHIPPED", trackingNumber: "TRK9", carrier: "UPS" })).toEqual({
      statusText: "Shipped", trackingText: "UPS tracking TRK9",
    });
    const noCarrier = shipmentView({ ...base, status: "SHIPPED", trackingNumber: "TRK9", carrier: null });
    expect(noCarrier.trackingText).toBe("Tracking number TRK9 (carrier not reported yet)");
    expect(noCarrier.trackingText).not.toMatch(/UPS|FedEx|USPS/);
  });

  it("uses the supplier's status text and ignores unknown status codes", () => {
    expect(shipmentView({ ...base, trackingStatus: "EXCEPTION" }).statusText).toBe("Delivery problem: we are looking into it");
    expect(shipmentView({ ...base, status: "SHIPPED", trackingStatus: "WEIRD_CODE" }).statusText).toBe("Shipped");
  });

  it("customer timeline hides supplier errors, holds and refund failures", () => {
    const events = [
      { type: "PAID", createdAt: new Date(1) },
      { type: "SUPPLIER_FAILED", createdAt: new Date(2) },
      { type: "ATTENTION", createdAt: new Date(3) },
      { type: "REFUND_FAILED", createdAt: new Date(4) },
      { type: "SHIPPED", createdAt: new Date(5) },
    ];
    expect(customerTimeline(events).map((e) => e.text)).toEqual(["Payment received", "Shipped"]);
  });
});

async function seedOrder(number: string, email: string) {
  const sup = await db.supplier.create({ data: { code: "mock", name: "Sandbox", enabled: true, kind: "MOCK", connectionStatus: "CONNECTED" } });
  const order = await db.order.create({ data: { number, email, status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 2000, totalCents: 2599, shippingAddress: {}, stripePaymentIntent: `pi_${number}` } });
  const so = await db.supplierOrder.create({ data: { orderId: order.id, supplierId: sup.id, idempotencyKey: `${order.id}:mock`, status: "SUBMITTED", externalOrderId: `EXT-${number}`, costCents: 500 } });
  return { order, supplierId: sup.id, so };
}

function adapterReturning(t: SupplierTracking | null | (() => never)): SupplierAdapter {
  return {
    code: "mock", name: "m", supportsNeutralPackaging: false,
    searchProducts: async () => [], getProduct: async () => null, getFreight: async () => [], createOrder: async () => { throw new Error("n/a"); },
    getTracking: async () => { if (typeof t === "function") return t(); return t; },
    cancelOrder: async () => {},
  } as unknown as SupplierAdapter;
}

async function renderTrack(number: string, email: string): Promise<string> {
  const r = await lookupOrder(db, { number, email, ip: null });
  if (!r.ok) return `lookup ${r.reason}`;
  return renderToStaticMarkup(createElement("div", null, createElement(TrackedOrderView, { order: r.order })));
}

describe("tracking is stored from the supplier and shown on /track", () => {
  it("stores the supplier's tracking fields, moves the order to SHIPPED and shows the carrier on /track", async () => {
    const { order, so } = await seedOrder("SM-20261207-000001", "trk@example.com");
    const now = new Date("2026-12-06T18:00:00Z");
    const r = await syncTracking(db, new Map([["mock", adapterReturning({ externalOrderId: "EXT-SM-TRK-1", status: "SHIPPED", trackingNumber: "MOCK123456", carrier: "MockPost" })]]), now);
    expect(r).toMatchObject({ checked: 1, updated: 1, errors: [] });

    const stored = await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } });
    expect(stored).toMatchObject({ status: "SHIPPED", trackingNumber: "MOCK123456", carrier: "MockPost", trackingStatus: "SHIPPED" });
    expect(stored.trackingCheckedAt?.toISOString()).toBe(now.toISOString());
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SHIPPED");

    const html = await renderTrack("SM-20261207-000001", "trk@example.com");
    expect(html).toContain("Shipped");
    expect(html).toContain("MockPost tracking MOCK123456");
  });

  it("does not invent a carrier: a tracking number alone is shown with the carrier caveat", async () => {
    await seedOrder("SM-20261207-000002", "nc@example.com");
    await syncTracking(db, new Map([["mock", adapterReturning({ externalOrderId: "EXT", status: "SHIPPED", trackingNumber: "ZZ1" })]]));
    const html = await renderTrack("SM-20261207-000002", "nc@example.com");
    expect(html).toContain("Tracking number ZZ1 (carrier not reported yet)");
  });

  it("shows 'Tracking not yet available' when the supplier has returned nothing", async () => {
    await seedOrder("SM-20261207-000003", "none@example.com");
    const r = await syncTracking(db, new Map([["mock", adapterReturning(null)]]));
    expect(r.updated).toBe(0);
    const html = await renderTrack("SM-20261207-000003", "none@example.com");
    expect(html).toContain(TRACKING_NOT_AVAILABLE);
    expect(html).not.toContain("tracking MOCK");
  });

  it("a supplier whose tracking call throws is reported, and its row is left unchanged", async () => {
    const { so } = await seedOrder("SM-20261207-000004", "err@example.com");
    const r = await syncTracking(db, new Map([["mock", adapterReturning(() => { throw new Error("tracking endpoint not verified"); })]]));
    expect(r.errors[0]).toContain("tracking endpoint not verified");
    const row = await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } });
    expect(row).toMatchObject({ status: "SUBMITTED", trackingNumber: null, trackingStatus: null });
  });

  it("does not move a refunded order back to SHIPPED when late tracking arrives", async () => {
    const { order } = await seedOrder("SM-20261207-000005", "late@example.com");
    await db.order.update({ where: { id: order.id }, data: { status: "REFUNDED" } });
    await syncTracking(db, new Map([["mock", adapterReturning({ externalOrderId: "EXT", status: "SHIPPED", trackingNumber: "L1", carrier: "C" })]]));
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("REFUNDED");
  });

  it("uses PARTIALLY_SHIPPED while another supplier order is still outstanding", async () => {
    const { order, supplierId } = await seedOrder("SM-20261207-000006", "part@example.com");
    const other = await db.supplier.create({ data: { code: "other", name: "Other" } });
    await db.supplierOrder.create({ data: { orderId: order.id, supplierId: other.id, idempotencyKey: `${order.id}:other`, status: "SUBMITTED", costCents: 100 } });
    void supplierId;
    await syncTracking(db, new Map([["mock", adapterReturning({ externalOrderId: "EXT-SM-TRK-6", status: "SHIPPED", trackingNumber: "P1", carrier: "C" })]]));
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PARTIALLY_SHIPPED");
  });
});
