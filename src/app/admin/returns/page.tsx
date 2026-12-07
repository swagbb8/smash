import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { getSupportPolicy } from "@/lib/support/policy";
import { RETURN_REASONS, RETURN_STATUS_TEXT, computeReturnRefund, OUR_FAULT_REASONS } from "@/lib/returns/rma";
import { CANCELLABLE_STATUSES } from "@/lib/payments/order-state";
import { cancellationStepAction, ownerCancelAction, returnStepAction, saveSupportPolicyAction } from "./actions";

const input = "rounded border px-2 py-1";
const Btn = ({ children }: { children: React.ReactNode }) => <button className="rounded border px-2 py-1 text-xs">{children}</button>;

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const [policy, returns, cancels, cancellable] = await Promise.all([
    getSupportPolicy(db),
    db.returnRequest.findMany({ orderBy: { createdAt: "desc" }, take: 100, include: { items: true, order: { include: { items: { include: { variant: { include: { product: { select: { title: true } } } } } } } } } }),
    db.cancellationRequest.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { order: { select: { number: true, status: true, supplierOrders: { select: { status: true, flaggedAt: true, supplier: { select: { code: true } } } } } } } }),
    db.order.findMany({ where: { status: { in: [...CANCELLABLE_STATUSES] } }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true, number: true, status: true, totalCents: true } }),
  ]);
  return (
    <div className="max-w-4xl space-y-8">
      <h1 className="text-2xl font-bold">Returns and cancellations</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}

      <form action={saveSupportPolicyAction} className="space-y-3 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Policy</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <label>Return window (days from order)<input name="returnWindowDays" type="number" min="0" max="365" defaultValue={policy.returnWindowDays} className={`mt-1 w-full ${input}`} /></label>
          <label>Restocking fee (%)<input name="restockingFeePct" type="number" step="0.1" min="0" max="50" defaultValue={policy.restockingFeeBps / 100} className={`mt-1 w-full ${input}`} /></label>
          <label>Return shipping paid by<select name="returnShippingPaidBy" defaultValue={policy.returnShippingPaidBy} className={`mt-1 w-full ${input}`}><option value="CUSTOMER">Customer</option><option value="STORE">Store</option></select></label>
        </div>
        <label className="block">Return address (shown to the customer once a return is approved)<textarea name="returnAddress" rows={2} defaultValue={policy.returnAddress} className={`mt-1 w-full ${input}`} /></label>
        <label className="block">Extra instructions<textarea name="returnInstructions" rows={2} defaultValue={policy.returnInstructions} className={`mt-1 w-full ${input}`} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" name="waive" defaultChecked={policy.waiveRestockingWhenOurFault} /> No restocking fee for damaged, defective, wrong or not-as-described items</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="autoCancel" defaultChecked={policy.autoCancelBeforeShipment} /> Carry out customer cancellations automatically before shipment (cancels the supplier order by API when possible)</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="preShipPartial" defaultChecked={policy.allowPreShipPartialRefund} /> Allow partial refunds on paid orders that have not shipped</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="autoSupplierRefund" defaultChecked={policy.autoRefundOnSupplierCancel} /> Refund automatically when a supplier cancels an order</label>
        <button className="btn-primary">Save policy</button>
      </form>

      <section className="space-y-2">
        <h2 className="font-bold">Cancellation requests</h2>
        <ul className="space-y-2 text-sm">
          {cancels.map((c) => (
            <li key={c.id} className="rounded border p-3">
              <p><b>{c.order.number}</b> · {c.status.toLowerCase().replace("_", " ")} · from {c.source.toLowerCase()} · order {c.order.status.toLowerCase().replace(/_/g, " ")}</p>
              {c.reason ? <p className="text-neutral-600">Reason: {c.reason}</p> : null}
              {c.note ? <p className="text-neutral-600">{c.note}</p> : null}
              {c.order.supplierOrders.some((s) => s.flaggedAt) ? <p className="text-red-700">A supplier order could not be cancelled by API.</p> : null}
              {c.status === "REQUESTED" || c.status === "NEEDS_ATTENTION" ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <form action={cancellationStepAction}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="step" value="process" /><Btn>Carry out now</Btn></form>
                  {c.status === "NEEDS_ATTENTION" ? <form action={cancellationStepAction}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="step" value="confirm" /><Btn>I cancelled it with the supplier: proceed</Btn></form> : null}
                  <form action={cancellationStepAction} className="flex gap-1"><input type="hidden" name="id" value={c.id} /><input type="hidden" name="step" value="deny" /><input name="reason" placeholder="Reason" className={input} /><Btn>Deny</Btn></form>
                </div>
              ) : null}
            </li>
          ))}
          {cancels.length === 0 ? <li className="text-neutral-500">None.</li> : null}
        </ul>
        <details className="text-sm"><summary className="cursor-pointer underline">Cancel an order for a customer</summary>
          <ul className="mt-2 space-y-1">{cancellable.map((o) => (
            <li key={o.id}><form action={ownerCancelAction} className="flex items-center gap-2"><input type="hidden" name="orderId" value={o.id} /><span className="w-56">{o.number} · {money(o.totalCents)} · {o.status.toLowerCase().replace(/_/g, " ")}</span><input name="reason" placeholder="Reason" className={input} /><Btn>Cancel and refund</Btn></form></li>
          ))}</ul>
        </details>
      </section>

      <section className="space-y-2">
        <h2 className="font-bold">Return requests</h2>
        <ul className="space-y-3 text-sm">
          {returns.map((r) => {
            const lines = r.items.map((ri) => ({ unitPriceCents: r.order.items.find((x) => x.id === ri.orderItemId)?.unitPriceCents ?? 0, quantity: ri.quantity }));
            const m = computeReturnRefund({ lines, orderSubtotalCents: r.order.subtotalCents, orderDiscountCents: r.order.discountCents, orderTaxCents: r.order.taxCents, orderTotalCents: r.order.totalCents, orderRefundedCents: r.order.refundedCents, restockingFeeBps: policy.restockingFeeBps, waiveFee: policy.waiveRestockingWhenOurFault && OUR_FAULT_REASONS.includes(r.reasonCode), feeOverrideCents: r.status === "REQUESTED" ? null : r.restockingFeeCents });
            return (
              <li key={r.id} className="space-y-1 rounded border p-3">
                <p><b>{r.number}</b> · order {r.order.number} · {RETURN_STATUS_TEXT[r.status] ?? r.status} · {RETURN_REASONS[r.reasonCode] ?? r.reasonCode} · wants {r.preferred.toLowerCase()}</p>
                <ul className="text-neutral-700">{r.items.map((ri) => { const oi = r.order.items.find((x) => x.id === ri.orderItemId); return <li key={ri.id}>{ri.quantity} × {oi?.variant.product.title} ({oi?.variant.optionLabel})</li>; })}</ul>
                {r.details ? <p className="whitespace-pre-line text-neutral-600">{r.details}</p> : null}
                {r.photoUrls.length > 0 ? <p className="text-xs">Photos (open with care): {r.photoUrls.map((u, i) => <a key={i} href={u} target="_blank" rel="noopener noreferrer nofollow" className="mr-2 underline">link {i + 1}</a>)}</p> : null}
                <p className="text-neutral-600">If refunded: goods {money(m.goodsCents)} − discount {money(m.discountShareCents)} + tax {money(m.taxShareCents)} − restocking {money(m.feeCents)} = <b>{money(m.refundCents)}</b></p>
                {r.status === "REQUESTED" ? (
                  <div className="flex flex-wrap gap-2">
                    <form action={returnStepAction} className="flex gap-1"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="step" value="approve" /><input name="feeOverride" type="number" step="0.01" min="0" placeholder="Fee $ (optional)" className={`w-32 ${input}`} /><Btn>Approve</Btn></form>
                    <form action={returnStepAction} className="flex gap-1"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="step" value="deny" /><input name="reason" placeholder="Reason shown to customer" className={input} /><Btn>Deny</Btn></form>
                  </div>
                ) : null}
                {r.status === "APPROVED" ? <form action={returnStepAction} className="flex gap-1"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="step" value="received" /><input name="condition" placeholder="Condition on arrival" className={input} /><Btn>Mark received</Btn></form> : null}
                {r.status === "RECEIVED" ? (
                  <div className="flex flex-wrap gap-2">
                    <form action={returnStepAction}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="step" value="refund" /><Btn>Refund {money(m.refundCents)}</Btn></form>
                    <form action={returnStepAction} className="flex gap-1"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="step" value="replace" /><input name="note" placeholder="Note" className={input} /><Btn>Send replacement instead</Btn></form>
                  </div>
                ) : null}
              </li>
            );
          })}
          {returns.length === 0 ? <li className="text-neutral-500">None.</li> : null}
        </ul>
      </section>
    </div>
  );
}
