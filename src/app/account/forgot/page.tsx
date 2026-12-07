import { requestResetAction } from "../actions";

export const metadata = { title: "Reset password", robots: { index: false } };

export default async function Forgot({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  const sp = await searchParams;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Reset your password</h1>
      {sp.sent ? <p role="status" className="rounded bg-green-50 p-3 text-sm text-green-800">If that email has an account, we sent a link to reset the password. It works once and expires in 1 hour.</p> : null}
      <form action={requestResetAction} className="space-y-3">
        <label className="block text-sm">Email<input name="email" type="email" required autoComplete="email" className="mt-1 w-full rounded border px-3 py-2" /></label>
        <button className="btn-primary w-full">Send reset link</button>
      </form>
    </div>
  );
}
