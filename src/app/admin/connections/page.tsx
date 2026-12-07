import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { connectionViews, SYNC_INTERVALS } from "@/lib/supplier/connections";
import { saveCredentialsAction, testConnectionAction, setEnabledAction, setAutoSyncAction, importAction } from "./actions";

export default async function ConnectionCenter({ searchParams }: { searchParams: Promise<{ msg?: string; code?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const views = await connectionViews(db);
  // AliExpress returns the owner here with ?code=... after they approve the app.
  const aeCode = typeof sp.code === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(sp.code) ? sp.code : undefined;
  const hasSecretsKey = !!process.env.SECRETS_KEY && Buffer.from(process.env.SECRETS_KEY, "base64").length === 32;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Supplier connection center</h1>
        <p className="text-sm text-neutral-600">Credentials are encrypted before they are stored and are never sent back to the browser. Suppliers are used only after a successful connection test and your explicit enable.</p>
      </div>
      {!hasSecretsKey ? (
        <p className="rounded bg-amber-100 p-3 text-sm">SECRETS_KEY is not set. Credentials cannot be saved until you set a 32-byte base64 key in the host&apos;s secret store.</p>
      ) : null}
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      {aeCode ? <p className="rounded bg-emerald-50 p-3 text-sm">AliExpress authorisation code received. It is filled in under AliExpress below: tap Save, then Test connection.</p> : null}

      {views.map((s) => (
        <section key={s.code} className="space-y-3 rounded-xl border p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">{s.name}</h2>
              <p className="text-xs text-neutral-500">{s.kind} · adapter: {s.adapter}</p>
            </div>
            <div className="text-right text-sm">
              <p data-testid={`status-${s.code}`}>Status: <strong>{s.status}</strong> · {s.enabled ? "enabled" : "disabled"}</p>
              <p>Available products: <strong>{s.availableProductCount.toLocaleString()}</strong></p>
            </div>
          </div>
          <dl className="grid gap-2 text-sm md:grid-cols-2">
            <div><dt className="text-neutral-500">Account registration</dt><dd>{s.registrationUrl ? <a className="underline" href={s.registrationUrl} target="_blank" rel="noreferrer">{s.registrationUrl}</a> : "Not applicable"}</dd></div>
            <div><dt className="text-neutral-500">Subscription cost</dt><dd>{s.subscriptionCost}</dd></div>
            <div><dt className="text-neutral-500">Last test</dt><dd>{s.lastTestAt ? `${new Date(s.lastTestAt).toLocaleString("en-US")}: ${s.lastTestMessage}` : "Never tested"}</dd></div>
            <div><dt className="text-neutral-500">Last import</dt><dd>{s.lastImportAt ? `${new Date(s.lastImportAt).toLocaleString("en-US")}: ${s.lastImportSummary}` : "Never imported"}</dd></div>
          </dl>
          <p className="text-xs text-neutral-500">{s.notes}</p>
          {s.implementation === "docs-fixtures" ? (
            <p className="rounded bg-amber-50 p-2 text-xs">Implemented against the official docs and tested with recorded fixtures only. It is not proven against the live API until your own Test connection passes{s.status === "Verified" ? " (it has: this status comes from a real call)" : ""}.</p>
          ) : null}
          <dl className="grid gap-2 text-xs md:grid-cols-2">
            {s.docsUrl ? <div><dt className="text-neutral-500">Official docs</dt><dd><a className="underline" href={s.docsUrl} target="_blank" rel="noreferrer">{s.docsUrl}</a></dd></div> : null}
            {s.rateLimit ? <div><dt className="text-neutral-500">Rate limit</dt><dd>{s.rateLimit}</dd></div> : null}
            {s.departments.length ? <div><dt className="text-neutral-500">Departments</dt><dd>{s.departments.join(", ")}</dd></div> : null}
          </dl>
          {s.ownerSteps.length ? (
            <details className="text-xs"><summary className="flex min-h-11 cursor-pointer items-center font-medium">What you need to do</summary>
              <ol className="ml-5 list-decimal">{s.ownerSteps.map((t) => <li key={t}>{t}</li>)}</ol>
            </details>
          ) : null}
          {s.authoriseUrl ? (
            <p className="text-sm">
              <a className="inline-flex min-h-11 items-center underline" href={s.authoriseUrl} target="_blank" rel="noreferrer">Authorise your AliExpress account</a>
              <span className="block text-xs text-neutral-500">After approving, copy the code from the address bar (after code=) into Authorisation code below and save.</span>
            </p>
          ) : null}
          {s.adapter === "generic-feed" ? <p className="text-sm"><a className="underline" href={`/admin/connections/mapping/${s.code}`}>Open the field-mapping screen</a></p> : null}

          {s.kind !== "MOCK" && s.adapter !== "planned" ? (
            <form action={saveCredentialsAction} className="space-y-2 rounded bg-neutral-50 p-3 text-sm">
              <input type="hidden" name="code" value={s.code} />
              <p className="font-medium">Credentials</p>
              {s.credentials.map((f) => (
                <label key={f.key} className="block">
                  {f.label} {f.saved ? <span className="text-xs text-emerald-700">saved {f.secret ? f.preview : `(${f.preview})`}</span> : null}
                  <input name={f.key} type={f.secret ? "password" : "text"} autoComplete="off" defaultValue={s.code === "aliexpress" && f.key === "authCode" ? aeCode : undefined} placeholder={f.saved ? "leave blank to keep" : (f.help ?? "")} className="mt-1 w-full rounded border px-2 py-1" />
                </label>
              ))}
              {s.adapter === "generic-feed" ? (
                <label className="block">Field mapping (JSON)
                  <textarea name="feedMapping" rows={4} className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs" placeholder='{"format":"csv","idField":"sku","titleField":"name","priceField":"cost","stockField":"qty","imageField":"image","weightField":"weight_g"}' />
                </label>
              ) : null}
              {s.credentials.length > 0 || s.adapter === "generic-feed" ? <button className="rounded border px-3 py-1" disabled={!hasSecretsKey}>Save credentials</button> : null}
            </form>
          ) : null}

          {s.adapter === "planned" ? <p className="rounded bg-neutral-50 p-3 text-sm">No adapter exists for this supplier yet, so it cannot be connected. Its documentation and requirements are recorded above.</p> : null}

          <div className="flex flex-wrap items-center gap-3 text-sm">
            {s.kind !== "MOCK" && s.adapter !== "planned" ? (
              <form action={testConnectionAction}><input type="hidden" name="code" value={s.code} /><button className="rounded border px-3 py-1">Test connection</button></form>
            ) : null}
            {s.connectionStatus === "CONNECTED" || s.kind === "MOCK" ? (
              <form action={setEnabledAction} className="flex items-center gap-2">
                <input type="hidden" name="code" value={s.code} />
                <input type="hidden" name="enabled" value={s.enabled ? "false" : "true"} />
                <button className="rounded border px-3 py-1">{s.enabled ? "Disable" : "Enable"}</button>
              </form>
            ) : null}
            {s.enabled || s.kind === "MOCK" ? (
              <form action={importAction}><input type="hidden" name="code" value={s.code} /><button className="rounded bg-neutral-900 px-3 py-1 text-white">Import catalogue</button></form>
            ) : null}
            <form action={setAutoSyncAction} className="flex items-center gap-2">
              <input type="hidden" name="code" value={s.code} />
              <select name="minutes" defaultValue={s.autoSyncMinutes} className="rounded border px-2 py-1">
                {SYNC_INTERVALS.map((m) => <option key={m} value={m}>{m === 0 ? "Automatic sync: off" : m < 60 ? `every ${m} min` : `every ${m / 60} h`}</option>)}
              </select>
              <button className="underline">Save</button>
            </form>
          </div>
        </section>
      ))}
    </div>
  );
}
