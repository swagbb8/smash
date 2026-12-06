import type { SupplierAdapter } from "./types";

// Modular registry: each supplier registers a factory. Only suppliers whose
// credentials are present AND whose enabled flag is set in the DB are activated.
type Factory = (env: NodeJS.ProcessEnv) => SupplierAdapter | null;

const factories = new Map<string, Factory>();

export function registerSupplier(code: string, factory: Factory) {
  if (factories.has(code)) throw new Error(`Supplier already registered: ${code}`);
  factories.set(code, factory);
}

export function buildSupplier(code: string, env: NodeJS.ProcessEnv = process.env): SupplierAdapter | null {
  const f = factories.get(code);
  if (!f) throw new Error(`Unknown supplier: ${code}`);
  return f(env);
}

export function registeredSupplierCodes(): string[] {
  return [...factories.keys()];
}

// --- built-in registrations ---
import { CJClient } from "./cj/client";
import { CJAdapter } from "./cj/adapter";
import { MockSupplier } from "./mock/adapter";

registerSupplier("cj", (env) => {
  const key = env.CJ_API_KEY;
  if (!key) return null;
  const rps = Number(env.CJ_REQUESTS_PER_SECOND ?? 1);
  return new CJAdapter(new CJClient({ apiKey: key, requestsPerSecond: rps }), env.CJ_COUNTRY_CODE ?? "US");
});

registerSupplier("mock", () => new MockSupplier());
