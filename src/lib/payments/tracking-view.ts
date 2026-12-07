/**
 * Customer-facing wording for shipments. Only values the supplier returned are shown:
 * the carrier and tracking number come from the SupplierOrder row, which is filled from supplier data only.
 * Nothing is guessed, and internal supplier error text never reaches the customer.
 */
export const TRACKING_NOT_AVAILABLE = "Tracking not yet available";

const SUPPLIER_STATUS_TEXT: Record<string, string> = {
  PENDING: "Preparing shipment",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  EXCEPTION: "Delivery problem: we are looking into it",
  CANCELLED: "Cancelled by supplier",
};

export interface ShipmentRecord {
  status: string;
  trackingStatus: string | null;
  trackingNumber: string | null;
  carrier: string | null;
}

export interface ShipmentView {
  statusText: string;
  trackingText: string;
}

export function shipmentView(s: ShipmentRecord): ShipmentView {
  const fromSupplier = s.trackingStatus ? SUPPLIER_STATUS_TEXT[s.trackingStatus] : undefined;
  const statusText = fromSupplier ?? (s.status === "SHIPPED" ? "Shipped" : "Preparing shipment");
  let trackingText = TRACKING_NOT_AVAILABLE;
  if (s.trackingNumber && s.carrier) trackingText = `${s.carrier} tracking ${s.trackingNumber}`;
  else if (s.trackingNumber) trackingText = `Tracking number ${s.trackingNumber} (carrier not reported yet)`;
  return { statusText, trackingText };
}

const CUSTOMER_EVENT_TEXT: Record<string, string> = {
  PAID: "Payment received",
  SUBMITTED: "Sent for fulfilment",
  SHIPPED: "Shipped",
  REFUND: "Refund issued",
  CANCELLED: "Order cancelled",
  RETURN_REQUESTED: "Return requested",
  RETURN_APPROVED: "Return approved",
  RETURN_RECEIVED: "Return received",
};

/** Timeline lines a customer may see. Other event types (supplier errors, holds, notes) stay internal. */
export function customerTimeline(events: { type: string; createdAt: Date }[]): { at: Date; text: string }[] {
  return events
    .filter((e) => e.type in CUSTOMER_EVENT_TEXT)
    .map((e) => ({ at: e.createdAt, text: CUSTOMER_EVENT_TEXT[e.type] }));
}

export const ORDER_STATUS_TEXT: Record<string, string> = {
  PENDING_PAYMENT: "awaiting payment",
  PAID: "paid",
  SUBMITTED_TO_SUPPLIER: "being fulfilled",
  ON_HOLD: "on hold",
  PARTIALLY_SHIPPED: "partially shipped",
  SHIPPED: "shipped",
  DELIVERED: "delivered",
  PARTIALLY_REFUNDED: "partially refunded",
  REFUNDED: "refunded",
  FAILED: "payment not completed",
  EXPIRED: "checkout expired",
  CANCELLED: "cancelled",
};
