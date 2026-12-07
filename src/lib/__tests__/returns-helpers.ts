import { PrismaClient, type OrderStatus } from "@prisma/client";
import { vi } from "vitest";
import type Stripe from "stripe";
import type { RefundGateway } from "../payments/refunds";
import type { ReconcileGateway } from "../payments/refund-recovery";

export const makeDb = () => new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });

export const TRUNCATE_ALL = `TRUNCATE "SupportMessage","SupportTicket","SupplierClaimRecovery","SupplierClaim","ReturnItem","ReturnRequest","CancellationRequest","SupportPolicy","CheckoutSettings","TaxRate","WebhookEvent","OrderProfit","OrderEvent","Refund","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","PricingPolicy","Expense","AuthThrottle","AuditLog","Coupon" RESTART IDENTITY CASCADE`;

let n = 0;
let seq = 0;
export const uniq = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

export async function seedOrder(db: PrismaClient, o: {
  status?: OrderStatus; price?: number; qty?: number; shipping?: number; tax?: number; discount?: number; pi?: string | null; email?: string;
  supplier?: { code?: string; status?: "SUBMITTED" | "CONFIRMED" | "SHIPPED" | "PENDING" | "FAILED"; external?: string | null; cost?: number } | null;
  createdAt?: Date; twoItems?: boolean;
} = {}) {
  const price = o.price ?? 2500;
  const qty = o.qty ?? 2;
  const code = o.supplier?.code ?? "mock";
  const supplier = await db.supplier.upsert({ where: { code }, update: {}, create: { code, name: code, enabled: true } });
  const id = uniq();
  const product = await db.product.create({ data: { slug: `p-${id}`, title: `Product ${id}`, dedupeKey: `k-${id}`, published: true } });
  const variant = await db.variant.create({ data: { productId: product.id, sku: `SKU-${id}`, optionLabel: "Std", priceCents: price } });
  const subtotal = price * qty + (o.twoItems ? price : 0);
  const shipping = o.shipping ?? 0;
  const tax = o.tax ?? 0;
  const discount = o.discount ?? 0;
  const order = await db.order.create({
    data: {
      number: `SM-20261207-${(++seq + 0x100000).toString(16).toUpperCase()}`,
      email: o.email ?? "buyer@example.com", status: o.status ?? "DELIVERED", subtotalCents: subtotal, shippingCents: shipping, taxCents: tax,
      discountCents: discount, totalCents: subtotal - discount + shipping + tax, shippingAddress: {},
      stripePaymentIntent: o.pi === undefined ? `pi_${id}` : o.pi, createdAt: o.createdAt,
      items: { create: [{ variantId: variant.id, productId: product.id, quantity: qty, unitPriceCents: price }, ...(o.twoItems ? [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: price }] : [])] },
    },
    include: { items: true },
  });
  let so = null;
  if (o.supplier !== null) {
    so = await db.supplierOrder.create({
      data: { orderId: order.id, supplierId: supplier.id, idempotencyKey: `${order.id}:${code}`, status: o.supplier?.status ?? "CONFIRMED", externalOrderId: o.supplier?.external === undefined ? `EXT-${id}` : o.supplier.external, costCents: o.supplier?.cost ?? 1000 },
    });
  }
  return { order, supplier, so, variant, product };
}

/** Fake Stripe refunds API: records calls, never touches the network. */
export function fakeStripe(opts: { failWith?: Error } = {}) {
  const created: { params: Stripe.RefundCreateParams; options?: Stripe.RequestOptions }[] = [];
  const store: Pick<Stripe.Refund, "id" | "status" | "amount" | "metadata">[] = [];
  const gateway: RefundGateway & ReconcileGateway = {
    refunds: {
      create: vi.fn(async (params: Stripe.RefundCreateParams, options?: Stripe.RequestOptions) => {
        created.push({ params, options });
        if (opts.failWith) throw opts.failWith;
        const r = { id: `re_fake_${++seq}`, status: "succeeded" as const, amount: params.amount ?? 0, metadata: (params.metadata ?? {}) as Stripe.Metadata };
        store.push(r);
        return r;
      }),
      list: vi.fn(async () => ({ data: store })),
    },
  };
  return { created, store, gateway };
}
