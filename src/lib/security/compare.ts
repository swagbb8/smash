import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * Constant-time equality for secrets. Both values are hashed first, so the comparison time
 * depends on neither the content nor the length of the secret.
 */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** SHA-256 hex digest. Used so raw tokens, emails and IP addresses are never written to the database. */
export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}
