import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { getEmailConfig } from "@/lib/email/settings";
import { renderSample } from "@/lib/email/render";
import { TEMPLATES, TEMPLATE_NAMES, isTemplateName } from "@/lib/email/templates";
import { addSuppressionAction, removeSuppressionAction, requeueAction, runDeliveryAction, saveEmailSettingsAction, sendTestAction } from "./actions";

export const metadata = { title: "Email" };
const TABS = ["outbox", "preview", "suppression", "settings"] as const;
const STATUSES = ["PENDING", "SENDING", "SENT", "SUPPRESSED", "DEAD"] as const;

export default async function EmailAdmin({ searchParams }: { searchParams: Promise<{ tab?: string; msg?: string; status?: string; id?: string; t?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? sp.tab! : "outbox";
  const cfg = await getEmailConfig(db);
  const counts = Object.fromEntries((await db.emailMessage.groupBy({ by: ["status"], _count: true })).map((g) => [g.status, g._count]));
  return (
    <div className="max-w-4xl space-y-6">
      <h1 className="text-2xl font-bold">Email</h1>
      <p className="rounded bg-neutral-100 p-3 text-sm">
        Provider: <strong>{cfg.provider}</strong>{" "}
        {cfg.provider === "dev-outbox" || !cfg.liveSendEnabled ? "· nothing leaves this server: messages are stored in the outbox only." : "· LIVE sending is authorised."}
      </p>
      {sp.msg ? <p role="status" className="rounded bg-blue-50 p-3 text-sm">{sp.msg}</p> : null}
      {!cfg.adminAlertEmail ? <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">No owner alert address is set, so needs-attention alerts and the daily digest are not being emailed. Set one under Settings.</p> : null}
      <nav className="flex gap-2 text-sm" aria-label="Email sections">
        {TABS.map((t) => <Link key={t} href={`/admin/email?tab=${t}`} className={`rounded px-3 py-1 ${t === tab ? "bg-neutral-900 text-white" : "bg-neutral-100"}`}>{t[0].toUpperCase() + t.slice(1)}</Link>)}
      </nav>
      {tab === "outbox" ? await Outbox(sp, counts) : null}
      {tab === "preview" ? <Preview t={sp.t} /> : null}
      {tab === "suppression" ? await Suppression() : null}
      {tab === "settings" ? <Settings cfg={cfg} /> : null}
    </div>
  );
}

async function Outbox(sp: { status?: string; id?: string }, counts: Record<string, number>) {
  const status = STATUSES.find((s) => s === sp.status);
  const rows = await db.emailMessage.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 50 });
  const open = sp.id ? await db.emailMessage.findUnique({ where: { id: sp.id } }) : null;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/admin/email?tab=outbox" className="underline">All</Link>
        {STATUSES.map((s) => <Link key={s} href={`/admin/email?tab=outbox&status=${s}`} className="underline">{s} ({counts[s] ?? 0})</Link>)}
        <form action={runDeliveryAction} className="ml-auto"><button className="rounded border px-3 py-1">Run delivery now</button></form>
      </div>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr className="border-b"><th className="py-1">Created</th><th>Template</th><th>To</th><th>Status</th><th>Tries</th><th>Detail</th><th /></tr></thead>
        <tbody>{rows.map((m) => (
          <tr key={m.id} className="border-b align-top">
            <td className="py-1 whitespace-nowrap">{m.createdAt.toISOString().slice(0, 16).replace("T", " ")}</td>
            <td>{m.template}</td><td className="break-all">{m.toEmail}</td><td>{m.status}{m.provider ? ` · ${m.provider}` : ""}</td><td>{m.attempts}</td>
            <td className="max-w-[16rem] break-words text-xs text-neutral-600">{m.lastError}</td>
            <td className="whitespace-nowrap">
              {m.html ? <Link className="underline" href={`/admin/email?tab=outbox&id=${m.id}`}>View</Link> : null}
              {m.status === "DEAD" ? <form action={requeueAction} className="inline"><input type="hidden" name="id" value={m.id} /> <button className="underline">Requeue</button></form> : null}
            </td>
          </tr>))}
        </tbody></table>{rows.length === 0 ? <p className="py-4 text-sm text-neutral-500">Nothing here yet.</p> : null}</div>
      {open?.html ? (
        <div className="space-y-2">
          <h2 className="font-bold">{open.subject}</h2>
          <p className="text-xs text-neutral-500">To {open.toEmail}. Shown in a sandboxed frame: scripts and links cannot act.</p>
          <iframe title="Message HTML" sandbox="" srcDoc={open.html} className="h-[32rem] w-full rounded border bg-white" />
          <details><summary className="cursor-pointer text-sm">Plain-text version</summary><pre className="whitespace-pre-wrap rounded bg-neutral-100 p-3 text-xs">{open.text}</pre></details>
        </div>
      ) : null}
    </section>
  );
}

function Preview({ t }: { t?: string }) {
  const name = t && isTemplateName(t) ? t : TEMPLATE_NAMES[0];
  const r = renderSample(name);
  return (
    <section className="space-y-4">
      <p className="text-sm text-neutral-600">Previews use made-up sample data, never real customers.</p>
      <div className="flex flex-wrap gap-2 text-sm">{TEMPLATE_NAMES.map((n) => <Link key={n} href={`/admin/email?tab=preview&t=${n}`} className={`rounded px-2 py-1 ${n === name ? "bg-neutral-900 text-white" : "bg-neutral-100"}`}>{TEMPLATES[n].label}</Link>)}</div>
      <p className="text-sm"><strong>Subject:</strong> {r.subject} · <span className="text-neutral-500">{TEMPLATES[name].category}</span></p>
      <iframe title="Template preview" sandbox="" srcDoc={r.html} className="h-[34rem] w-full rounded border bg-white" />
      <details><summary className="cursor-pointer text-sm">Plain-text version</summary><pre className="whitespace-pre-wrap rounded bg-neutral-100 p-3 text-xs">{r.text}</pre></details>
      <form action={sendTestAction} className="flex flex-wrap items-end gap-2 rounded border p-3 text-sm">
        <input type="hidden" name="template" value={name} />
        <label>Send test to dev outbox<input name="to" type="email" required defaultValue="owner@example.com" className="ml-2 rounded border px-2 py-1" /></label>
        <button className="btn-primary">Store test message</button>
        <span className="text-xs text-neutral-500">Never leaves the server, even if a live provider is configured.</span>
      </form>
    </section>
  );
}

async function Suppression() {
  const rows = await db.emailSuppression.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  return (
    <section className="space-y-4 text-sm">
      <p>Bounces and complaints block all email to an address. Unsubscribes block only non-essential email (welcome, promotions).</p>
      <form action={addSuppressionAction} className="flex gap-2"><input name="email" type="email" required placeholder="address to block" className="rounded border px-2 py-1" /><button className="rounded border px-3 py-1">Suppress</button></form>
      <table className="w-full text-left"><thead><tr className="border-b"><th>Address</th><th>Reason</th><th>Detail</th><th /></tr></thead><tbody>{rows.map((r) => (
        <tr key={r.id} className="border-b"><td className="break-all py-1">{r.email}</td><td>{r.reason}</td><td className="text-xs">{r.detail}</td>
          <td><form action={removeSuppressionAction}><input type="hidden" name="email" value={r.email} /><button className="underline">Remove</button></form></td></tr>))}</tbody></table>
      {rows.length === 0 ? <p className="text-neutral-500">No suppressed addresses.</p> : null}
    </section>
  );
}

function Settings({ cfg }: { cfg: Awaited<ReturnType<typeof getEmailConfig>> }) {
  return (
    <form action={saveEmailSettingsAction} className="space-y-4 rounded-xl border p-5 text-sm">
      <label className="block">Provider
        <select name="provider" defaultValue={cfg.provider} className="mt-1 w-full rounded border px-2 py-1">
          <option value="dev-outbox">Dev outbox (stores messages, sends nothing)</option>
          <option value="resend">Resend (untested against the live API)</option>
          <option value="postmark">Postmark (untested against the live API)</option>
        </select></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>From address<input name="fromEmail" defaultValue={cfg.fromEmail} className="mt-1 w-full rounded border px-2 py-1" /></label>
        <label>From name<input name="fromName" defaultValue={cfg.fromName} className="mt-1 w-full rounded border px-2 py-1" /></label>
        <label>Reply-to (optional)<input name="replyTo" defaultValue={cfg.replyTo ?? ""} className="mt-1 w-full rounded border px-2 py-1" /></label>
        <label>Owner alert address (needs-attention emails and daily digest)<input name="adminAlertEmail" defaultValue={cfg.adminAlertEmail ?? ""} className="mt-1 w-full rounded border px-2 py-1" /></label>
        <label>API key {cfg.keySource === "env" ? "(from the setup wizard / EMAIL_API_KEY)" : cfg.hasApiKey ? "(saved; leave blank to keep)" : "(not saved)"}<input name="apiKey" type="password" autoComplete="off" className="mt-1 w-full rounded border px-2 py-1" /></label>
        <label>Webhook secret {cfg.hasWebhookSecret ? "(saved)" : "(not saved)"}<input name="webhookSecret" type="password" autoComplete="off" className="mt-1 w-full rounded border px-2 py-1" /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" name="liveSendEnabled" defaultChecked={cfg.liveSendEnabled} /> Authorise LIVE sending through the selected provider</label>
      <p className="text-xs text-neutral-500">The key is encrypted at rest with SECRETS_KEY and never shown again. Before authorising: verify your sending domain (SPF, DKIM, DMARC) with the provider, then send yourself a test. Bounce webhooks: <code>/api/email/webhooks/resend</code> (Svix secret) or <code>/api/email/webhooks/postmark</code> (basic auth secret as user:password).</p>
      <button className="btn-primary">Save email settings</button>
    </form>
  );
}
