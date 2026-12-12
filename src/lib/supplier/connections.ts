import { ProdigiAdapter, type ProdigiTemplate } from "./prodigi/adapter";
import { cjWarehouseCountry } from "./registry";
import type { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson, maskedPreview } from "../security/secrets";
import { definitionFor, type SupplierDefinition } from "./definitions";
import { testCJCredentials } from "./cj/credentials";
import { CJClient } from "./cj/client";
import { CJAdapter } from "./cj/adapter";
import { GenericFeedAdapter, type FeedMapping } from "./feed/adapter";
import { validateMapping } from "./feed/mapping";
import { PrintfulAdapter } from "./printful/adapter";
import { PrintifyAdapter } from "./printify/adapter";
import { BigBuyAdapter } from "./bigbuy/adapter";
import { SuplifulAdapter } from "./supliful/adapter";
import { AliExpressAdapter, authoriseUrl, exchangeAuthCode, refreshAccessToken } from "./aliexpress/adapter";
import { MockSupplier } from "./mock/adapter";
import type { SupplierAdapter } from "./types";
import { importFromSupplier, type ImportReport } from "../automation/import";

export type HonestStatus = "Not connected" | "Connected-untested" | "Verified" | "Test failed";

/**
 * Verified only when a test against the supplier's real API has passed (the DB flag is set solely by testConnection).
 * Saved credentials alone are "Connected-untested"; nothing is "Verified" because code exists.
 */
export function honestStatus(connectionStatus: string, kind: string): HonestStatus {
  if (kind === "MOCK") return "Verified";
  if (connectionStatus === "CONNECTED") return "Verified";
  if (connectionStatus === "ERROR") return "Test failed";
  if (connectionStatus === "CREDENTIALS_SAVED") return "Connected-untested";
  return "Not connected";
}

const flag = (v: string | undefined) => v?.trim().toLowerCase() === "true";
/** How each built supplier is paid, from its own documentation (see definitions.ts notes). */
const DEFAULT_FUNDING: Record<string, "PREPAID_MANUAL_TOPUP" | "CARD_AUTO_BILLING" | "MANUAL_PAYMENT"> = {
  cj: "PREPAID_MANUAL_TOPUP", printful: "CARD_AUTO_BILLING", printify: "CARD_AUTO_BILLING", prodigi: "CARD_AUTO_BILLING",
};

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
  /** Honest label: Not connected | Connected-untested | Verified | Test failed. */
  status: HonestStatus;
  docsUrl?: string;
  ownerSteps: string[];
  /** AliExpress only: the page where the owner approves the app (shown once the App Key is saved). */
  authoriseUrl?: string;
  rateLimit?: string;
  implementation: string;
  departments: string[];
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
  if (code === "bigbuy" && !(Number(next.fxRate) > 0)) throw new Error("EUR to USD rate must be a positive number");
  if (code === "supliful" && next.shippingEstimateUsd && !(Number(next.shippingEstimateUsd) >= 0)) throw new Error("shipping estimate must be a number");
  if (input.feedMapping !== undefined && input.feedMapping.trim() !== "") {
    if (def.adapter !== "generic-feed") throw new Error("field mapping applies to feed connectors only");
    const errs = validateMapping(JSON.parse(input.feedMapping)); // JSON.parse throws on invalid JSON
    if (errs.length) throw new Error(`field mapping: ${errs.join("; ")}`);
    next.feedMapping = input.feedMapping;
  }
  const supplier = await db.supplier.upsert({
    where: { code },
    update: { name: def.name, kind: def.kind, encryptedCredentials: encryptJson(next), connectionStatus: "CREDENTIALS_SAVED", lastTestAt: null, lastTestMessage: null, enabled: false },
    create: { code, name: def.name, kind: def.kind, encryptedCredentials: encryptJson(next), connectionStatus: "CREDENTIALS_SAVED", enabled: false, fundingType: DEFAULT_FUNDING[code] ?? "MANUAL_PAYMENT" },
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
    return new CJAdapter(new CJClient({ apiKey: bundle.apiKey, requestsPerSecond: 1, fetchImpl: fetchImpl as never }), cjWarehouseCountry(process.env.CJ_COUNTRY_CODE));
  }
  if (def.code === "aliexpress") {
    if (!bundle.appKey || !bundle.appSecret) return null;
    const token = await aliexpressToken(db, bundle, fetchImpl);
    if (!token) return null;
    return new AliExpressAdapter({ appKey: bundle.appKey, appSecret: bundle.appSecret, accessToken: token, fetchImpl });
  }
  if (def.code === "printful") {
    if (!bundle.token) return null;
    return new PrintfulAdapter({ token: bundle.token, storeId: bundle.storeId, autoConfirm: flag(bundle.autoConfirm), fetchImpl });
  }
  if (def.code === "printify") {
    if (!bundle.token) return null;
    return new PrintifyAdapter({ token: bundle.token, shopId: bundle.shopId, autoSubmit: flag(bundle.autoSubmit), fetchImpl });
  }
  if (def.code === "bigbuy") {
    if (!bundle.apiKey) return null;
    return new BigBuyAdapter({ apiKey: bundle.apiKey, fxRate: Number(bundle.fxRate), sandbox: flag(bundle.sandbox), allowOrders: flag(bundle.allowOrders), quotePostcode: bundle.quotePostcode, fetchImpl });
  }
  if (def.code === "supliful") {
    if (!bundle.apiKey) return null;
    return new SuplifulAdapter({ apiKey: bundle.apiKey, allowOrders: flag(bundle.allowOrders), testMode: flag(bundle.testMode), shippingEstimateUsd: bundle.shippingEstimateUsd ? Number(bundle.shippingEstimateUsd) : undefined, fetchImpl });
  }
  if (def.code === "prodigi") {
    if (!bundle.apiKey) return null;
    let templates: ProdigiTemplate[] = [];
    try { templates = bundle.templates ? JSON.parse(bundle.templates) as ProdigiTemplate[] : []; } catch { throw new Error("Prodigi designs are not valid JSON"); }
    return new ProdigiAdapter({ apiKey: bundle.apiKey, sandbox: bundle.sandbox === undefined || bundle.sandbox === "" ? true : flag(bundle.sandbox), allowOrders: flag(bundle.allowOrders), templates, fetchImpl });
  }
  if (def.adapter === "generic-feed") {
    if (!bundle.feedUrl || !bundle.feedMapping) return null;
    const mapping = JSON.parse(bundle.feedMapping) as FeedMapping;
    return new GenericFeedAdapter(code, def.name, bundle.feedUrl, mapping, bundle.authHeader, fetchImpl);
  }
  return null; // planned adapters are not implemented yet
}

const DAY = 24 * 3600_000;

/**
 * Returns a usable AliExpress access token. A newly pasted authorisation code is swapped for a token once; a token
 * close to expiry is renewed with its refresh token. New tokens are stored encrypted with the other credentials.
 */
async function aliexpressToken(db: PrismaClient, bundle: Bundle, fetchImpl?: typeof fetch): Promise<string | null> {
  const creds = { appKey: bundle.appKey, appSecret: bundle.appSecret, fetchImpl };
  const save = async (t: { accessToken: string; refreshToken?: string; expiresAt?: number; refreshExpiresAt?: number }, extra: Bundle = {}) => {
    const next: Bundle = { ...bundle, ...extra, accessToken: t.accessToken };
    if (t.refreshToken) next.refreshToken = t.refreshToken;
    if (t.expiresAt) next.tokenExpiresAt = String(t.expiresAt); else delete next.tokenExpiresAt;
    if (t.refreshExpiresAt) next.refreshExpiresAt = String(t.refreshExpiresAt);
    await db.supplier.update({ where: { code: "aliexpress" }, data: { encryptedCredentials: encryptJson(next) } });
    Object.assign(bundle, next);
    return t.accessToken;
  };
  if (bundle.authCode && bundle.authCode !== bundle.usedAuthCode) {
    const t = await exchangeAuthCode({ ...creds, code: bundle.authCode });
    await db.auditLog.create({ data: { actor: "system", action: "supplier.token.created", detail: { code: "aliexpress" } } });
    return save(t, { usedAuthCode: bundle.authCode });
  }
  const expiresAt = Number(bundle.tokenExpiresAt) || 0;
  if (bundle.accessToken && (!expiresAt || expiresAt - Date.now() > DAY)) return bundle.accessToken;
  const refreshOk = bundle.refreshToken && (!Number(bundle.refreshExpiresAt) || Number(bundle.refreshExpiresAt) > Date.now());
  if (refreshOk) {
    try {
      return await save(await refreshAccessToken({ ...creds, refreshToken: bundle.refreshToken }));
    } catch (e) {
      if (bundle.accessToken && expiresAt > Date.now()) return bundle.accessToken; // still valid; try again next time
      throw e;
    }
  }
  return bundle.accessToken && expiresAt > Date.now() ? bundle.accessToken : null;
}

/** The callback address AliExpress sends the owner back to after approving the app. */
export function aliexpressRedirectUri(): string {
  const site = (process.env.NEXT_PUBLIC_SITE_URL || "https://example.invalid").replace(/\/$/, "");
  return `${site}/admin/connections`;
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
    } else if (def.adapter !== "planned") {
      const adapter = await buildAdapterFor(db, code, fetchImpl);
      if (!adapter) throw new Error(def.adapter === "generic-feed" ? "feed URL and field mapping are required" : "required credentials are missing");
      if (!adapter.probeConnection) throw new Error("this adapter has no read-only connection probe");
      const r = await adapter.probeConnection();
      ok = r.ok; message = r.message;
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
    data: { connectionStatus: ok ? "CONNECTED" : "ERROR", lastTestOk: ok, lastTestAt: new Date(), lastTestMessage: message.slice(0, 500), enabled: ok ? undefined : false },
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
  const resumable = !!adapter.listCatalogPage;
  const report = await importFromSupplier(db, adapter, {
    pagesPerKeyword: resumable ? undefined : 1,
    pageSize: 50,
    deadline: resumable ? Date.now() + 10 * 60_000 : undefined,
  });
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
      status: honestStatus(row?.connectionStatus ?? "NOT_CONFIGURED", def.kind),
      docsUrl: def.docsUrl,
      ownerSteps: def.ownerSteps ?? [],
      authoriseUrl: def.code === "aliexpress" && bundle.appKey ? authoriseUrl(bundle.appKey, aliexpressRedirectUri()) : undefined,
      rateLimit: def.rateLimit,
      implementation: def.implementation ?? (def.kind === "MOCK" ? "none" : "none"),
      departments: def.departments ?? [],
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

/** Downloads the saved feed (hardened fetch) so the mapping screen can list columns and preview. */
export async function loadFeedText(db: PrismaClient, code: string, fetchImpl?: typeof fetch): Promise<string> {
  const def = definitionFor(code);
  if (!def || def.adapter !== "generic-feed") throw new Error("not a feed connector");
  const bundle = await readBundle(db, code);
  if (!bundle.feedUrl) throw new Error("save the feed URL first");
  const { safeFeedFetch, checkFeedUrl } = await import("./feed/safe-fetch");
  checkFeedUrl(bundle.feedUrl);
  const f = (fetchImpl as unknown as (u: string, i?: RequestInit) => Promise<Response>) ?? safeFeedFetch;
  const res = await f(bundle.feedUrl, { headers: bundle.authHeader ? { Authorization: bundle.authHeader } : {} });
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  return res.text();
}

export async function readSavedMapping(db: PrismaClient, code: string): Promise<FeedMapping | null> {
  const b = await readBundle(db, code);
  return b.feedMapping ? (JSON.parse(b.feedMapping) as FeedMapping) : null;
}
