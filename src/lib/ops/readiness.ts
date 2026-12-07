import type { PrismaClient } from "@prisma/client";
import { isValidSecretsKey, validateEnv } from "./env";

export type CheckResult = "ok" | "fail";
export interface Readiness { ready: boolean; checks: Record<"database" | "migrations" | "secretsKey" | "config", CheckResult> }

/** Dependency checks for /api/ready. Results are booleans only: no error text, no hostnames, no versions. */
export async function checkReadiness(db: PrismaClient, env: Record<string, string | undefined> = process.env): Promise<Readiness> {
  const checks: Readiness["checks"] = { database: "fail", migrations: "fail", secretsKey: isValidSecretsKey(env.SECRETS_KEY) ? "ok" : "fail", config: validateEnv(env).errors.length === 0 ? "ok" : "fail" };
  try {
    await Promise.race([db.$queryRaw`SELECT 1`, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3000))]);
    checks.database = "ok";
    const rows = await db.$queryRaw<{ pending: bigint; applied: bigint }[]>`SELECT count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS pending, count(*) FILTER (WHERE finished_at IS NOT NULL) AS applied FROM _prisma_migrations`;
    checks.migrations = rows[0] && Number(rows[0].pending) === 0 && Number(rows[0].applied) > 0 ? "ok" : "fail";
  } catch {
    // leave the failing checks as "fail"
  }
  return { ready: Object.values(checks).every((c) => c === "ok"), checks };
}
