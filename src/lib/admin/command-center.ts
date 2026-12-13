import type { PrismaClient } from "@prisma/client";
import { sellableProductWhere } from "../storefront/visibility";
import { stripeMode } from "../payments/stripe";
import { ledgerStripe, stripeFigures } from "../finance/sweep";
import { ownerEarnings } from "../finance/earnings";
import { getPayoutSettings, payoutPreview, type PayoutAccount } from "../finance/payouts";
import { supplierFunding } from "../finance/wallet-forecast";
import { businessFunds } from "../finance/business-funds";
import { getAutomationSettings } from "../automation/limits";
import { CJ_WALLET_URL } from "../automation/supplier-payments";

export const LINKS = {
  githubSecrets: "https://github.com/swagbb8/smash/settings/secrets/actions/new",
  githubImport: "https://github.com/swagbb8/smash/actions/workflows/import.yml",
  githubDiagnose: "https://github.com/swagbb8/smash/actions/workflows/diagnose.yml",
  neon: "https://console.neon.tech/",
  cjApiKey: "https://www.cjdropshipping.com/my.html#/authorize/API",
  cjWallet: CJ_WALLET_URL,
  stripe: "https://dashboard.stripe.com/",
} as const;

export type OwnerAction = { id: string; title: string; why: string; href: string; button: string; external: boolean };

/** Everything the phone dashboard shows, from the database plus read-only supplier and Stripe state. No secrets. */
export async function commandCenter(db: PrismaClient, now = new Date()) {
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000);
  const [settings, controls, liveProducts, suppliers, ordersByStatus, owed, profit, openAlerts, nightly, dbSize, jobs] = await Promise.all([
    getAutomationSettings(db),
    db.controlSettings.findUnique({ where: { id: "singleton" } }),
    db.product.count({ where: sellableProductWhere() }),
    db.supplier.findMany({ where: { code: { not: "mock" } }, select: { code: true, name: true, enabled: true, connectionStatus: true, walletCents: true, walletCheckedAt: true }, orderBy: { code: "asc" } }),
    db.order.groupBy({ by: ["status"], _count: { _all: true } }),
    db.supplierOrder.groupBy({ by: ["paymentStatus"], where: { paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS", "MANUAL", "PAYING", "PAYMENT_UNKNOWN"] } }, _sum: { costCents: true }, _count: { _all: true } }),
    db.orderProfit.aggregate({ where: { estimatedAt: { gte: monthAgo } }, _sum: { estRevenueCents: true, estProfitCents: true }, _count: { _all: true } }),
    db.automationAlert.count({ where: { resolvedAt: null } }),
    db.discoveryCursor.findFirst({ where: { updatedAt: { gte: new Date(now.getTime() - 36 * 3_600_000) } }, select: { updatedAt: true } }),
    db.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`,
    db.jobState.findMany({ select: { job: true, paused: true, lastSuccessAt: true, lastStatus: true } }),
  ]);
  const connected = suppliers.filter((s) => s.enabled && s.connectionStatus === "CONNECTED");
  const cj = suppliers.find((s) => s.code === "cj");
  const owedCents = owed.reduce((n, r) => n + (r._sum.costCents ?? 0), 0);
  const mode = stripeMode();
  const dbBytes = Number(dbSize[0]?.size ?? 0);

  const actions: OwnerAction[] = [];
  if (!nightly) actions.push({ id: "github", title: "Turn on the nightly import", why: "Add DATABASE_URL and CJ_API_KEY as GitHub secrets. It then adds products every night for free, without Claude.", href: LINKS.githubSecrets, button: "Open GitHub secrets", external: true });
  if (mode === "none" || (mode === "test" && !controls?.liveCheckoutEnabled)) actions.push({ id: "stripe", title: "Finish Stripe activation", why: "Stripe needs your identity, bank and 2-step login before live payments. Only you can enter those.", href: LINKS.stripe, button: "Open Stripe", external: true });
  if (cj && cj.walletCents !== null && cj.walletCents < settings.supplierReserveCents + owedCents) actions.push({ id: "wallet", title: "Top up the CJ wallet", why: `Wallet $${((cj.walletCents ?? 0) / 100).toFixed(2)} is below what's owed plus your $${(settings.supplierReserveCents / 100).toFixed(2)} reserve.`, href: LINKS.cjWallet, button: "Open CJ wallet", external: true });
  if (openAlerts > 0) actions.push({ id: "alerts", title: `${openAlerts} problem${openAlerts === 1 ? "" : "s"} to look at`, why: "Automation found things that need a decision.", href: "/admin/automation#alerts", button: "View problems", external: false });

  const money = await moneyPanel(db, { liveCheckoutEnabled: !!controls?.liveCheckoutEnabled }, now);

  const funding = await supplierFunding(db, "cj", now);
  const business = { funds: await businessFunds(db, "LIVE"), settings, bank: await db.financeConnection.findUnique({ where: { code: "mercury" }, select: { status: true, accountName: true, checkedAt: true, lastError: true } }), issuing: await db.financeConnection.findUnique({ where: { code: "stripe-issuing" }, select: { status: true, checkedAt: true, availableCents: true, lastError: true } }), cards: await db.issuingCard.findMany({ select: { supplierCode: true, last4: true, status: true } }), hasOpening: !!(await db.journalEntry.findFirst({ where: { source: "bank:opening", mode: "LIVE" }, select: { id: true } })), waiting: await db.orderEvent.count({ where: { type: "SUPPLIER_HELD", message: { contains: "waiting for business money" }, createdAt: { gte: new Date(now.getTime() - 3 * 86_400_000) }, order: { status: "PAID" } } }) };
  return {
    money,
    funding,
    business,
    killed: !!controls?.emergencyShutdown,
    liveCheckout: !!controls?.liveCheckoutEnabled,
    supplierOrders: !!controls?.supplierOrdersEnabled,
    autoPay: settings.autoPaySupplierOrders,
    reserveCents: settings.supplierReserveCents,
    liveProducts,
    suppliers: { all: suppliers.length, connected: connected.length, list: suppliers },
    cjWalletCents: cj?.walletCents ?? null,
    cjWalletCheckedAt: cj?.walletCheckedAt ?? null,
    owed: { cents: owedCents, count: owed.reduce((n, r) => n + r._count._all, 0) },
    orders: Object.fromEntries(ordersByStatus.map((r) => [r.status, r._count._all])) as Record<string, number>,
    last30: { orders: profit._count._all, revenueCents: profit._sum.estRevenueCents ?? 0, profitCents: profit._sum.estProfitCents ?? 0 },
    stripeMode: mode,
    openAlerts,
    nightlyRanAt: nightly?.updatedAt ?? null,
    dbBytes,
    dbCapBytes: 1024 * 1024 * 1024,
    jobs,
    actions,
    newToday: await db.product.count({ where: { ...sellableProductWhere(), createdAt: { gte: dayAgo } } }),
  };
}

/**
 * Owner money view: every figure kept separate (revenue, estimated and reconciled profit, Stripe settled and pending,
 * wallets, capital, liabilities, eligible and actually distributed), plus the payout preview. Read-only.
 */
export async function moneyPanel(db: PrismaClient, controls: { liveCheckoutEnabled: boolean }, now = new Date()) {
  const s = ledgerStripe(controls);
  const mode = s?.mode ?? "TEST";
  const settings = await getPayoutSettings(db);
  const figures = s ? await stripeFigures(s.stripe) : null;
  const account: PayoutAccount | null = s ? await s.stripe.accounts.retrieveCurrent().then((a) => a as PayoutAccount).catch(() => null) : null;
  const earnings = await ownerEarnings(db, mode, figures, settings, now);
  const killed = !!(await db.controlSettings.findUnique({ where: { id: "singleton" }, select: { emergencyShutdown: true } }))?.emergencyShutdown;
  const preview = await payoutPreview(db, earnings, settings, account, now, { emergencyShutdown: killed });
  const [sync, checkoutHolds, payouts] = await Promise.all([
    db.ledgerSyncState.findUnique({ where: { key: `stripe:${mode}` } }),
    db.checkoutReservation.aggregate({ where: { status: "ACTIVE" }, _sum: { supplierCostCents: true, shippingCents: true }, _count: { _all: true } }),
    db.ownerPayout.findMany({ where: { mode }, orderBy: { createdAt: "desc" }, take: 5 }),
  ]);
  return {
    mode, earnings, preview, settings, payouts,
    stripeConnected: !!s, payoutSchedule: account?.settings?.payouts?.schedule?.interval ?? null,
    sync: sync ? { syncedAt: sync.syncedAt, reconciledAt: sync.reconciledAt, diffPendingCents: sync.diffPendingCents, diffAvailableCents: sync.diffAvailableCents, unmatched: sync.unmatched } : null,
    checkoutHolds: { count: checkoutHolds._count._all, cents: (checkoutHolds._sum.supplierCostCents ?? 0) + (checkoutHolds._sum.shippingCents ?? 0) },
  };
}
