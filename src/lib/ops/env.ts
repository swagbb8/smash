// Production environment validation. The app refuses to boot (see src/instrumentation.ts) when an
// unsafe combination is configured. Pure function: pass any env object, get a report.

export interface EnvIssue { code: string; message: string }
export interface EnvReport { errors: EnvIssue[]; warnings: EnvIssue[] }

const WEAK_PASSWORDS = new Set(["password", "admin", "admin123", "12345678", "123456789", "letmein", "qwerty123", "changeme", "change-me", "change-me-locally"]);
export const MIN_ADMIN_PASSWORD_LENGTH = 12;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function isLiveStripeKey(key: string | undefined): boolean {
  return !!key && (key.startsWith("sk_live_") || key.startsWith("rk_live_"));
}

export function isValidSecretsKey(value: string | undefined): boolean {
  return !!value && BASE64.test(value) && Buffer.from(value, "base64").length === 32;
}

export function weakAdminPassword(pw: string | undefined): string | null {
  if (!pw) return "ADMIN_PASSWORD is not set";
  if (pw.toLowerCase().startsWith("change-me")) return "ADMIN_PASSWORD is still the placeholder (change-me...)";
  if (WEAK_PASSWORDS.has(pw.toLowerCase())) return "ADMIN_PASSWORD is a well-known weak password";
  if (pw.length < MIN_ADMIN_PASSWORD_LENGTH) return `ADMIN_PASSWORD is shorter than ${MIN_ADMIN_PASSWORD_LENGTH} characters`;
  return null;
}

/**
 * Hard errors apply when production is true (NODE_ENV=production). Outside production the same
 * problems are reported as warnings, so local development is not blocked.
 */
export function validateEnv(env: Record<string, string | undefined>, opts: { production?: boolean } = {}): EnvReport {
  const production = opts.production ?? env.NODE_ENV === "production";
  const errors: EnvIssue[] = [];
  const warnings: EnvIssue[] = [];
  const hard = (code: string, message: string) => (production ? errors : warnings).push({ code, message });
  const warn = (code: string, message: string) => warnings.push({ code, message });

  if (!env.DATABASE_URL || !/^postgres(ql)?:\/\//.test(env.DATABASE_URL)) hard("DATABASE_URL", "DATABASE_URL must be a postgresql:// connection string");

  if (!isValidSecretsKey(env.SECRETS_KEY)) {
    hard("SECRETS_KEY", "SECRETS_KEY is missing or is not 32 random bytes in base64. Stored credentials cannot be encrypted or read. Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"");
  }

  const pwProblem = weakAdminPassword(env.ADMIN_PASSWORD);
  if (pwProblem) hard("ADMIN_PASSWORD", `${pwProblem}. Set a unique password of at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`);

  if (isLiveStripeKey(env.STRIPE_SECRET_KEY) && env.ALLOW_LIVE_STRIPE !== "true") {
    hard("LIVE_STRIPE_NOT_ALLOWED", "STRIPE_SECRET_KEY is a LIVE key but ALLOW_LIVE_STRIPE is not \"true\". Live payments need this explicit host-level flag. Use a test key (sk_test_...) or set the flag deliberately.");
  }
  if (env.ALLOW_LIVE_STRIPE === "true" && !isLiveStripeKey(env.STRIPE_SECRET_KEY)) {
    warn("ALLOW_LIVE_STRIPE_UNUSED", "ALLOW_LIVE_STRIPE is true but no live Stripe key is configured. Remove the flag until you go live.");
  }
  if (env.STRIPE_SECRET_KEY && !/^(sk|rk)_(test|live)_/.test(env.STRIPE_SECRET_KEY) && !env.STRIPE_SECRET_KEY.includes("REPLACE_ME")) {
    warn("STRIPE_KEY_FORMAT", "STRIPE_SECRET_KEY does not look like a Stripe secret key (expected sk_test_... or sk_live_...)");
  }
  if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) warn("STRIPE_WEBHOOK_SECRET", "STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is not: paid orders will never be confirmed");

  if (!env.CRON_SECRET) warn("CRON_SECRET", "CRON_SECRET is not set: /api/cron is disabled (fine if the always-on worker runs the jobs)");
  else if (env.CRON_SECRET.length < 32) warn("CRON_SECRET_SHORT", "CRON_SECRET is shorter than 32 characters and is refused by /api/cron");

  const site = env.NEXT_PUBLIC_SITE_URL;
  if (!site) warn("NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_SITE_URL is not set: checkout return links cannot be built");
  else if (/^http:\/\//.test(site) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(site)) hard("SITE_URL_INSECURE", "NEXT_PUBLIC_SITE_URL must be https:// in production");

  if (production && env.STORE_MODE !== "production") warn("STORE_MODE", "STORE_MODE is not \"production\": sandbox (MOCK) products are still visible to shoppers");

  return { errors, warnings };
}

export class UnsafeConfigError extends Error {
  constructor(public readonly issues: EnvIssue[]) {
    super(`Refusing to start with unsafe configuration:\n${issues.map((i) => `  - [${i.code}] ${i.message}`).join("\n")}`);
    this.name = "UnsafeConfigError";
  }
}

/** Throws UnsafeConfigError when production config has hard errors. Returns the report otherwise. */
export function assertSafeEnv(env: Record<string, string | undefined> = process.env, opts: { production?: boolean } = {}): EnvReport {
  const report = validateEnv(env, opts);
  if (report.errors.length > 0) throw new UnsafeConfigError(report.errors);
  return report;
}
