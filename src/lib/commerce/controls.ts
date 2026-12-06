// Safety gates. Every outbound money movement or supplier submission must pass through here.

export interface ControlState {
  liveCheckoutEnabled: boolean;
  supplierOrdersEnabled: boolean;
  emergencyShutdown: boolean;
  dailySupplierSpendCapCents: number; // 0 = nothing allowed
  perOrderSupplierCapCents: number;   // 0 = nothing allowed
}

export type GateDecision = { allowed: true } | { allowed: false; reason: string };

export function canAcceptCheckout(state: ControlState, stripeKeyMode: "test" | "live"): GateDecision {
  if (state.emergencyShutdown) return { allowed: false, reason: "emergency shutdown active" };
  if (stripeKeyMode === "live" && !state.liveCheckoutEnabled) {
    return { allowed: false, reason: "live checkout not authorised by owner" };
  }
  return { allowed: true };
}

export function canSubmitSupplierOrder(
  state: ControlState,
  p: { orderCostCents: number; spentTodayCents: number; alreadySubmitted: boolean },
): GateDecision {
  if (state.emergencyShutdown) return { allowed: false, reason: "emergency shutdown active" };
  if (!state.supplierOrdersEnabled) return { allowed: false, reason: "supplier orders not authorised by owner" };
  if (p.alreadySubmitted) return { allowed: false, reason: "duplicate: supplier order already exists" };
  if (p.orderCostCents <= 0) return { allowed: false, reason: "supplier cost not verified" };
  if (state.perOrderSupplierCapCents <= 0 || p.orderCostCents > state.perOrderSupplierCapCents) {
    return { allowed: false, reason: "exceeds per-order supplier cap" };
  }
  if (state.dailySupplierSpendCapCents <= 0 || p.spentTodayCents + p.orderCostCents > state.dailySupplierSpendCapCents) {
    return { allowed: false, reason: "exceeds daily supplier spend cap" };
  }
  return { allowed: true };
}
