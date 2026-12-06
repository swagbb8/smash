import { CJClient } from "./client";
import { SupplierError } from "../types";

export interface CJConnectionTest {
  ok: boolean;
  stage: "token" | "ready";
  message: string;
  checkedAt: string;
}

/**
 * Verifies an API key by requesting an access token (documented endpoint:
 * POST /authentication/getAccessToken with {apiKey}). Does not store the key.
 * "ok: true" means CJ accepted the key at this moment; it does not prove any other endpoint works.
 */
export async function testCJCredentials(apiKey: string, fetchImpl?: typeof fetch): Promise<CJConnectionTest> {
  const checkedAt = new Date().toISOString();
  if (!apiKey || apiKey.length > 200) return { ok: false, stage: "token", message: "API key missing or too long", checkedAt };
  try {
    const client = new CJClient({ apiKey, requestsPerSecond: 1, fetchImpl: fetchImpl as never });
    // A lightweight authenticated call confirms the token works end to end.
    await client.get("/product/getCategory");
    return { ok: true, stage: "ready", message: "CJ accepted the API key and the token works", checkedAt };
  } catch (e) {
    const msg = e instanceof SupplierError ? e.message : (e as Error).message;
    return { ok: false, stage: "token", message: msg, checkedAt };
  }
}
