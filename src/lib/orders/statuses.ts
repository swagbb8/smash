import type { OrderStatus } from "@prisma/client";

/**
 * Orders that prove a sale happened: payment was captured and the order has not been refunded,
 * cancelled, failed or put on hold. Fulfilment moves a PAID order through the later statuses in this
 * list, so counting only the literal PAID status would drop almost every order within minutes.
 */
export const PAID_ORDER_STATUSES: readonly OrderStatus[] = [
  "PAID",
  "SUBMITTED_TO_SUPPLIER",
  "PARTIALLY_SHIPPED",
  "SHIPPED",
  "DELIVERED",
];
