-- Scale fixes justified by EXPLAIN ANALYZE on 1,000,000 simulated products (docs/testing/REPORT.md).
--
-- 1. Price sort ran a correlated MIN(Variant.priceCents) subquery for every product (950,000 index probes, then a
--    sort): 2.85 s. Product."minPriceCents" stores that minimum, kept exact by statement-level triggers on Variant,
--    and two partial indexes serve "price ascending" and "price descending" directly.
-- 2. The default order (trendScore DESC, id ASC) had only a single-column trendScore index, so deep pages sorted the
--    whole catalogue on disk (external merge, 31 MB): 1.4 s at offset 949,872. A matching composite partial index
--    turns that into an index-only scan.
-- 3. The price filter's EXISTS over Variant scanned all 1.33 M variant rows. A (priceCents, productId) index lets it
--    read only the variants in the requested range, index-only.
-- Written by hand (partial indexes and triggers are not expressible in schema.prisma; see the Product model).

ALTER TABLE "Product" ADD COLUMN "minPriceCents" INTEGER;

UPDATE "Product" p SET "minPriceCents" = m.min
FROM (SELECT "productId", MIN("priceCents") AS min FROM "Variant" GROUP BY "productId") m
WHERE m."productId" = p."id";

CREATE OR REPLACE FUNCTION product_min_price_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    UPDATE "Product" p SET "minPriceCents" = m.min
    FROM (SELECT ids.pid, (SELECT MIN(v."priceCents") FROM "Variant" v WHERE v."productId" = ids.pid) AS min
          FROM (SELECT DISTINCT "productId" AS pid FROM new_rows) ids) m
    WHERE p."id" = m.pid AND p."minPriceCents" IS DISTINCT FROM m.min;
  END IF;
  IF TG_OP = 'DELETE' OR TG_OP = 'UPDATE' THEN
    UPDATE "Product" p SET "minPriceCents" = m.min
    FROM (SELECT ids.pid, (SELECT MIN(v."priceCents") FROM "Variant" v WHERE v."productId" = ids.pid) AS min
          FROM (SELECT DISTINCT "productId" AS pid FROM old_rows) ids) m
    WHERE p."id" = m.pid AND p."minPriceCents" IS DISTINCT FROM m.min;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER "Variant_minPrice_ins" AFTER INSERT ON "Variant"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION product_min_price_sync();
CREATE TRIGGER "Variant_minPrice_upd" AFTER UPDATE ON "Variant"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION product_min_price_sync();
CREATE TRIGGER "Variant_minPrice_del" AFTER DELETE ON "Variant"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION product_min_price_sync();

CREATE INDEX "Product_published_minPrice_asc_idx" ON "Product" ("minPriceCents" ASC NULLS LAST, "id" ASC) WHERE "published";
CREATE INDEX "Product_published_minPrice_desc_idx" ON "Product" ("minPriceCents" DESC NULLS LAST, "id" ASC) WHERE "published";
CREATE INDEX "Product_published_trend_id_idx" ON "Product" ("trendScore" DESC, "id" ASC) WHERE "published";
CREATE INDEX "Variant_priceCents_productId_idx" ON "Variant" ("priceCents", "productId");
