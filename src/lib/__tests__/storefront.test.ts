import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { importFromSupplier } from "../automation/import";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { addToCart, getCartLines, setCartQuantity, toggleWishlist } from "../storefront/cart";
import { queryProducts } from "../storefront/search";

const URL = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";
const db = new PrismaClient({ datasources: { db: { url: URL } } });

beforeAll(async () => {
  await db.$connect();
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","WishlistItem","Review","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","ControlSettings","AuditLog","Refund","Customer" RESTART IDENTITY CASCADE`);
  await importFromSupplier(db, new MockSupplier(mockCatalog(120)), { pagesPerKeyword: 3, pageSize: 50 });
});
afterAll(async () => { await db.$disconnect(); });

describe("cart", () => {
  it("adds, merges, clamps and removes lines; ignores unavailable variants", async () => {
    const cart = "visitor-cart-1";
    const v = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } } });
    await addToCart(cart, v.id, 2);
    await addToCart(cart, v.id, 3);
    let lines = await getCartLines(cart);
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(5);
    await setCartQuantity(cart, v.id, 0);
    expect(await getCartLines(cart)).toHaveLength(0);
    const hidden = await db.variant.findFirstOrThrow({ where: { available: false } }).catch(() => null);
    if (hidden) await expect(addToCart(cart, hidden.id)).rejects.toThrow("unavailable");
  });

  it("returns no lines for a visitor without a cart cookie", async () => {
    expect(await getCartLines(null)).toEqual([]);
  });
});

describe("wishlist", () => {
  it("toggles on and off per visitor", async () => {
    const p = await db.product.findFirstOrThrow({ where: { published: true } });
    expect(await toggleWishlist("w-1", p.id)).toBe(true);
    expect(await toggleWishlist("w-1", p.id)).toBe(false);
    expect(await toggleWishlist("w-2", p.id)).toBe(true);
  });
});

describe("search and browse", () => {
  it("pages results without loading the whole catalogue and filters by category and price", async () => {
    const page1 = await queryProducts({ pageSize: 10, page: 1 });
    expect(page1.items).toHaveLength(10);
    expect(page1.pages).toBeGreaterThan(1);
    const page2 = await queryProducts({ pageSize: 10, page: 2 });
    expect(page2.items[0].id).not.toBe(page1.items[0].id);
    const tools = await queryProducts({ category: "tools", pageSize: 48 });
    expect(tools.items.every((i) => i.priceCents > 0)).toBe(true);
    const cheap = await queryProducts({ maxPrice: 1000, pageSize: 48 });
    expect(cheap.items.every((i) => i.priceCents <= 1000)).toBe(true);
  });

  it("matches title text case-insensitively", async () => {
    const p = await db.product.findFirstOrThrow({ where: { published: true } });
    const word = p.title.split(" ")[1];
    const r = await queryProducts({ q: word.toUpperCase(), pageSize: 48 });
    expect(r.items.some((i) => i.id === p.id)).toBe(true);
  });

  it("never returns unpublished products", async () => {
    const hidden = await db.product.findFirst({ where: { published: false } });
    const r = await queryProducts({ pageSize: 48 });
    if (hidden) expect(r.items.some((i) => i.id === hidden.id)).toBe(false);
  });
});

describe("verified purchaser reviews", () => {
  it("rule: a review needs a shipped/delivered order line for that product and email", async () => {
    const p = await db.product.findFirstOrThrow({ where: { published: true } });
    const v = await db.variant.findFirstOrThrow({ where: { productId: p.id } });
    const order = await db.order.create({
      data: { number: "SM-TEST-REVIEW", email: "buyer@example.com", status: "DELIVERED", subtotalCents: v.priceCents, totalCents: v.priceCents, shippingAddress: {},
        items: { create: [{ variantId: v.id, productId: p.id, quantity: 1, unitPriceCents: v.priceCents }] } },
    });
    const line = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    const eligible = await db.orderItem.findMany({ where: { productId: p.id, order: { email: "buyer@example.com", status: { in: ["SHIPPED", "DELIVERED", "PARTIALLY_SHIPPED"] } } }, select: { id: true } });
    expect(eligible.map((e) => e.id)).toContain(line.id);
    const stranger = await db.orderItem.findMany({ where: { productId: p.id, order: { email: "nobody@example.com", status: { in: ["SHIPPED", "DELIVERED"] } } } });
    expect(stranger).toHaveLength(0);
  });
});

describe("department listing threshold", () => {
  it("lists a department only once it has enough products to look stocked", async () => {
    const { isListedDepartment, MIN_LISTED_DEPARTMENT } = await import("../storefront/department-covers");
    expect(isListedDepartment(undefined)).toBe(false);
    expect(isListedDepartment({ slug: "toys", image: null, count: 1 })).toBe(false);
    expect(isListedDepartment({ slug: "toys", image: null, count: MIN_LISTED_DEPARTMENT - 1 })).toBe(false);
    expect(isListedDepartment({ slug: "jewelry", image: null, count: MIN_LISTED_DEPARTMENT })).toBe(true);
  });
});
