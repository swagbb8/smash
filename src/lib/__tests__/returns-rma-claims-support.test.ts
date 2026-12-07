import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approveReturn, computeReturnRefund, denyReturn, markReturnReceived, refundReturn, requestReturn, sendReplacement, validatePhotoUrls, customerReturnView } from "../returns/rma";
import { CLAIM_TRANSITIONS, openClaim, recordRecovery, setClaimStatus } from "../returns/claims";
import { addNote, assignTicket, clean, replyToTicket, setTicketStatus, submitContact, listTickets } from "../support/tickets";
import { noopNotifier } from "../support/notifier";
import { DEFAULT_SUPPORT_POLICY, saveSupportPolicy, getSupportPolicy, validateSupportPolicy } from "../support/policy";
import { loadOrderEconomics, summarizeEconomics } from "../finance/profit";
import { loadMonthlyPnl } from "../finance/pnl";
import { verifyOrderAccess } from "../track/verify";
import { lookupOrder } from "../track/lookup";
import { makeDb, TRUNCATE_ALL, seedOrder, fakeStripe } from "./returns-helpers";

const db = makeDb();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await db.$executeRawUnsafe(TRUNCATE_ALL); });

describe("return refund arithmetic (pure)", () => {
  const o = { orderSubtotalCents: 10_000, orderDiscountCents: 1000, orderTaxCents: 563, orderTotalCents: 10_563 + 600, orderRefundedCents: 0 };
  it("prorates discount and tax, subtracts the restocking fee, and never goes negative or above what remains", () => {
    const m = computeReturnRefund({ ...o, lines: [{ unitPriceCents: 2500, quantity: 2 }], restockingFeeBps: 1000, waiveFee: false });
    expect(m).toEqual({ goodsCents: 5000, discountShareCents: 500, taxShareCents: 282, feeCents: 450, refundCents: 4332 });
    expect(computeReturnRefund({ ...o, lines: [{ unitPriceCents: 2500, quantity: 2 }], restockingFeeBps: 1000, waiveFee: true }).feeCents).toBe(0);
    expect(computeReturnRefund({ ...o, lines: [{ unitPriceCents: 2500, quantity: 2 }], restockingFeeBps: 1000, waiveFee: true, feeOverrideCents: 100 }).feeCents).toBe(100);
    expect(computeReturnRefund({ ...o, lines: [{ unitPriceCents: 2500, quantity: 2 }], restockingFeeBps: 0, waiveFee: false, feeOverrideCents: 999_999 }).refundCents).toBe(282); // fee capped at goods, tax still returned
    expect(computeReturnRefund({ ...o, orderRefundedCents: 11_000, lines: [{ unitPriceCents: 2500, quantity: 2 }], restockingFeeBps: 0, waiveFee: false }).refundCents).toBe(163);
  });
  it("accepts https photo links only, at most three", () => {
    expect(validatePhotoUrls(["https://example.com/a.jpg"])).toEqual({ ok: true, urls: ["https://example.com/a.jpg"] });
    expect(validatePhotoUrls(["http://example.com/a.jpg"]).ok).toBe(false);
    expect(validatePhotoUrls(["javascript:alert(1)"]).ok).toBe(false);
    expect(validatePhotoUrls(["https://u:p@example.com/"]).ok).toBe(false);
    expect(validatePhotoUrls(["https://a.co/1", "https://a.co/2", "https://a.co/3", "https://a.co/4"]).ok).toBe(false);
    expect(validatePhotoUrls([]).ok).toBe(true);
  });
  it("validates the owner policy", () => {
    expect(validateSupportPolicy({ ...DEFAULT_SUPPORT_POLICY, returnWindowDays: -1, restockingFeeBps: 9000 }).length).toBe(2);
  });
});

describe("returns: request, approve, receive, refund or replace", () => {
  it("runs the whole refund path and refunds exactly once even on a double click", async () => {
    await saveSupportPolicy(db, { ...(await getSupportPolicy(db)), restockingFeeBps: 1000, returnAddress: "1 Warehouse Way", returnShippingPaidBy: "CUSTOMER" });
    const { order } = await seedOrder(db, { status: "DELIVERED", price: 2500, qty: 2, tax: 300 });
    const item = order.items[0];
    const req = await requestReturn(db, { orderId: order.id, items: [{ orderItemId: item.id, quantity: 1 }], reasonCode: "NO_LONGER_NEEDED", photoUrls: ["https://example.com/p.jpg"] });
    expect(req.ok).toBe(true);
    const id = (req as { id: string }).id;
    expect(await approveReturn(db, id, { note: "ok" })).toBe(true);
    const rmaNumber = (await db.returnRequest.findUniqueOrThrow({ where: { id }, select: { number: true } })).number;
    expect(await db.emailMessage.count({ where: { template: "return_instructions", eventKey: rmaNumber } })).toBe(1);
    const approved = await db.returnRequest.findUniqueOrThrow({ where: { id } });
    expect(approved.labelInstructions).toContain("1 Warehouse Way");
    expect(approved.labelInstructions).toContain(approved.number);
    expect(approved.restockingFeeCents).toBe(250);
    expect((await customerReturnView(db, order.id))[0].instructions).toContain("Return shipping is at your cost");
    expect(await approveReturn(db, id)).toBe(false); // not twice
    expect(await markReturnReceived(db, id, "opened, fine")).toBe(true);
    const f = fakeStripe();
    const d = { mode: "test" as const, gateway: () => f.gateway };
    const [a, b] = await Promise.all([refundReturn(db, id, d), refundReturn(db, id, d)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(f.created).toHaveLength(1);
    const after = await db.returnRequest.findUniqueOrThrow({ where: { id } });
    // 2500 goods + 150 tax (half of 300) - 250 fee
    expect(after).toMatchObject({ status: "REFUNDED", resolution: "REFUND", refundCents: 2400 });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(2400);
    expect((await db.refund.findFirstOrThrow({ where: { orderId: order.id } }))).toMatchObject({ source: "RETURN", sourceId: id, amountCents: 2400 });
  });
  it("our-fault reasons pay no restocking fee; replacement spends nothing", async () => {
    await saveSupportPolicy(db, { ...(await getSupportPolicy(db)), restockingFeeBps: 2000 });
    const { order } = await seedOrder(db, { status: "SHIPPED" });
    const id = ((await requestReturn(db, { orderId: order.id, items: [{ orderItemId: order.items[0].id, quantity: 2 }], reasonCode: "DAMAGED", preferred: "REPLACEMENT" })) as { id: string }).id;
    await approveReturn(db, id);
    expect((await db.returnRequest.findUniqueOrThrow({ where: { id } })).restockingFeeCents).toBe(0);
    await markReturnReceived(db, id, "broken");
    expect(await sendReplacement(db, id, "ship another")).toBe(true);
    expect((await db.returnRequest.findUniqueOrThrow({ where: { id } })).status).toBe("REPLACEMENT_SENT");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(0);
    expect(await db.supplierOrder.count()).toBe(1); // only the original; no automatic re-order
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(1);
  });
  it("enforces eligibility: shipped state, window, quantity, ownership and photo rules", async () => {
    const paid = await seedOrder(db, { status: "PAID" });
    expect((await requestReturn(db, { orderId: paid.order.id, items: [{ orderItemId: paid.order.items[0].id, quantity: 1 }], reasonCode: "OTHER" })).ok).toBe(false);
    const old = await seedOrder(db, { status: "DELIVERED", createdAt: new Date(Date.now() - 100 * 86_400_000) });
    expect((await requestReturn(db, { orderId: old.order.id, items: [{ orderItemId: old.order.items[0].id, quantity: 1 }], reasonCode: "OTHER" })).ok).toBe(false);
    const { order } = await seedOrder(db, { status: "DELIVERED", qty: 2 });
    const other = await seedOrder(db, { status: "DELIVERED" });
    const ask = (items: { orderItemId: string; quantity: number }[], extra = {}) => requestReturn(db, { orderId: order.id, items, reasonCode: "OTHER", ...extra });
    expect((await ask([{ orderItemId: other.order.items[0].id, quantity: 1 }])).ok).toBe(false);
    expect((await ask([{ orderItemId: order.items[0].id, quantity: 3 }])).ok).toBe(false);
    expect((await ask([{ orderItemId: order.items[0].id, quantity: 1 }], { photoUrls: ["http://x.co/a"] })).ok).toBe(false);
    expect((await ask([{ orderItemId: order.items[0].id, quantity: 1 }], { reasonCode: "NOPE" })).ok).toBe(false);
    const first = await ask([{ orderItemId: order.items[0].id, quantity: 1 }]);
    expect(first.ok).toBe(true);
    expect((await ask([{ orderItemId: order.items[0].id, quantity: 2 }])).ok).toBe(false); // 1 already open, only 1 left
    expect((await ask([{ orderItemId: order.items[0].id, quantity: 1 }])).ok).toBe(true);
    // A denied return frees its quantity.
    await denyReturn(db, (first as { id: string }).id, "no");
    expect((await ask([{ orderItemId: order.items[0].id, quantity: 1 }])).ok).toBe(true);
  });
});

describe("supplier claims and recoveries", () => {
  it("rejects claims larger than the supplier charge, enforces transitions, and never recovers more than claimed", async () => {
    const { order, supplier } = await seedOrder(db, { status: "SHIPPED", supplier: { status: "SHIPPED", cost: 1000 } });
    expect((await openClaim(db, { supplierId: supplier.id, orderId: order.id, type: "DAMAGED", claimedCents: 1500 })).ok).toBe(false);
    const c = await openClaim(db, { supplierId: supplier.id, orderId: order.id, type: "DAMAGED", claimedCents: 800 });
    const id = (c as { id: string }).id;
    expect((await openClaim(db, { supplierId: supplier.id, orderId: order.id, type: "LOST", claimedCents: 300 })).ok).toBe(false); // 800 + 300 > 1000
    expect((await recordRecovery(db, id, 100)).ok).toBe(false); // not approved yet
    expect((await setClaimStatus(db, id, "APPROVED")).ok).toBe(false); // must be submitted first
    expect((await setClaimStatus(db, id, "RECOVERED")).ok).toBe(false); // only via money
    expect((await setClaimStatus(db, id, "SUBMITTED")).ok).toBe(true);
    expect((await setClaimStatus(db, id, "APPROVED")).ok).toBe(true);
    expect(await recordRecovery(db, id, 500, "bank-1")).toMatchObject({ ok: true, recoveredCents: 500, duplicate: false });
    expect(await recordRecovery(db, id, 500, "bank-1")).toMatchObject({ ok: true, recoveredCents: 500, duplicate: true }); // same payment, counted once
    expect((await recordRecovery(db, id, 400, "bank-2")).ok).toBe(false); // would pass 800
    expect(await recordRecovery(db, id, 300, "bank-3")).toMatchObject({ ok: true, recoveredCents: 800 });
    expect((await db.supplierClaim.findUniqueOrThrow({ where: { id } })).status).toBe("RECOVERED");
    expect((await recordRecovery(db, id, 1)).ok).toBe(false);
    for (const to of Object.keys(CLAIM_TRANSITIONS.CLOSED)) expect(to).toBeUndefined();
    // The ledgers agree: recoveries, claim, order profit and expenses all say 800.
    const sum = await db.supplierClaimRecovery.aggregate({ _sum: { amountCents: true } });
    expect(sum._sum.amountCents).toBe(800);
    expect((await db.orderProfit.findUniqueOrThrow({ where: { orderId: order.id } })).recoveredCents).toBe(800);
    const exp = await db.expense.aggregate({ _sum: { amountCents: true }, where: { category: "SUPPLIER_CLAIM_RECOVERY" } });
    expect(exp._sum.amountCents).toBe(-800);
  });
  it("concurrent recoveries cannot pass the claimed amount", async () => {
    const { order, supplier } = await seedOrder(db, { status: "SHIPPED", supplier: { status: "SHIPPED", cost: 1000 } });
    const id = ((await openClaim(db, { supplierId: supplier.id, orderId: order.id, type: "LOST", claimedCents: 1000 })) as { id: string }).id;
    await setClaimStatus(db, id, "SUBMITTED");
    await setClaimStatus(db, id, "APPROVED");
    const res = await Promise.all(Array.from({ length: 6 }, (_, i) => recordRecovery(db, id, 300, `r${i}`)));
    expect(res.filter((r) => r.ok)).toHaveLength(3);
    expect((await db.supplierClaim.findUniqueOrThrow({ where: { id } })).recoveredCents).toBe(900);
  });
  it("recovery raises the order's actual profit and lowers the monthly P&L expenses", async () => {
    const { order, supplier } = await seedOrder(db, { status: "SHIPPED", price: 3000, qty: 1, supplier: { status: "SHIPPED", cost: 1200 } });
    const before = summarizeEconomics(await loadOrderEconomics(db)).actual.profitCents;
    const id = ((await openClaim(db, { supplierId: supplier.id, orderId: order.id, type: "WRONG_ITEM", claimedCents: 1200 })) as { id: string }).id;
    await setClaimStatus(db, id, "SUBMITTED"); await setClaimStatus(db, id, "APPROVED");
    await recordRecovery(db, id, 700, "ref");
    const s = summarizeEconomics(await loadOrderEconomics(db));
    expect(s.actual.recoveredCents).toBe(700);
    expect(s.actual.profitCents).toBe(before + 700);
    const months = await loadMonthlyPnl(db);
    expect(months[months.length - 1].expensesCents).toBe(-700);
  });
});

describe("support inbox", () => {
  const form = (o: Record<string, unknown> = {}) => ({ name: "Pat", email: "Pat@Example.com", subject: "Where is it", message: "My order has not arrived yet, please help.", ip: "203.0.113.5", ...o });
  it("creates a ticket, links the order only when number and email both match, and never reveals the difference", async () => {
    const { order } = await seedOrder(db, { email: "pat@example.com" });
    const ok = await submitContact(db, form({ orderNumber: order.number }));
    const wrongEmail = await submitContact(db, form({ email: "someone@else.com", orderNumber: order.number, ip: "203.0.113.6" }));
    const unknown = await submitContact(db, form({ orderNumber: "SM-20261207-FFFFFF", ip: "203.0.113.7", email: "x@y.co" }));
    for (const r of [ok, wrongEmail, unknown]) expect(r).toMatchObject({ ok: true, number: expect.stringMatching(/^TCK-/) });
    const tickets = await db.supportTicket.findMany({ orderBy: { createdAt: "asc" } });
    expect(tickets.map((t) => t.orderId)).toEqual([order.id, null, null]);
    expect(tickets[0].email).toBe("pat@example.com");
    // The public response contains only the ticket number.
    expect(Object.keys(ok).sort()).toEqual(["number", "ok"]);
  });
  it("throttles by IP and by email, silently drops honeypot posts, and validates input", async () => {
    expect(await submitContact(db, form({ website: "http://spam.example" }))).toEqual({ ok: true, number: null });
    expect(await db.supportTicket.count()).toBe(0);
    expect((await submitContact(db, form({ email: "nope" }))).ok).toBe(false);
    expect((await submitContact(db, form({ message: "short" }))).ok).toBe(false);
    expect((await submitContact(db, form({ subject: "" }))).ok).toBe(false);
    for (let i = 0; i < 3; i++) expect((await submitContact(db, form({ ip: `198.51.100.${i}` }))).ok).toBe(true);
    const blocked = await submitContact(db, form({ ip: "198.51.100.99" })); // same email, 4th in the window
    expect(blocked).toMatchObject({ ok: false, throttled: true });
    for (let i = 0; i < 5; i++) await submitContact(db, form({ email: `u${i}@example.com`, ip: "192.0.2.1" }));
    expect(await submitContact(db, form({ email: "fresh@example.com", ip: "192.0.2.1" }))).toMatchObject({ ok: false, throttled: true });
    expect(await db.supportTicket.count()).toBe(3 + 5);
    // Throttle rows hold only hashes.
    const rows = await db.authThrottle.findMany({ where: { scope: { startsWith: "contact" } } });
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.key).toMatch(/^[0-9a-f]{64}$/);
  });
  it("strips control characters and truncates", async () => {
    expect(clean("a\u0000b\u0007c", 10)).toBe("abc");
    expect(clean("line1\nline2\u0001", 100, true)).toBe("line1\nline2");
    expect(clean("x".repeat(500), 80)).toHaveLength(80);
    const r = await submitContact(db, form({ subject: "S".repeat(500), message: "m".repeat(9000) }));
    expect(r.ok).toBe(true);
    const t = await db.supportTicket.findFirstOrThrow({ include: { messages: true } });
    expect(t.subject).toHaveLength(120);
    expect(t.messages[0].body).toHaveLength(4000);
  });
  it("admin can reply, note, assign and change status; a reply is recorded even when email is not connected", async () => {
    await submitContact(db, form());
    const t = await db.supportTicket.findFirstOrThrow();
    const r = await replyToTicket(db, t.id, "Thanks, checking now.", "owner", noopNotifier);
    expect(r).toEqual({ ok: true, delivery: "NOT_SENT" });
    let sent: unknown;
    const queued = await replyToTicket(db, t.id, "It ships today.", "owner", { async sendReply(e) { sent = e; return { queued: true }; } });
    expect(queued).toEqual({ ok: true, delivery: "QUEUED" });
    expect(sent).toMatchObject({ to: "pat@example.com", subject: "Re: Where is it" });
    expect((await replyToTicket(db, t.id, "  ", "owner")).ok).toBe(false);
    // Default notifier writes an outbox email to the same database.
    const viaOutbox = await replyToTicket(db, t.id, "Default delivery check.", "owner");
    expect(viaOutbox).toEqual({ ok: true, delivery: "QUEUED" });
    expect(await db.emailMessage.count({ where: { template: "support_reply" } })).toBeGreaterThan(0);
    expect(await addNote(db, t.id, "customer is polite")).toBe(true);
    expect(await assignTicket(db, t.id, "Ash")).toBe(true);
    expect(await setTicketStatus(db, t.id, "RESOLVED")).toBe(true);
    expect(await setTicketStatus(db, t.id, "BOGUS")).toBe(false);
    const after = await db.supportTicket.findUniqueOrThrow({ where: { id: t.id }, include: { messages: { orderBy: { createdAt: "asc" } } } });
    expect(after).toMatchObject({ status: "RESOLVED", assignee: "Ash" });
    expect(after.messages.map((m) => `${m.direction}:${m.delivery ?? ""}`)).toEqual(["INBOUND:", "OUTBOUND:NOT_SENT", "OUTBOUND:QUEUED", "OUTBOUND:QUEUED", "NOTE:"]);
    expect((await listTickets(db, { status: "RESOLVED" })).length).toBe(1);
    expect((await listTickets(db, { status: "OPEN" })).length).toBe(0);
  });
});

describe("customer order access", () => {
  it("verifies number and email together, throttles guesses, and exposes return state to the right customer only", async () => {
    const { order } = await seedOrder(db, { status: "DELIVERED", email: "me@example.com" });
    expect(await verifyOrderAccess(db, { number: order.number, email: "ME@example.com", ip: "10.0.0.1" })).toEqual({ ok: true, orderId: order.id });
    expect((await verifyOrderAccess(db, { number: order.number, email: "other@example.com", ip: "10.0.0.1" })).ok).toBe(false);
    const found = await lookupOrder(db, { number: order.number, email: "me@example.com", ip: null });
    expect(found.ok && found.order).toMatchObject({ canReturn: true, canCancel: false });
    const req = await requestReturn(db, { orderId: order.id, items: [{ orderItemId: order.items[0].id, quantity: 1 }], reasonCode: "OTHER" });
    expect(req.ok).toBe(true);
    const again = await lookupOrder(db, { number: order.number, email: "me@example.com", ip: null });
    expect(again.ok && again.order.returns[0]).toMatchObject({ status: "REQUESTED", instructions: null });
    // No internal data leaks through the customer view.
    const json = JSON.stringify(again);
    for (const secret of ["stripePaymentIntent", "pi_", "idempotencyKey", "supplier", "shippingAddress"]) expect(json).not.toContain(secret);
  });
});
