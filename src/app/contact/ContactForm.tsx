"use client";

import { useActionState } from "react";
import { contactAction, type ContactState } from "./actions";

export function ContactForm() {
  const [state, action, pending] = useActionState(contactAction, { status: "idle" } as ContactState);
  if (state.status === "sent") {
    return (
      <div className="rounded-xl border p-5" role="status">
        <p className="font-semibold">Thanks, your message is in.</p>
        <p className="text-sm text-neutral-700">{state.number ? `Your reference is ${state.number}. ` : ""}We reply by email, usually within two business days.</p>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-3">
      {state.status === "error" ? <p className="rounded bg-red-50 p-3 text-sm text-red-700" role="alert">{state.message}</p> : null}
      <label className="block text-sm font-medium">Your name (optional)
        <input name="name" maxLength={80} autoComplete="name" className="mt-1 w-full rounded border px-3 py-2" />
      </label>
      <label className="block text-sm font-medium">Email
        <input name="email" type="email" required maxLength={254} autoComplete="email" className="mt-1 w-full rounded border px-3 py-2" />
      </label>
      <label className="block text-sm font-medium">Order number (optional)
        <input name="orderNumber" maxLength={40} placeholder="SM-…" className="mt-1 w-full rounded border px-3 py-2" />
      </label>
      <label className="block text-sm font-medium">Subject
        <input name="subject" required maxLength={120} className="mt-1 w-full rounded border px-3 py-2" />
      </label>
      <label className="block text-sm font-medium">Message
        <textarea name="message" required minLength={10} maxLength={4000} rows={6} className="mt-1 w-full rounded border px-3 py-2" />
      </label>
      {/* Honeypot: people never see or fill this; bots do. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px" }}>
        <label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>
      <button className="btn-primary" disabled={pending}>Send message</button>
    </form>
  );
}
