import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type OrderStatus } from "@prisma/client";
import {
  ORDER_TRANSITIONS, REFUNDABLE_STATUSES, canTransition, statesThatCanMoveTo,
  transitionOrder, IllegalOrderTransitionError,
} from "../payments/order-state";

const ALL = Object.keys(ORDER_TRANSITIONS) as OrderStatus[];
const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","Refund","SupplierOrder","OrderItem","Order" RESTART IDENTITY CASCADE`);
});

async function orderIn(status: OrderStatus, number = `SM-ST-${Math.random().toString(36).slice(2, 8)}`) {
  return db.order.create({ data: { number, email: "st@example.com", status, subtotalCents: 1000, totalCents: 1000, shippingAddress: {} } });
}

describe("order state machine (pure)", () => {
  it("has an entry for every OrderStatus", () => {
    const enumValues = ["PENDING_PAYMENT", "PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "ON_HOLD", "CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED", "FAILED", "EXPIRED", "AWAITING_APPROVAL"].sort();
    expect([...ALL].sort()).toEqual(enumValues);
  });

  it("allows every transition in the specification", () => {
    const allowed: [OrderStatus, OrderStatus][] = [
      ["PENDING_PAYMENT", "PAID"], ["PENDING_PAYMENT", "FAILED"], ["PENDING_PAYMENT", "EXPIRED"],
      ["PAID", "CANCELLED"], ["ON_HOLD", "CANCELLED"], ["SUBMITTED_TO_SUPPLIER", "CANCELLED"],
      ["PAID", "SUBMITTED_TO_SUPPLIER"], ["PAID", "ON_HOLD"], ["PAID", "PARTIALLY_SHIPPED"], ["PAID", "SHIPPED"], ["PAID", "DELIVERED"],
      ["SHIPPED", "REFUNDED"], ["SHIPPED", "PARTIALLY_REFUNDED"],
      ["PARTIALLY_SHIPPED", "REFUNDED"], ["PARTIALLY_SHIPPED", "PARTIALLY_REFUNDED"],
      ["DELIVERED", "REFUNDED"], ["DELIVERED", "PARTIALLY_REFUNDED"],
      ["PARTIALLY_REFUNDED", "REFUNDED"],
    ];
    for (const [from, to] of allowed) expect(canTransition(from, to), `${from} -> ${to}`).toBe(true);
  });

  it("refuses illegal transitions, including payment and refund shortcuts", () => {
    const illegal: [OrderStatus, OrderStatus][] = [
      ["PENDING_PAYMENT", "SHIPPED"], ["PENDING_PAYMENT", "REFUNDED"], ["PENDING_PAYMENT", "DELIVERED"], ["PENDING_PAYMENT", "CANCELLED"],
      ["SHIPPED", "CANCELLED"], ["DELIVERED", "CANCELLED"], ["PARTIALLY_SHIPPED", "CANCELLED"], ["PARTIALLY_REFUNDED", "CANCELLED"], ["EXPIRED", "PAID"], ["FAILED", "EXPIRED"],
      ["PAID", "PENDING_PAYMENT"], ["PAID", "FAILED"], ["PAID", "REFUNDED"], ["PAID", "PARTIALLY_REFUNDED"],
      ["SUBMITTED_TO_SUPPLIER", "PAID"], ["SUBMITTED_TO_SUPPLIER", "REFUNDED"],
      ["ON_HOLD", "SHIPPED"], ["ON_HOLD", "REFUNDED"],
      ["SHIPPED", "PAID"], ["SHIPPED", "PENDING_PAYMENT"], ["DELIVERED", "SHIPPED"],
      ["PARTIALLY_REFUNDED", "SHIPPED"], ["PARTIALLY_REFUNDED", "DELIVERED"], ["PARTIALLY_REFUNDED", "PARTIALLY_REFUNDED"],
    ];
    for (const [from, to] of illegal) expect(canTransition(from, to), `${from} -> ${to}`).toBe(false);
  });

  it("treats FAILED, EXPIRED, REFUNDED and CANCELLED as terminal", () => {
    for (const terminal of ["FAILED", "EXPIRED", "REFUNDED", "CANCELLED"] as OrderStatus[]) {
      expect(ORDER_TRANSITIONS[terminal]).toEqual([]);
      for (const to of ALL) expect(canTransition(terminal, to)).toBe(false);
    }
  });

  it("never allows a self transition, and CANCELLED is reachable only before anything has shipped", () => {
    for (const s of ALL) expect(canTransition(s, s)).toBe(false);
    expect([...statesThatCanMoveTo("CANCELLED")].sort()).toEqual(["AWAITING_APPROVAL", "ON_HOLD", "PAID", "SUBMITTED_TO_SUPPLIER"]);
    expect([...statesThatCanMoveTo("EXPIRED")]).toEqual(["PENDING_PAYMENT"]);
  });

  it("only lets shipped states be refunded", () => {
    expect([...REFUNDABLE_STATUSES].sort()).toEqual(["DELIVERED", "PARTIALLY_REFUNDED", "PARTIALLY_SHIPPED", "SHIPPED"]);
    for (const s of REFUNDABLE_STATUSES) {
      expect(s === "PARTIALLY_REFUNDED" || canTransition(s, "REFUNDED")).toBe(true);
    }
    expect(canTransition("PAID", "REFUNDED")).toBe(false);
  });
});

describe("transitionOrder (database)", () => {
  it("moves an order and records one event", async () => {
    const o = await orderIn("PAID");
    const r = await transitionOrder(db, o.id, "SHIPPED", { type: "SHIPPED", message: "carrier scan" });
    expect(r).toMatchObject({ changed: true, from: "PAID", to: "SHIPPED" });
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("SHIPPED");
    const events = await db.orderEvent.findMany({ where: { orderId: o.id } });
    expect(events.map((e) => [e.type, e.message])).toEqual([["SHIPPED", "carrier scan"]]);
  });

  it("refuses an illegal move before writing anything", async () => {
    const o = await orderIn("PENDING_PAYMENT");
    await expect(transitionOrder(db, o.id, "SHIPPED", { message: "should not happen" })).rejects.toBeInstanceOf(IllegalOrderTransitionError);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PENDING_PAYMENT");
    expect(await db.orderEvent.count({ where: { orderId: o.id } })).toBe(0);
  });

  it("treats a same-state call as a no-op with no event", async () => {
    const o = await orderIn("SHIPPED");
    const r = await transitionOrder(db, o.id, "SHIPPED", { message: "again" });
    expect(r.changed).toBe(false);
    expect(await db.orderEvent.count({ where: { orderId: o.id } })).toBe(0);
  });

  it("lets exactly one of two concurrent writers win the same move", async () => {
    const o = await orderIn("PENDING_PAYMENT");
    const results = await Promise.all([
      transitionOrder(db, o.id, "PAID", { message: "first" }),
      transitionOrder(db, o.id, "PAID", { message: "second" }),
    ]);
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
    expect(await db.orderEvent.count({ where: { orderId: o.id } })).toBe(1);
  });
});
