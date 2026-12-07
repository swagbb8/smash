import { parseFeed, rowsToProducts, type FeedMapping } from "./adapter";

// Helpers behind the field-mapping screen: validation, column discovery, and a dry-run preview.

export const MAPPING_FIELDS: { key: keyof FeedMapping; label: string; required?: boolean; help: string }[] = [
  { key: "idField", label: "Product ID", required: true, help: "Unique id per row (or per variant when grouping)" },
  { key: "titleField", label: "Title", required: true, help: "Product name" },
  { key: "priceField", label: "Cost price", required: true, help: "What the supplier charges you (not the retail price)" },
  { key: "stockField", label: "Stock", help: "Number, or text like in stock / out of stock" },
  { key: "imageField", label: "Main image URL", help: "HTTPS URL; several can be joined by | ; or ," },
  { key: "skuField", label: "SKU / variant id", help: "Used as the variant id when present" },
  { key: "categoryField", label: "Category", help: "Department or category text" },
  { key: "descriptionField", label: "Description", help: "" },
  { key: "brandField", label: "Brand", help: "" },
  { key: "weightField", label: "Weight (grams)", help: "" },
  { key: "groupField", label: "Group column (variants)", help: "Rows with the same value become variants of one product" },
  { key: "restrictedField", label: "Restricted flag", help: "Truthy value marks the item restricted" },
  { key: "recalledField", label: "Recalled flag", help: "Truthy value marks the item recalled" },
  { key: "upcField", label: "UPC / GTIN", help: "Barcode digits; used to match recall notices" },
  { key: "ingredientsField", label: "Ingredients", help: "Required for food, supplements, drinks and pet food" },
  { key: "allergensField", label: "Allergens", help: "Comma separated. An empty cell is not taken as 'none'" },
  { key: "netQuantityField", label: "Net quantity", help: "e.g. 16 oz (454 g)" },
  { key: "manufacturerField", label: "Manufacturer", help: "Manufacturer or importer name" },
  { key: "caffeineMgField", label: "Caffeine (mg per serving)", help: "Required for energy drinks" },
];

export const FEED_PRESETS: Record<string, { label: string; mapping: FeedMapping }> = {
  "google-merchant-xml": {
    label: "Google Merchant style XML (g: fields)",
    mapping: { format: "xml", listField: "item", idField: "g:id", titleField: "title", priceField: "g:price", stockField: "g:availability", imageField: "g:image_link", descriptionField: "description", brandField: "g:brand", categoryField: "g:product_type", skuField: "g:mpn", upcField: "g:gtin" },
  },
  "shopify-products-csv": {
    label: "Shopify product export CSV (variants grouped by Handle)",
    mapping: { format: "csv", idField: "Variant SKU", titleField: "Title", priceField: "Variant Price", stockField: "Variant Inventory Qty", imageField: "Image Src", groupField: "Handle", optionFields: ["Option1 Value", "Option2 Value"], skuField: "Variant SKU", brandField: "Vendor", categoryField: "Type", descriptionField: "Body (HTML)", weightField: "Variant Grams" },
  },
  "simple-csv": {
    label: "Simple CSV (sku, name, cost, qty, image)",
    mapping: { format: "csv", idField: "sku", titleField: "name", priceField: "cost", stockField: "qty", imageField: "image" },
  },
};

/** Returns human-readable problems; an empty list means the mapping is usable. */
export function validateMapping(m: unknown): string[] {
  const errs: string[] = [];
  if (!m || typeof m !== "object") return ["mapping must be an object"];
  const x = m as Record<string, unknown>;
  if (!["csv", "json", "xml"].includes(x.format as string)) errs.push("format must be csv, json or xml");
  for (const f of ["idField", "titleField", "priceField"]) if (typeof x[f] !== "string" || !(x[f] as string).trim()) errs.push(`${f} is required`);
  if (x.format === "xml" && !x.listField) errs.push("XML feeds need the repeating item tag (listField)");
  for (const [k, v] of Object.entries(x)) {
    if (k.endsWith("Field") && v !== undefined && typeof v !== "string") errs.push(`${k} must be text`);
  }
  if (x.priceMultiplier !== undefined && !(Number(x.priceMultiplier) > 0)) errs.push("priceMultiplier must be above 0");
  if (x.shippingUsd !== undefined && !(Number(x.shippingUsd) >= 0)) errs.push("shippingUsd must be 0 or more");
  return errs;
}

/** Builds a mapping from the mapping form: blank selections are dropped, numbers are coerced. */
export function mappingFromForm(f: Record<string, string>): FeedMapping {
  const m: Record<string, unknown> = { format: f.format || "csv" };
  for (const fld of MAPPING_FIELDS) { const v = (f[fld.key] ?? "").trim(); if (v) m[fld.key] = v; }
  if (f.listField?.trim()) m.listField = f.listField.trim();
  if (f.optionFields?.trim()) m.optionFields = f.optionFields.split(",").map((x) => x.trim()).filter(Boolean);
  if (f.imageSeparator) m.imageSeparator = f.imageSeparator;
  if (f.decimalComma === "on" || f.decimalComma === "true") m.decimalComma = true;
  if (f.priceMultiplier?.trim()) m.priceMultiplier = Number(f.priceMultiplier);
  if (f.shippingUsd?.trim()) m.shippingUsd = Number(f.shippingUsd);
  if (f.stockDefault?.trim()) m.stockDefault = Number(f.stockDefault);
  const errs = validateMapping(m);
  if (errs.length) throw new Error(errs.join("; "));
  return m as unknown as FeedMapping;
}

export interface FeedPreview {
  columns: string[];
  rowCount: number;
  validProducts: number;
  skippedRows: number;
  sample: { id: string; title: string; costCents: number; stock: number; variants: number; images: number }[];
  problems: string[];
}

/** Reads columns from raw feed text without needing a complete mapping. */
export function feedColumns(text: string, format: FeedMapping["format"], listField?: string): string[] {
  const rows = parseFeed(text, { format, listField, idField: "", titleField: "", priceField: "" });
  return rows.length ? Object.keys(rows[0]) : [];
}

export function previewFeed(text: string, m: FeedMapping, limit = 5): FeedPreview {
  const problems = validateMapping(m);
  const rows = parseFeed(text, m);
  const columns = rows.length ? Object.keys(rows[0]) : [];
  for (const f of ["idField", "titleField", "priceField", "stockField", "imageField", "groupField"] as const) {
    const col = m[f];
    if (col && columns.length && !columns.includes(col)) problems.push(`column "${col}" (${f}) is not in the feed`);
  }
  const { products, skipped } = rowsToProducts(rows, m);
  if (rows.length && products.length === 0) problems.push("no row produced a valid product; check the id, title and price columns");
  return {
    columns, rowCount: rows.length, validProducts: products.length, skippedRows: skipped, problems,
    sample: products.slice(0, limit).map((p) => ({ id: p.externalId, title: p.title, costCents: p.variants[0].costCents, stock: p.variants.reduce((n, v) => n + v.stock, 0), variants: p.variants.length, images: p.imageUrls.length })),
  };
}
