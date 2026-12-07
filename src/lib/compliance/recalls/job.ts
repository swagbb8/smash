import type { Prisma, PrismaClient } from "@prisma/client";
import { transitionOrder } from "../../payments/order-state";
import { refreshProductCompliance } from "../evaluate";
import { matchNotice } from "./match";
import { fetchNotices, RECALL_SOURCES, type FetchFn, type NormalisedNotice, type RecallSource } from "./sources";

export interface RecallRunOptions {
  fetchFn?: FetchFn;
  now?: Date;
  lookbackDays?: number;
  sources?: RecallSource[];
  apiKey?: string;
}

export interface RecallRunReport {
  fetched: Record<string, number>;
  newNotices: number;
  quarantined: number;
  possible: number;
  errors: string[];
}

const defaultFetch: FetchFn = (url, init) => fetch(url, { headers: { Accept: "application/json", ...init?.headers }, signal: init?.signal }) as never;

/** A terminated FDA recall is closed: stored for the record, never used to quarantine. */
const isClosed = (n: NormalisedNotice) => (n.status ?? "").toLowerCase() === "terminated";

async function notify(db: PrismaClient, kind: string, title: string, body: string, link = "/admin/compliance/recalls") {
  await db.complianceNotice.create({ data: { kind, title, body, link } });
}

async function holdOpenOrders(db: PrismaClient, productId: string, title: string) {
  const orders = await db.order.findMany({ where: { status: { in: ["PAID"] }, items: { some: { productId } } }, select: { id: true } });
  for (const o of orders) {
    await transitionOrder(db, o.id, "ON_HOLD", { type: "ON_HOLD", message: `compliance hold: "${title}" matched a recall notice; do not fulfil until reviewed` }).catch(() => {});
  }
  return orders.length;
}

export async function quarantineProduct(db: PrismaClient, productId: string, notice: { id: string; source: string; externalId: string; title: string; url: string | null }, matchedOn: string[], confidence: string) {
  const reason = `recall ${notice.source} ${notice.externalId}: ${notice.title.slice(0, 120)}`;
  const p = await db.product.update({ where: { id: productId }, data: { complianceStatus: "QUARANTINED", published: false, quarantinedAt: new Date(), quarantineReason: reason } });
  const reasons = [{ source: "RECALL", code: "recall-match", message: `${reason} (matched on ${matchedOn.join("+")}, ${confidence})` }] as unknown as Prisma.InputJsonValue;
  await db.complianceCase.upsert({
    where: { productId_kind: { productId, kind: "RECALL" } },
    create: { productId, kind: "RECALL", reasons },
    update: { status: "OPEN", reasons, resolvedAt: null, resolvedBy: null, note: null },
  });
  const held = await holdOpenOrders(db, productId, p.title);
  await db.auditLog.create({ data: { actor: "recall-job", action: "recall.quarantine", detail: { productId, notice: `${notice.source}:${notice.externalId}`, matchedOn, confidence, ordersHeld: held } } });
  await notify(db, "RECALL_QUARANTINE", `Quarantined: ${p.title}`, `${reason}. Matched on ${matchedOn.join(" + ")} (${confidence}). ${held} paid order(s) put on hold.`);
}

/**
 * Fetches recall feeds, stores notices, matches them against the catalogue and quarantines matches.
 * Each feed is isolated: one failing feed is recorded and the rest continue. Safe to re-run: notices and matches
 * are unique, and a match the owner dismissed is not re-opened.
 */
export async function runRecallCheck(db: PrismaClient, opts: RecallRunOptions = {}): Promise<RecallRunReport> {
  const now = opts.now ?? new Date();
  const report: RecallRunReport = { fetched: {}, newNotices: 0, quarantined: 0, possible: 0, errors: [] };
  const last = await db.auditLog.findFirst({ where: { action: "recalls.run" }, orderBy: { createdAt: "desc" } });
  const lastTo = (last?.detail as { to?: string } | null)?.to;
  const lookback = new Date(now.getTime() - (opts.lookbackDays ?? 90) * 86_400_000);
  // Re-read two days before the last run: feeds publish late and records are corrected.
  const from = lastTo ? new Date(Math.max(lookback.getTime(), new Date(lastTo).getTime() - 2 * 86_400_000)) : lookback;
  const fetchFn = opts.fetchFn ?? defaultFetch;
  const apiKey = opts.apiKey ?? process.env.OPENFDA_API_KEY;

  let failedFeeds = 0;
  for (const source of opts.sources ?? RECALL_SOURCES) {
    let notices: NormalisedNotice[];
    try {
      notices = await fetchNotices(source, { fetchFn, from, to: now, apiKey });
    } catch (e) {
      failedFeeds++;
      report.errors.push(`${source}: ${(e as Error).message}`);
      continue;
    }
    report.fetched[source] = notices.length;
    for (const n of notices) {
      try {
        const existing = await db.recallNotice.findUnique({ where: { source_externalId: { source: n.source, externalId: n.externalId } } });
        const data = { title: n.title, firm: n.firm, productText: n.productText, reason: n.reason, classification: n.classification, status: n.status, upcs: n.upcs, url: n.url, recalledAt: n.recalledAt, raw: n.raw as Prisma.InputJsonValue };
        const row = existing
          ? await db.recallNotice.update({ where: { id: existing.id }, data })
          : await db.recallNotice.create({ data: { source: n.source, externalId: n.externalId, ...data } });
        if (!existing) report.newNotices++;
        if (isClosed(n)) continue;
        for (const m of await matchNotice(db, n)) {
          const prior = await db.recallMatch.findUnique({ where: { noticeId_productId: { noticeId: row.id, productId: m.productId } } });
          if (prior && (prior.status === "DISMISSED" || prior.status === "QUARANTINED" || prior.status === "CONFIRMED")) continue;
          const quarantine = m.confidence !== "LOW";
          await db.recallMatch.upsert({
            where: { noticeId_productId: { noticeId: row.id, productId: m.productId } },
            create: { noticeId: row.id, productId: m.productId, confidence: m.confidence, matchedOn: m.matchedOn, status: quarantine ? "QUARANTINED" : "POSSIBLE" },
            update: { confidence: m.confidence, matchedOn: m.matchedOn, status: quarantine ? "QUARANTINED" : "POSSIBLE" },
          });
          if (quarantine) {
            await quarantineProduct(db, m.productId, row, m.matchedOn, m.confidence);
            report.quarantined++;
          } else if (!prior) {
            const p = await db.product.findUniqueOrThrow({ where: { id: m.productId }, select: { title: true } });
            await notify(db, "RECALL_POSSIBLE", `Possible recall match: ${p.title}`, `Same brand as ${row.source} ${row.externalId} ("${row.title.slice(0, 100)}") but the product name does not match. Not quarantined; please review.`);
            report.possible++;
          }
        }
      } catch (e) {
        report.errors.push(`${n.source}:${n.externalId}: ${(e as Error).message}`);
      }
    }
  }
  if (failedFeeds > 0) {
    await notify(db, "RECALL_FEED_ERROR", `Recall check: ${failedFeeds} feed(s) failed`, report.errors.join("\n").slice(0, 1000));
  }
  // The window only advances when every feed succeeded, so a failed feed is re-read next time.
  await db.auditLog.create({ data: { actor: "recall-job", action: "recalls.run", detail: { ...(failedFeeds === 0 ? { to: now.toISOString() } : { failed: true, to: lastTo ?? null }), report: report as unknown as Prisma.InputJsonValue } } });
  return report;
}

/** Owner decision on one match: DISMISS (false positive, releases the product if no other open match) or CONFIRM (stays blocked). */
export async function resolveRecallMatch(db: PrismaClient, matchId: string, decision: "DISMISS" | "CONFIRM", note: string, actor = "owner") {
  if (note.trim().length < 5) throw new Error("a note is required (what you checked)");
  const m = await db.recallMatch.findUniqueOrThrow({ where: { id: matchId }, include: { notice: true } });
  await db.recallMatch.update({ where: { id: m.id }, data: { status: decision === "DISMISS" ? "DISMISSED" : "CONFIRMED", note: note.trim(), resolvedAt: new Date(), resolvedBy: actor } });
  await db.auditLog.create({ data: { actor, action: `recall.${decision.toLowerCase()}`, detail: { matchId, productId: m.productId, notice: `${m.notice.source}:${m.notice.externalId}`, note: note.trim() } } });
  if (decision === "CONFIRM") {
    await db.supplierListing.updateMany({ where: { productId: m.productId, status: "PUBLISHED" }, data: { status: "UNPUBLISHED" } });
    return { released: false };
  }
  const stillOpen = await db.recallMatch.count({ where: { productId: m.productId, status: { in: ["QUARANTINED", "CONFIRMED"] } } });
  if (stillOpen > 0) return { released: false };
  await db.complianceCase.updateMany({ where: { productId: m.productId, kind: "RECALL", status: "OPEN" }, data: { status: "DISMISSED", resolvedAt: new Date(), resolvedBy: actor, note: note.trim() } });
  await db.product.update({ where: { id: m.productId }, data: { quarantinedAt: null, quarantineReason: null, complianceStatus: "HELD" } });
  const out = await refreshProductCompliance(db, m.productId);
  return { released: out.status === "CLEARED", status: out.status };
}
