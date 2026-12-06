import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM envelope for supplier credentials. The key comes from SECRETS_KEY (32 random bytes, base64).
// Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// The key must live in the host's secret store, never in the database or the repository.

function key(): Buffer {
  const b64 = process.env.SECRETS_KEY ?? "";
  const k = Buffer.from(b64, "base64");
  if (k.length !== 32) throw new Error("SECRETS_KEY is missing or is not 32 bytes (base64). Credentials cannot be stored.");
  return k;
}

export function encryptJson(value: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  const tag = c.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(".");
}

export function decryptJson(envelope: string): Record<string, string> {
  const [v, ivB64, tagB64, dataB64] = envelope.split(".");
  if (v !== "v1" || !ivB64 || !tagB64 || !dataB64) throw new Error("unrecognised secret envelope");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(ivB64, "base64"));
  d.setAuthTag(Buffer.from(tagB64, "base64"));
  const out = Buffer.concat([d.update(Buffer.from(dataB64, "base64")), d.final()]).toString("utf8");
  return JSON.parse(out) as Record<string, string>;
}

/** Masked preview for display. Shows only the last 4 characters of each value. */
export function maskedPreview(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v.length > 4 ? `••••${v.slice(-4)}` : "••••"]));
}
