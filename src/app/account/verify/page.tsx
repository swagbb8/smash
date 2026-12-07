import { verifyEmailAction } from "../actions";

export const metadata = { title: "Confirm your email", robots: { index: false }, referrer: "no-referrer" as const };

export default async function Verify({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const sp = await searchParams;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Confirm your email</h1>
      {sp.error ? <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">{sp.error}</p> : null}
      <form action={verifyEmailAction} className="space-y-3">
        <input type="hidden" name="token" value={sp.token ?? ""} />
        <button className="btn-primary w-full">Confirm my email address</button>
      </form>
    </div>
  );
}
