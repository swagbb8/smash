import { resetPasswordAction } from "../actions";

export const metadata = { title: "Choose a new password", robots: { index: false }, referrer: "no-referrer" as const };

// Opening the link spends nothing; only the form submit consumes the token.
export default async function Reset({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const sp = await searchParams;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Choose a new password</h1>
      {sp.error ? <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">{sp.error}</p> : null}
      <form action={resetPasswordAction} className="space-y-3">
        <input type="hidden" name="token" value={sp.token ?? ""} />
        <label className="block text-sm">New password (10+ characters)<input name="password" type="password" required minLength={10} autoComplete="new-password" className="mt-1 w-full rounded border px-3 py-2" /></label>
        <button className="btn-primary w-full">Set password</button>
      </form>
    </div>
  );
}
