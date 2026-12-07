import type { PrismaClient } from "@prisma/client";

export interface SupportPolicyValue {
  returnWindowDays: number;
  restockingFeeBps: number;
  waiveRestockingWhenOurFault: boolean;
  returnShippingPaidBy: "CUSTOMER" | "STORE";
  returnAddress: string;
  returnInstructions: string;
  autoCancelBeforeShipment: boolean;
  allowPreShipPartialRefund: boolean;
  autoRefundOnSupplierCancel: boolean;
}

export const DEFAULT_SUPPORT_POLICY: SupportPolicyValue = {
  returnWindowDays: 45,
  restockingFeeBps: 0,
  waiveRestockingWhenOurFault: true,
  returnShippingPaidBy: "CUSTOMER",
  returnAddress: "",
  returnInstructions: "",
  autoCancelBeforeShipment: true,
  allowPreShipPartialRefund: false,
  autoRefundOnSupplierCancel: false,
};

export function validateSupportPolicy(p: SupportPolicyValue): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(p.returnWindowDays) || p.returnWindowDays < 0 || p.returnWindowDays > 365) errors.push("Return window must be 0 to 365 days");
  if (!Number.isInteger(p.restockingFeeBps) || p.restockingFeeBps < 0 || p.restockingFeeBps > 5000) errors.push("Restocking fee must be 0% to 50%");
  if (p.returnShippingPaidBy !== "CUSTOMER" && p.returnShippingPaidBy !== "STORE") errors.push("Choose who pays return shipping");
  if (p.returnAddress.length > 500) errors.push("Return address is too long (500 characters)");
  if (p.returnInstructions.length > 2000) errors.push("Return instructions are too long (2000 characters)");
  return errors;
}

export async function getSupportPolicy(db: PrismaClient): Promise<SupportPolicyValue> {
  const r = await db.supportPolicy.upsert({ where: { id: "singleton" }, update: {}, create: { id: "singleton" } });
  return {
    returnWindowDays: r.returnWindowDays,
    restockingFeeBps: r.restockingFeeBps,
    waiveRestockingWhenOurFault: r.waiveRestockingWhenOurFault,
    returnShippingPaidBy: r.returnShippingPaidBy === "STORE" ? "STORE" : "CUSTOMER",
    returnAddress: r.returnAddress,
    returnInstructions: r.returnInstructions,
    autoCancelBeforeShipment: r.autoCancelBeforeShipment,
    allowPreShipPartialRefund: r.allowPreShipPartialRefund,
    autoRefundOnSupplierCancel: r.autoRefundOnSupplierCancel,
  };
}

export async function saveSupportPolicy(db: PrismaClient, p: SupportPolicyValue): Promise<SupportPolicyValue> {
  const errors = validateSupportPolicy(p);
  if (errors.length > 0) throw new Error(errors.join("; "));
  await db.supportPolicy.upsert({ where: { id: "singleton" }, update: { ...p }, create: { id: "singleton", ...p } });
  return getSupportPolicy(db);
}
