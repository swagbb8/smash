// Sales tax calculation. The rate table is empty by design: no rates are invented here.
// Populate it from a tax service (e.g. Stripe Tax) or your registered jurisdictions before taking real orders.
// When a state has no configured rate, the order is marked as tax-unconfigured and the owner is alerted.

export interface TaxAddress { country: string; state?: string }

export interface TaxRateTable {
  // key: "US-IL" etc. value: combined rate as a decimal (0.0625 = 6.25%)
  [jurisdiction: string]: number;
}

export interface TaxQuote {
  taxCents: number;
  rate: number | null;
  status: "CALCULATED" | "NO_NEXUS" | "UNCONFIGURED";
  jurisdiction: string;
}

/**
 * @param taxableCents taxable base (merchandise, and shipping only where your state taxes it)
 * @param registeredStates states where you are registered to collect; anything else is no-nexus
 */
export function quoteSalesTax(
  addr: TaxAddress,
  taxableCents: number,
  table: TaxRateTable,
  registeredStates: string[],
): TaxQuote {
  const jurisdiction = `${addr.country}-${(addr.state ?? "").toUpperCase()}`;
  if (addr.country !== "US" || !addr.state) return { taxCents: 0, rate: null, status: "NO_NEXUS", jurisdiction };
  if (!registeredStates.includes(addr.state.toUpperCase())) return { taxCents: 0, rate: null, status: "NO_NEXUS", jurisdiction };
  const rate = table[jurisdiction];
  if (rate === undefined) return { taxCents: 0, rate: null, status: "UNCONFIGURED", jurisdiction };
  return { taxCents: Math.round(taxableCents * rate), rate, status: "CALCULATED", jurisdiction };
}
