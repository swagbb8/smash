import { TrackForm } from "./TrackForm";

// The lookup runs in a server action (POST), so the order number and email are never placed in the URL.
// An order number may prefill the form (from the account page); the email is never accepted from the URL.
export default async function TrackPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const sp = await searchParams;
  const prefill = /^SM-\d{8}-[0-9A-F]{6}$/.test(sp.order ?? "") ? (sp.order as string) : "";
  return <TrackForm prefillNumber={prefill} />;
}
