// Company artwork by content hash, for print suppliers and the storefront. Customer uploads are never served here.
// Content-addressed, so it can be cached forever: a changed logo is a new file with a new address.
import { db } from "@/lib/db";

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const m = /^([a-f0-9]{64})\.(png|svg)$/.exec(file);
  if (!m) return new Response("Not found", { status: 404 });
  const a = await db.brandAsset.findUnique({ where: { sha256: m[1] } });
  if (!a || a.format !== m[2] || (a.source !== "generated" && a.source !== "upload")) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(a.bytes), {
    headers: {
      "content-type": a.mime,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      // An SVG opened directly must not run anything.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
