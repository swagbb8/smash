import { brand } from "@/config/brand";

export function money(cents: number, currency = brand.currency): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
}
