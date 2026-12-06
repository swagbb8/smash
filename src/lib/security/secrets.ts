import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM envelope for supplier credentials. The key comes from SECRETS_KEY (32 random bytes, base64).
// Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// The key must live in the host's secret store, never in the database or the repository.

const IV_BYTES = 12;
const TAG_BYTES = 16;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function key(): Buffer {
  const b64 = process.env.SECRETS_KEY ?? "";
  const k = BASE64.test(b64) ? Buffer.from(b64, "base64") : Buffer.alloc(0);
  if (k.length !== 32) throw new Error("SECRETS_KEY is missing or is not 32 bytes (base64). Credentials cannot be stored.");
  return k;
}

/** Each call draws a fresh random 96-bit IV, so the same plaintext never produces the same envelope. */
export function encryptJson(value: Record<string, string>): string {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: TAG_BYTES });
  const enc = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  const tag = c.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(".");
}

/** Throws if the envelope is malformed or fails authentication. Truncated tags and wrong IV lengths are refused. */
export function decryptJson(envelope: string): Record<string, string> {
  const [v, ivB64, tagB64, dataB64, extra] = envelope.split(".");
  if (v !== "v1" || !ivB64 || !tagB64 || !dataB64 || extra !== undefined) throw new Error("unrecognised secret envelope");
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("unrecognised secret envelope");
  const d = createDecipheriv("aes-256-gcm", key(), iv, { authTagLength: TAG_BYTES });
  d.setAuthTag(tag);
  const out = Buffer.concat([d.update(Buffer.from(dataB64, "base64")), d.final()]).toString("utf8");
  return JSON.parse(out) as Record<string, string>;
}

/** Masked preview for display. Shows the last 4 characters only for values long enough that 4 characters reveal little. */
export function maskedPreview(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v.length >= 16 ? `••••${v.slice(-4)}` : "••••••"]));
}
