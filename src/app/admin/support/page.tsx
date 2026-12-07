import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { TICKET_STATUSES, listTickets } from "@/lib/support/tickets";
import { ticketStepAction } from "../returns/actions";

const input = "rounded border px-2 py-1";

export default async function SupportInbox({ searchParams }: { searchParams: Promise<{ msg?: string; status?: string; ticket?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const tickets = await listTickets(db, { status: sp.status });
  const open = sp.ticket ? await db.supportTicket.findUnique({ where: { id: sp.ticket }, include: { messages: { orderBy: { createdAt: "asc" } }, order: { select: { number: true, status: true } } } }) : null;
  return (
    <div className="grid max-w-5xl gap-6 md:grid-cols-[320px_1fr]">
      <div className="space-y-3">
        <h1 className="text-2xl font-bold">Support inbox</h1>
        {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
        <nav className="flex flex-wrap gap-2 text-sm">
          <a className="underline" href="/admin/support">all</a>
          {TICKET_STATUSES.map((s) => <a key={s} className="underline" href={`/admin/support?status=${s}`}>{s.toLowerCase()}</a>)}
        </nav>
        <ul className="divide-y text-sm">
          {tickets.map((t) => (
            <li key={t.id} className="py-2">
              <a href={`/admin/support?ticket=${t.id}${sp.status ? `&status=${sp.status}` : ""}`} className="block hover:underline">
                <span className="font-medium">{t.subject}</span><br />
                <span className="text-xs text-neutral-500">{t.number} · {t.status.toLowerCase()} · {t.assignee ? `assigned ${t.assignee}` : "unassigned"} · {t.lastMessageAt.toLocaleString("en-US")}</span>
              </a>
            </li>
          ))}
          {tickets.length === 0 ? <li className="py-2 text-neutral-500">No tickets.</li> : null}
        </ul>
      </div>
      <div>
        {open ? (
          <div className="space-y-4 text-sm">
            <div>
              <h2 className="text-lg font-bold">{open.subject}</h2>
              <p className="text-neutral-600">{open.name || "Customer"} &lt;{open.email}&gt; · {open.number}{open.order ? ` · order ${open.order.number} (${open.order.status.toLowerCase().replace(/_/g, " ")})` : ""}</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <form action={ticketStepAction} className="flex gap-1"><input type="hidden" name="id" value={open.id} /><input type="hidden" name="step" value="status" /><select name="status" defaultValue={open.status} className={input}>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}</select><button className="rounded border px-2 py-1">Set status</button></form>
              <form action={ticketStepAction} className="flex gap-1"><input type="hidden" name="id" value={open.id} /><input type="hidden" name="step" value="assign" /><input name="assignee" defaultValue={open.assignee ?? ""} placeholder="Assign to" className={input} /><button className="rounded border px-2 py-1">Assign</button></form>
            </div>
            <ul className="space-y-2">
              {open.messages.map((m) => (
                <li key={m.id} className={`rounded p-3 ${m.direction === "INBOUND" ? "bg-neutral-50" : m.direction === "NOTE" ? "bg-amber-50" : "bg-blue-50"}`}>
                  <p className="text-xs text-neutral-500">{m.direction === "INBOUND" ? "Customer" : m.direction === "NOTE" ? "Internal note" : `Reply${m.delivery === "NOT_SENT" ? " (recorded, email not sent)" : m.delivery === "QUEUED" ? " (email queued)" : ""}`} · {m.author} · {m.createdAt.toLocaleString("en-US")}</p>
                  <p className="whitespace-pre-line">{m.body}</p>
                </li>
              ))}
            </ul>
            <form action={ticketStepAction} className="space-y-2">
              <input type="hidden" name="id" value={open.id} />
              <textarea name="body" rows={4} required className={`w-full ${input}`} placeholder="Write a reply or an internal note" />
              <div className="flex gap-2">
                <button name="step" value="reply" className="btn-primary">Send reply</button>
                <button name="step" value="note" className="rounded border px-3 py-1">Add internal note</button>
              </div>
            </form>
          </div>
        ) : <p className="text-neutral-500">Pick a ticket.</p>}
      </div>
    </div>
  );
}
