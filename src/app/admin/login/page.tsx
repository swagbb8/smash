import { loginAction } from "../actions";

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  return (
    <form action={loginAction} className="mx-auto mt-16 max-w-sm space-y-4 rounded-xl border p-6">
      <h1 className="text-xl font-bold">Owner sign-in</h1>
      {sp.error === "locked" ? <p className="text-sm text-red-600">Too many attempts. Wait 15 minutes and try again.</p> : null}
      {sp.error && sp.error !== "locked" ? <p className="text-sm text-red-600">Incorrect password, or ADMIN_PASSWORD is not set.</p> : null}
      <input name="password" type="password" required placeholder="Admin password" className="w-full rounded border px-3 py-2" />
      <button className="btn-primary w-full">Sign in</button>
    </form>
  );
}
