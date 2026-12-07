import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { importFromSupplier } from "../automation/import";
import { dedupeKey, titleSimilarity } from "../commerce/catalog-rules";
import type {
  FreightQuote, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
  SupplierProductDetail, SupplierProductSummary, SupplierTracking,
} from "../supplier/types";

const URL = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";
const db = new PrismaClient({ datasources: { db: { url: URL } } });

/** One supplier account serving a fixed list of listings on its first page. Never contacts a real supplier. */
class ListingSupplier implements SupplierAdapter {
  readonly supportsNeutralPackaging = false;
  constructor(readonly code: string, readonly name: string, private readonly listings: SupplierProductDetail[]) {}
  async searchProducts(q: { page: number }): Promise<SupplierProductSummary[]> {
    return q.page === 1 ? this.listings.map((l) => ({ externalId: l.externalId, title: l.title, imageUrls: l.imageUrls, sellPriceCents: l.sellPriceCents })) : [];
  }
  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    return this.listings.find((l) => l.externalId === externalId) ?? null;
  }
  async getFreight(): Promise<FreightQuote[]> {
    return [{ method: "Standard", costCents: 300, minDays: 5, maxDays: 10 }];
  }
  async createOrder(_req: SupplierOrderRequest): Promise<SupplierOrderResult> { throw new Error("not used in this test"); }
  async getTracking(_id: string): Promise<SupplierTracking | null> { return null; }
  async cancelOrder(_id: string): Promise<void> {}
}

function listing(externalId: string, title: string, brand: string): SupplierProductDetail {
  return {
    externalId, title, brand, description: `${title}.`, imageUrls: [`https://img.example.com/${externalId}.jpg`],
    sellPriceCents: 2500, restricted: false, recalled: false, category: "Kitchen", // compliance holds products with no mapped category
    variants: [{ externalVariantId: `${externalId}-v1`, optionLabel: "Standard", costCents: 500, stock: 40 }],
  };
}

beforeAll(async () => {
  await db.$connect();
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","WishlistItem","Review","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","ControlSettings","AuditLog","Refund","Customer" RESTART IDENTITY CASCADE`);
});
afterAll(async () => { await db.$disconnect(); });

describe("duplicate detection rules", () => {
  it("gives one key to the same product written differently: word order, punctuation, case, stopwords", () => {
    expect(dedupeKey("Ceramic Coffee Mug, 12oz!", "Kestrel")).toBe(dedupeKey("Mug - coffee ceramic 12oz (new)", "kestrel"));
  });

  it("gives different keys to the same product in different sizes", () => {
    expect(dedupeKey("Ceramic Coffee Mug 12oz", "Kestrel")).not.toBe(dedupeKey("Ceramic Coffee Mug 16oz", "Kestrel"));
    expect(dedupeKey("Cotton Hoodie M", "Harbor")).not.toBe(dedupeKey("Cotton Hoodie XL", "Harbor"));
  });

  it("scores near-identical titles with different sizes as not the same product", () => {
    // Plain Jaccard gives 0.6 here (3 shared of 5 tokens), which a 0.6 threshold would merge.
    expect(titleSimilarity("Ceramic Coffee Mug 12oz", "Ceramic Coffee Mug 16oz")).toBe(0);
    expect(titleSimilarity("Cotton Hoodie M", "Cotton Hoodie XL")).toBe(0);
    // A size missing on one side is not enough evidence to merge either.
    expect(titleSimilarity("Ceramic Coffee Mug 12oz", "Ceramic Coffee Mug")).toBe(0);
  });

  it("still scores the same size written with and without a space as the same", () => {
    expect(titleSimilarity("Ceramic Coffee Mug 12oz", "Ceramic Coffee Mug 12 oz")).toBe(1);
  });
});

describe("supplier listings of one product map to one Product", () => {
  it("merges the same product from two suppliers and keeps a second product for another size", async () => {
    const alpha = new ListingSupplier("alpha", "Alpha Supply", [listing("A-1", "Ceramic Coffee Mug 12oz", "Kestrel")]);
    const beta = new ListingSupplier("beta", "Beta Supply", [listing("B-7", "Mug, Coffee - ceramic 12oz (new)", "Kestrel")]);
    const gamma = new ListingSupplier("gamma", "Gamma Supply", [listing("G-3", "Ceramic Coffee Mug 16oz", "Kestrel")]);

    const first = await importFromSupplier(db, alpha, {});
    expect(first.published).toBe(1);

    const second = await importFromSupplier(db, beta, {});
    expect(second.merged).toBe(1);

    const twelve = await db.product.findMany({ where: { dedupeKey: dedupeKey("Ceramic Coffee Mug 12oz", "Kestrel") }, include: { listings: { include: { supplier: true } } } });
    expect(twelve).toHaveLength(1);
    expect(twelve[0].listings.map((l) => l.supplier.code).sort()).toEqual(["alpha", "beta"]);

    await importFromSupplier(db, gamma, {});
    const all = await db.product.findMany({ select: { title: true } });
    expect(all).toHaveLength(2);
    expect(all.map((p) => p.title).sort()).toEqual(["Ceramic Coffee Mug 12oz", "Ceramic Coffee Mug 16oz"]);
  });
});
