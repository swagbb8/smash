import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { brandStyle } from "@/lib/originals/brand";
import { approveStyleAction, originalsAllowanceAction, runOriginalsAction, uploadLogoAction } from "./actions";

export const dynamic = "force-dynamic";

const TONE_TEXT: Record<string, string> = {
  DARK_ON_LIGHT: "For light products", LIGHT_ON_DARK: "For dark products", MONO_BLACK: "One colour, black (engraving, labels)",
  MONO_WHITE: "One colour, white", ORIGINAL: "Original upload, unchanged",
};

export default async function BrandingPage({ searchParams }: { searchParams: Promise<{ msg?: string; error?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const style = await brandStyle(db);
  const assets = await db.brandAsset.findMany({ where: { active: true }, select: { id: true, key: true, tone: true, format: true, widthPx: true, heightPx: true, sha256: true, version: true, source: true }, orderBy: [{ key: "asc" }, { tone: "asc" }, { format: "asc" }] });
  const jobs = await db.originalsJob.findMany({ orderBy: { createdAt: "desc" }, take: 30 });
  const printify = await db.supplier.findUnique({ where: { code: "printify" }, select: { connectionStatus: true } });
  const colors = (style.colors ?? {}) as Record<string, string>;
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold">Branding studio</h1>
        <p className="text-sm text-neutral-700">Your logo and style, used automatically on every SMASH Originals product. Approve the style once; products are made from it until you change the artwork.</p>
      </div>
      {sp.msg ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{sp.msg}</p> : null}
      {sp.error ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-900">{sp.error}</p> : null}

      <section className="space-y-3 rounded-2xl border border-neutral-200 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Style, version {style.styleVersion}</h2>
          <p className={`rounded-full px-3 py-1 text-sm font-bold ${style.styleApprovedAt ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>
            {style.styleApprovedAt ? `Approved ${style.styleApprovedAt.toLocaleDateString("en-US", { timeZone: "America/Chicago" })}` : "Not approved: no branded products are made"}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          {Object.entries(colors).map(([name, hex]) => (
            <div key={name} className="flex items-center gap-2 text-sm"><span className="h-8 w-8 rounded-lg border border-neutral-300" style={{ background: hex }} />{name} <code className="text-xs">{hex}</code></div>
          ))}
        </div>
        <p className="text-sm"><b>Type:</b> {style.fonts.join(", ")}</p>
        <p className="text-sm"><b>Slogans:</b> {style.slogans.join(" · ")}</p>
        <form action={approveStyleAction}>
          <input type="hidden" name="approve" value={style.styleApprovedAt ? "0" : "1"} />
          <button className={style.styleApprovedAt ? "rounded-full border border-neutral-400 px-4 py-2 text-sm font-bold" : "btn-primary"}>{style.styleApprovedAt ? "Withdraw approval" : "Approve this style"}</button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Artwork library</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {assets.map((a) => (
            <figure key={a.id} className="overflow-hidden rounded-2xl border border-neutral-200">
              <div className={`flex h-36 items-center justify-center p-4 ${a.tone === "LIGHT_ON_DARK" || a.tone === "MONO_WHITE" ? "bg-ink" : "bg-paper"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/brand/asset/${a.sha256}.${a.format}`} alt={`${a.key} ${TONE_TEXT[a.tone] ?? a.tone}`} className="max-h-full max-w-full object-contain" />
              </div>
              <figcaption className="p-3 text-xs text-neutral-700">
                <b className="text-sm text-ink">{a.key}</b> · {TONE_TEXT[a.tone] ?? a.tone}<br />
                {a.format.toUpperCase()} {a.widthPx}×{a.heightPx}px · v{a.version} · {a.source}
              </figcaption>
            </figure>
          ))}
        </div>
        <form action={uploadLogoAction} className="flex flex-wrap items-end gap-3 rounded-2xl bg-paper p-4">
          <label className="text-sm font-medium">Upload your own logo (SVG or PNG, up to 5 MB)
            <input type="file" name="logo" accept=".svg,.png,image/svg+xml,image/png" className="mt-1 block text-sm" required />
          </label>
          <button className="rounded-full bg-ink px-4 py-2 text-sm font-bold text-white">Upload</button>
          <p className="w-full text-xs text-neutral-600">The original is kept unchanged. A plain background is removed, and a one-colour logo gets a light and a dark version automatically.</p>
        </form>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">SMASH Originals at Printify</h2>
          <form action={runOriginalsAction}><button className="btn-primary" disabled={printify?.connectionStatus !== "CONNECTED"}>Make branded products now</button></form>
        </div>
        {printify?.connectionStatus !== "CONNECTED" ? <p className="text-sm text-amber-900">Connect Printify in <Link href="/admin/connections" className="underline">Connections</Link> first.</p> : null}
        <form action={originalsAllowanceAction} className="flex items-end gap-2 text-sm">
          <label className="font-medium">New branded products per day
            <input name="perDay" type="number" min={0} max={50} defaultValue={style.originalsPerDay} className="mt-1 block h-10 w-24 rounded-lg border border-neutral-300 px-2" />
          </label>
          <button className="rounded-full border border-neutral-400 px-4 py-2 font-bold">Save</button>
        </form>
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b border-neutral-200"><th className="py-2">Product</th><th>Stage</th><th>Note</th></tr></thead>
          <tbody>
            {jobs.length === 0 ? <tr><td colSpan={3} className="py-3 text-neutral-600">Nothing made yet.</td></tr> : jobs.map((j) => (
              <tr key={j.id} className="border-b border-neutral-100">
                <td className="py-2">{j.productId ? <Link href={`/admin/products?q=${encodeURIComponent(j.title)}`} className="underline">{j.title}</Link> : j.title}</td>
                <td>{j.stage}</td>
                <td className="text-xs text-neutral-600">{j.lastError ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
