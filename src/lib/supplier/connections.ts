import type { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson, maskedPreview } from "../security/secrets";
import { definitionFor, type SupplierDefinition } from "./definitions";
import { testCJCredentials } from "./cj/credentials";
import { CJClient } from "./cj/client";
import { CJAdapter } from "./cj/adapter";
import { GenericFeedAdapter, type FeedMapping } from "./feed/adapter";
import { MockSupplier } from "./mock/adapter";
import type { SupplierAdapter } from "./types";
import { importFromSupplier, type ImportReport } from "../automation/import";

export const SYNC_INTERVALS = [0, 15, 60, 360, 1440] as const;

export interface ConnectionView {
  code: string;
  name: string;
  kind: string;
  adapter: SupplierDefinition["adapter"];
  registrationUrl: string | null;
  subscriptionCost: string;
  notes: string;
  credentials: { key: string; label: string; help?: string; secret: boolean; saved: boolean; preview?: string }[];
  connectionStatus: string;
  enabled: boolean;
  lastTestAt: string | null;
  lastTestMessage: string | null;
  autoSyncMinutes: number;
  lastImportAt: string | null;
  lastImportSummary: string | null;
  availableProductCount: number;
}

type Bundle = Record<string, string>;

async function readBundle(db: PrismaClient, code: string): Promise<Bundle> {
  const row = await db.supplier.findUnique({ where: { code } });
  if (!row?.encryptedCredentials) return {};
  return decryptJson(row.encryptedCredentials);
}

/** Save credentials. Secret values are encrypted; the browser never receives them back. */
export async function saveCredentials(db: PrismaClient, code: string, input: Bundle) {
  const def = definitionFor(code);
  if (!def) throw new Error(`unknown supplier ${code}`);
  if (def.kind === "MOCK") throw new Error("sandbox takes no credentials");
  const existing = await readBundle(db, code);
  const next: Bundle = { ...existing };
  for (const f of def.credentials) {
    const v = (input[f.key] ?? "").trim();
    if (v) next[f.key] = v; // blank = keep the existing secret
  }
  for (const f of def.credentials) {
    if (!f.optional && !next[f.key]) throw new Error(`${f.label} is required`);
  }
  if (input.feedMapping !== undefined) {
    if (def.adapter !== "generic-feed") throw new Error("field mapping applies to feed connectors only");
    JSON.parse(input.feedMapping); // throws on invalid JSON
    next.feedMapping = input.feedMapping;
  }
  const supplier = await db.supplier.upsert({
    where: { code },
    update: { name: def.name, kind: def.kind, encryptedCredentials: encryptJson(next), connectionStatus: "CREDENTIALS_SAVED", lastTestAt: null, lastTestMessage: null, enabled: false },
    create: { code, name: def.name, kind: def.kind, encryptedCredentials: encryptJson(next), connectionStatus: "CREDENTIALS_SAVED", enabled: false },
  });
  await db.auditLog.create({ data: { actor: "owner", action: "supplier.credentials.saved", detail: { code, fields: Object.keys(next) } } });
  return supplier;
}

/** Builds the adapter a supplier's saved configuration describes. Returns null if the adapter is not implemented. */
export async function buildAdapterFor(db: PrismaClient, code: string, fetchImpl?: typeof fetch): Promise<SupplierAdapter | null> {
  const def = definitionFor(code);
  if (!def) return null;
  if (def.kind === "MOCK" || def.adapter === "sandbox") return new MockSupplier([]);
  const bundle = await readBundle(db, code);
  if (def.code === "cj") {
    if (!bundle.apiKey) return null;
    return new CJAdapter(new CJClient({ apiKey: bundle.apiKey, requestsPerSecond: 1, fetchImpl: fetchImpl as never }), "US");
  }
  if (def.adapter === "generic-feed") {
    if (!bundle.feedUrl || !bundle.feedMapping) return null;
    const mapping = JSON.parse(bundle.feedMapping) as FeedMapping;
    return new GenericFeedAdapter(code, def.name, bundle.feedUrl, mapping, bundle.authHeader, fetchImpl);
  }
  return null; // planned adapters are not implemented yet
}

/**
 * Runs a connection test. Only a successful test can move a supplier to CONNECTED.
 * Planned adapters report that they cannot be tested rather than pretending success.
 */
export async function testConnection(db: PrismaClient, code: string, fetchImpl?: typeof fetch) {
  const def = definitionFor(code);
  if (!def) throw new Error(`unknown supplier ${code}`);
  let ok = false;
  let message: string;
  try {
    if (def.kind === "MOCK") { ok = true; message = "Sandbox is always available (test data only)"; }
    else if (def.code === "cj") {
      const bundle = await readBundle(db, code);
      const r = await testCJCredentials(bundle.apiKey ?? "", fetchImpl);
      ok = r.ok; message = r.message;
    } else if (def.adapter === "generic-feed") {
      const adapter = await buildAdapterFor(db, code, fetchImpl);
      if (!adapter) throw new Error("feed URL and field mapping are required");
      const products = await (adapter as GenericFeedAdapter).load();
      ok = products.length > 0;
      message = ok ? `Feed readable: ${products.length} valid products` : "Feed read but no valid products found; check the field mapping";
    } else {
      ok = false;
      message = "No adapter is implemented for this supplier yet. It cannot be connected or tested.";
    }
  } catch (e) {
    ok = false;
    message = (e as Error).message;
  }
  await db.supplier.updateMany({
    where: { code },
    data: { connectionStatus: ok ? "CONNECTED" : "ERROR", lastTestAt: new Date(), lastTestMessage: message.slice(0, 500), enabled: ok ? undefined : false },
  });
  await db.auditLog.create({ data: { actor: "owner", action: "supplier.test", detail: { code, ok } } });
  return { ok, message };
}

export async function setEnabled(db: PrismaClient, code: string, enabled: boolean) {
  const row = await db.supplier.findUnique({ where: { code } });
  if (!row) throw new Error("connect this supplier first");
  if (enabled && row.connectionStatus !== "CONNECTED" && row.kind !== "MOCK") {
    throw new Error("a successful connection test is required before enabling");
  }
  await db.supplier.update({ where: { code }, data: { enabled } });
  await db.auditLog.create({ data: { actor: "owner", action: enabled ? "supplier.enabled" : "supplier.disabled", detail: { code } } });
}

export async function setAutoSync(db: PrismaClient, code: string, minutes: number) {
  if (!(SYNC_INTERVALS as readonly number[]).includes(minutes)) throw new Error("unsupported sync interval");
  await db.supplier.update({ where: { code }, data: { autoSyncMinutes: minutes } });
}

/** Imports a connected supplier's catalogue and records the summary the dashboard shows. */
export async function runImport(db: PrismaClient, code: string, fetchImpl?: typeof fetch): Promise<ImportReport> {
  const row = await db.supplier.findUnique({ where: { code } });
  if (!row) throw new Error("connect this supplier first");
  if (!row.enabled && row.kind !== "MOCK") throw new Error("enable this supplier before importing");
  const adapter = await buildAdapterFor(db, code, fetchImpl);
  if (!adapter) throw new Error("no adapter available for this supplier");
  const report = await importFromSupplier(db, adapter, { pagesPerKeyword: 1, pageSize: 50 });
  const published = await db.supplierListing.count({ where: { supplierId: row.id, status: "PUBLISHED" } });
  const summary = `scanned ${report.scanned}, published ${report.published}, excluded ${report.excluded}, errors ${report.errors.length}`;
  await db.supplier.update({
    where: { code },
    data: { lastImportAt: new Date(), lastImportSummary: summary, availableProductCount: published },
  });
  return report;
}

/**
 * Non-secret values shown back to the owner. A URL's query string often carries a private token, so only the
 * origin and path are shown when there is one. Other values are shown as stored.
 */
export function displayPreview(value: string | undefined): string | undefined {
  if (!value) return value;
  try {
    const u = new URL(value);
    return u.search ? `${u.origin}${u.pathname}?••••` : value;
  } catch {
    return value;
  }
}

export async function connectionViews(db: PrismaClient): Promise<ConnectionView[]> {
  const { SUPPLIER_DEFINITIONS } = await import("./definitions");
  const rows = await db.supplier.findMany();
  return Promise.all(SUPPLIER_DEFINITIONS.map(async (def) => {
    const row = rows.find((r) => r.code === def.code);
    const bundle = row?.encryptedCredentials ? decryptJson(row.encryptedCredentials) : {};
    const masked = maskedPreview(bundle);
    return {
      code: def.code,
      name: def.name,
      kind: def.kind,
      adapter: def.adapter,
      registrationUrl: def.registrationUrl,
      subscriptionCost: def.subscriptionCost,
      notes: def.notes,
      credentials: def.credentials.map((f) => ({
        key: f.key, label: f.label, help: f.help, secret: f.secret,
        saved: !!bundle[f.key], preview: f.secret ? masked[f.key] : displayPreview(bundle[f.key]),
      })),
      connectionStatus: def.kind === "MOCK" ? "CONNECTED" : row?.connectionStatus ?? "NOT_CONFIGURED",
      enabled: row?.enabled ?? def.kind === "MOCK",
      lastTestAt: row?.lastTestAt?.toISOString() ?? null,
      lastTestMessage: row?.lastTestMessage ?? null,
      autoSyncMinutes: row?.autoSyncMinutes ?? 0,
      lastImportAt: row?.lastImportAt?.toISOString() ?? null,
      lastImportSummary: row?.lastImportSummary ?? null,
      availableProductCount: row?.availableProductCount ?? 0,
    };
  }));
}
