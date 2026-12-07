import { db } from "@/lib/db";
import { brand } from "@/config/brand";
import { suppress, verifyUnsubscribeToken } from "@/lib/email/suppression";
import { redirect } from "next/navigation";

export const metadata = { title: "Unsubscribe", robots: { index: false } };

async function confirmAction(formData: FormData) {
  "use server";
  const e = String(formData.get("e") ?? "");
  const t = String(formData.get("t") ?? "");
  if (!verifyUnsubscribeToken(e, t)) redirect("/unsubscribe");
  await suppress(db, e, "UNSUBSCRIBE", "link");
  redirect(`/unsubscribe?done=1`);
}

// A GET never unsubscribes (mail scanners open links); the person confirms with a button.
export default async function Unsubscribe({ searchParams }: { searchParams: Promise<{ e?: string; t?: string; done?: string }> }) {
  const sp = await searchParams;
  if (sp.done) return <div className="mx-auto max-w-md space-y-3"><h1 className="text-2xl font-bold">You are unsubscribed</h1><p>You will no longer get promotional or welcome emails from {brand.name}. You will still get order receipts, shipping updates and account security emails.</p></div>;
  const valid = !!sp.e && !!sp.t && verifyUnsubscribeToken(sp.e, sp.t);
  if (!valid) return <div className="mx-auto max-w-md space-y-3"><h1 className="text-2xl font-bold">This unsubscribe link is not valid</h1><p>Use the link in the footer of a recent email, or write to {brand.supportEmail}.</p></div>;
  return (
    <form action={confirmAction} className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Unsubscribe</h1>
      <p>Stop non-essential emails to <strong>{sp.e}</strong>? Receipts, shipping and security emails will continue.</p>
      <input type="hidden" name="e" value={sp.e} /><input type="hidden" name="t" value={sp.t} />
      <button className="btn-primary">Unsubscribe</button>
    </form>
  );
}
