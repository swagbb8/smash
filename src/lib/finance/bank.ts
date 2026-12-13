import type { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson } from "../security/secrets";

/**
 * Verified business bank balance, read-only. First source: Mercury business banking (GET /api/v1/accounts with a
 * read-only API token; https://docs.mercury.com/reference/getaccounts). The token is stored encrypted; account and
 * routing numbers in the response are never stored. Balances are read as dollar amounts (dollarsToCents); if Mercury
 * returned something else the value is refused rather than guessed.
 */
export const MERCURY_ACCOUNTS_URL = "https://api.mercury.com/api/v1/accounts";
export const VERIFIED_MAX_AGE_MS = 30 * 60_000;

type MercuryAccount = { id?: string; name?: string; nickname?: string; kind?: string; status?: string; availableBalance?: number; currentBalance?: number };

export async function saveMercuryToken(db: PrismaClient, token: string, accountId?: string) {
  if (!/^[A-Za-z0-9:_\-.]{16,}$/.test(token.trim())) throw new Error("That does not look like a Mercury API token");
  await db.financeConnection.upsert({
    where: { code: "mercury" },
    create: { code: "mercury", encryptedCredentials: encryptJson({ token: token.trim() }), accountId: accountId || null, status: "CONNECTED" },
    update: { encryptedCredentials: encryptJson({ token: token.trim() }), accountId: accountId || null, status: "CONNECTED", lastError: null, availableCents: null, checkedAt: null },
  });
}

/** Reads the available balance of the business checking account. Never moves money. */
export async function refreshMercury(db: PrismaClient, fetchImpl: typeof fetch = fetch, now = new Date()) {
  const c = await db.financeConnection.findUnique({ where: { code: "mercury" } });
  if (!c?.encryptedCredentials) return null;
  const { token } = decryptJson(c.encryptedCredentials) as { token: string };
  try {
    const res = await fetchImpl(MERCURY_ACCOUNTS_URL, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Mercury answered ${res.status}`);
    const body = (await res.json()) as { accounts?: MercuryAccount[] };
    const accounts = body.accounts ?? [];
    const acct = (c.accountId ? accounts.find((a) => a.id === c.accountId) : accounts.find((a) => a.kind === "checking" && a.status !== "archived")) ?? null;
    if (!acct || typeof acct.availableBalance !== "number" || !Number.isFinite(acct.availableBalance)) throw new Error("No checking account with an available balance");
    const availableCents = Math.round(acct.availableBalance * 100);
    await db.financeConnection.update({ where: { code: "mercury" }, data: { accountId: acct.id ?? null, accountName: acct.nickname || acct.name || "Mercury checking", availableCents, checkedAt: now, status: "CONNECTED", lastError: null } });
    return availableCents;
  } catch (e) {
    await db.financeConnection.update({ where: { code: "mercury" }, data: { status: "ERROR", lastError: (e as Error).message.slice(0, 200) } });
    return null;
  }
}
