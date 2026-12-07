import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { connectionViews } from "@/lib/supplier/connections";
import { integrationView, type IntegrationView } from "@/lib/ops/integrations";
import { ACTIVATE_PHRASE, LIVE_PHRASE, buildChecklist, currentActivation, effectiveStripeMode, getSetting, readinessFor, type ChecklistItem, type Identity, type ShippingChoice, type TaxChoice } from "@/lib/ops/setup";
import {
  activateAction, enableSupplierAction, legalAction, revokeAction, saveEmailAction, saveIdentityAction, saveLimitsAction,
  saveStripeAction, saveSupplierAction, saveTaxAction, testIntegrationAction, testSupplierAction,
} from "./actions";

const STEPS = [
  ["host", "1. Host"], ["identity", "2. Store"], ["suppliers", "3. Suppliers"], ["stripe", "4. Stripe"],
  ["email", "5. Email"], ["tax", "6. Tax and shipping"], ["limits", "7. Limits"], ["launch", "8. Launch"],
] as const;
type StepId = (typeof STEPS)[number][0];

// Sign-up pages. Links only: this build has not opened them, so check each loads before relying on it.
const SIGNUP: Record<string, string> = { cj: "https://cjdropshipping.com/", printful: "https://www.printful.com/", printify: "https://printify.com/" };
const LINKS = {
  stripeSignup: "https://dashboard.stripe.com/register",
  stripeKeys: "https://dashboard.stripe.com/test/apikeys",
  stripeWebhooks: "https://dashboard.stripe.com/test/webhooks",
  resend: "https://resend.com/signup",
  postmark: "https://account.postmarkapp.com/sign_up",
};

const chip = { done: "bg-emerald-100 text-emerald-800", todo: "bg-red-100 text-red-800", warn: "bg-amber-100 text-amber-800" } as const;
const chipText = { done: "Done", todo: "Needs you", warn: "Check" } as const;
const input = "mt-1 w-full rounded border px-3 py-2 text-base";
const btn = "min-h-11 rounded border px-4 py-2 text-sm font-medium";
const primary = "min-h-11 rounded bg-neutral-900 px-4 py-2 text-sm font-semibold text-white";

function stepStatus(items: ChecklistItem[], step: string) {
  const mine = items.filter((i) => i.step === step);
  if (mine.length === 0) return "done" as const;
  if (mine.some((i) => i.status === "todo")) return "todo" as const;
  if (mine.some((i) => i.status === "warn")) return "warn" as const;
  return "done" as const;
}

function Items({ items, step }: { items: ChecklistItem[]; step: string }) {
  return (
    <ul className="space-y-2" aria-label="Checks for this step">
      {items.filter((i) => i.step === step).map((i) => (
        <li key={i.id} data-item={i.id} data-status={i.status} className="rounded border p-3 text-sm">
          <span className={`mr-2 rounded px-2 py-0.5 text-xs font-semibold ${chip[i.status]}`}>{chipText[i.status]}</span>
          <strong>{i.label}</strong>
          <p className="mt-1 text-neutral-600">{i.detail}</p>
        </li>
      ))}
    </ul>
  );
}

function IntegrationForm({ v, action, extra }: { v: IntegrationView; action: (fd: FormData) => Promise<void>; extra?: React.ReactNode }) {
  return (
    <form action={action} className="space-y-3 rounded-xl border p-4 text-sm">
      <p>Status: <strong data-testid={`${v.code}-status`}>{v.status.replace("_", " ")}</strong>{v.mode ? ` · ${v.mode.toUpperCase()} key` : ""}</p>
      {v.fields.map((f) => (
        <label key={f.key} className="block">
          {f.label} {f.saved ? <span className="text-xs text-emerald-700">saved{f.secret ? " (hidden)" : ""}</span> : null}
          <input name={f.key} type={f.secret ? "password" : "text"} autoComplete="off" defaultValue={f.secret ? "" : f.value ?? ""} placeholder={f.saved && f.secret ? "leave blank to keep the saved value" : f.help} className={input} />
        </label>
      ))}
      {extra}
      <button className={primary}>Save (encrypted)</button>
    </form>
  );
}

export default async function Setup({ searchParams }: { searchParams: Promise<{ step?: string; ok?: string; err?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const step: StepId = (STEPS.find(([id]) => id === sp.step)?.[0]) ?? "host";
  const items = await buildChecklist(db);
  const hasKey = items.find((i) => i.id === "secrets-key")?.status === "done";
  const idx = STEPS.findIndex(([id]) => id === step);
  const doneCount = STEPS.filter(([id]) => stepStatus(items, id) === "done").length;

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Setup</h1>
        <p className="text-sm text-neutral-600" data-testid="setup-progress">{doneCount} of {STEPS.length} steps done. Nothing here spends money or takes real payments until the last step, and even then only if you say so.</p>
      </div>
      <nav aria-label="Setup steps" className="flex flex-wrap gap-2">
        {STEPS.map(([id, label]) => (
          <Link key={id} href={`/admin/setup?step=${id}`} aria-current={id === step ? "step" : undefined} className={`min-h-11 inline-flex items-center rounded-full border px-3 text-sm ${id === step ? "border-neutral-900 font-bold" : ""}`}>
            <span className={`mr-2 inline-block h-2.5 w-2.5 rounded-full ${stepStatus(items, id) === "done" ? "bg-emerald-500" : stepStatus(items, id) === "warn" ? "bg-amber-500" : "bg-red-500"}`} />{label}
          </Link>
        ))}
      </nav>
      {sp.ok ? <p role="status" className="rounded bg-emerald-50 p-3 text-sm">{sp.ok}</p> : null}
      {sp.err ? <p role="alert" className="rounded bg-red-50 p-3 text-sm">{sp.err}</p> : null}
      {!hasKey && step !== "host" ? <p className="rounded bg-amber-100 p-3 text-sm">SECRETS_KEY is not set on the host, so nothing secret can be saved. Go to step 1.</p> : null}

      {step === "host" ? (
        <section className="space-y-3">
          <h2 className="text-lg font-bold">Host settings (cannot be changed here)</h2>
          <p className="text-sm text-neutral-600">These live in your host&apos;s secret store (Netlify environment variables, or the env file for Docker/systemd). See docs/deploy/DEPLOY.md.</p>
          <Items items={items} step="host" />
        </section>
      ) : null}

      {step === "identity" ? <IdentityStep items={items} /> : null}
      {step === "suppliers" ? <SuppliersStep items={items} /> : null}
      {step === "stripe" ? <StripeStep items={items} /> : null}
      {step === "email" ? <EmailStep items={items} /> : null}
      {step === "tax" ? <TaxStep items={items} /> : null}
      {step === "limits" ? <LimitsStep items={items} /> : null}
      {step === "launch" ? <LaunchStep items={items} /> : null}

      <div className="flex justify-between border-t pt-4">
        {idx > 0 ? <Link className={btn} href={`/admin/setup?step=${STEPS[idx - 1][0]}`}>Back</Link> : <span />}
        {idx < STEPS.length - 1 ? <Link className={primary} href={`/admin/setup?step=${STEPS[idx + 1][0]}`}>Next</Link> : null}
      </div>
    </div>
  );
}

async function IdentityStep({ items }: { items: ChecklistItem[] }) {
  const v = await getSetting<Identity>(db, "identity");
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Who is the store?</h2>
      <Items items={items} step="identity" />
      <form action={saveIdentityAction} className="space-y-3 rounded-xl border p-4 text-sm">
        <label className="block">Legal business name<input name="legalName" defaultValue={v?.legalName ?? ""} className={input} /></label>
        <label className="block">Store name<input name="brandName" defaultValue={v?.brandName ?? ""} className={input} /></label>
        <label className="block">Support email<input name="supportEmail" type="email" defaultValue={v?.supportEmail ?? ""} className={input} /></label>
        <label className="block">Business mailing address<textarea name="address" rows={3} defaultValue={v?.address ?? ""} className={input} /></label>
        <input type="hidden" name="country" value="US" />
        <button className={primary}>Save</button>
      </form>
      <p className="text-xs text-neutral-500">The store name and support email you save here show on the storefront and in emails within a minute. The logo and colours are set on the host (NEXT_PUBLIC_BRAND_LOGO_URL, NEXT_PUBLIC_BRAND_PRIMARY) and need a redeploy.</p>
    </section>
  );
}

async function SuppliersStep({ items }: { items: ChecklistItem[] }) {
  const views = (await connectionViews(db)).filter((s) => s.kind !== "MOCK");
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Suppliers</h2>
      <p className="text-sm text-neutral-600">Sign up, paste the credential here, press Test, then Enable. A supplier is used only after a passing test and your Enable.</p>
      <Items items={items} step="suppliers" />
      {views.map((s) => {
        const link = s.registrationUrl ?? SIGNUP[s.code];
        return (
          <div key={s.code} data-supplier={s.code} className="space-y-3 rounded-xl border p-4 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <h3 className="font-bold">{s.name}</h3>
              <p>Status: <strong>{s.connectionStatus.replaceAll("_", " ")}</strong> · {s.enabled ? "enabled" : "disabled"}</p>
            </div>
            <p className="text-neutral-600">{s.subscriptionCost}</p>
            {link ? <a className="inline-flex min-h-11 items-center underline" href={link} target="_blank" rel="noreferrer">1. Create an account: {link}</a> : <p>No sign-up link on file; check the supplier&apos;s website.</p>}
            {s.adapter === "planned" ? <p className="rounded bg-neutral-50 p-2">No adapter exists for this supplier yet, so it cannot be connected.</p> : (
              <>
                <form action={saveSupplierAction} className="space-y-2">
                  <input type="hidden" name="code" value={s.code} />
                  {s.credentials.map((f) => (
                    <label key={f.key} className="block">{f.label} {f.saved ? <span className="text-xs text-emerald-700">saved (hidden)</span> : null}
                      <input name={f.key} type="password" autoComplete="off" placeholder={f.saved ? "leave blank to keep" : f.help ?? ""} className={input} />
                    </label>
                  ))}
                  {s.adapter === "generic-feed" ? <label className="block">Field mapping (JSON)<textarea name="feedMapping" rows={3} className={`${input} font-mono text-xs`} /></label> : null}
                  <button className={btn}>2. Save credentials</button>
                </form>
                <div className="flex flex-wrap gap-2">
                  <form action={testSupplierAction}><input type="hidden" name="code" value={s.code} /><button className={btn}>3. Test connection</button></form>
                  {s.connectionStatus === "CONNECTED" ? <form action={enableSupplierAction}><input type="hidden" name="code" value={s.code} /><input type="hidden" name="enabled" value={s.enabled ? "false" : "true"} /><button className={btn}>{s.enabled ? "Disable" : "4. Enable"}</button></form> : null}
                </div>
                {s.lastTestMessage ? <p className="text-xs text-neutral-500">Last test: {s.lastTestMessage}</p> : null}
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}

async function StripeStep({ items }: { items: ChecklistItem[] }) {
  const v = await integrationView(db, "stripe");
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Stripe (test keys first)</h2>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li><a className="underline" href={LINKS.stripeSignup} target="_blank" rel="noreferrer">Create a Stripe account</a> (free; you pay fees only on real payments).</li>
        <li>Switch to <strong>test mode</strong>, open <a className="underline" href={LINKS.stripeKeys} target="_blank" rel="noreferrer">API keys</a>, copy the secret key (sk_test_...).</li>
        <li>Create a <a className="underline" href={LINKS.stripeWebhooks} target="_blank" rel="noreferrer">webhook endpoint</a> at <code>https://YOUR-SITE/api/stripe/webhook</code> for checkout.session.completed and checkout.session.expired; copy its signing secret (whsec_...).</li>
      </ol>
      <Items items={items} step="stripe" />
      <IntegrationForm v={v} action={saveStripeAction} extra={
        <label className="flex items-start gap-2 rounded bg-red-50 p-3"><input type="checkbox" name="confirmLive" className="mt-1 h-5 w-5" />
          <span><strong>Only for LIVE keys (sk_live_...):</strong> I understand this stores a live key and real customer cards could be charged. Leave unticked to keep test mode. A live key is also ignored unless the host sets ALLOW_LIVE_STRIPE=true.</span></label>
      } />
      <form action={testIntegrationAction}><input type="hidden" name="code" value="stripe" /><button className={btn} disabled={v.status === "NOT_CONFIGURED"}>Test key (read-only check, charges nothing)</button></form>
      {v.lastTestMessage ? <p className="text-xs text-neutral-500">Last test: {v.lastTestMessage}</p> : null}
    </section>
  );
}

async function EmailStep({ items }: { items: ChecklistItem[] }) {
  const v = await integrationView(db, "email");
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Email provider</h2>
      <p className="text-sm">Sign up with <a className="underline" href={LINKS.resend} target="_blank" rel="noreferrer">Resend</a> or <a className="underline" href={LINKS.postmark} target="_blank" rel="noreferrer">Postmark</a>, verify your sending domain there, create an API key, paste it below.</p>
      <Items items={items} step="email" />
      <IntegrationForm v={v} action={saveEmailAction} />
      <form action={testIntegrationAction}><input type="hidden" name="code" value="email" /><button className={btn} disabled={v.status === "NOT_CONFIGURED"}>Test key</button></form>
      {v.lastTestMessage ? <p className="text-xs text-neutral-500">Last test: {v.lastTestMessage}</p> : null}
    </section>
  );
}

async function TaxStep({ items }: { items: ChecklistItem[] }) {
  const [t, s] = await Promise.all([getSetting<TaxChoice>(db, "tax"), getSetting<ShippingChoice>(db, "shipping")]);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Tax and shipping decisions</h2>
      <p className="text-sm text-neutral-600">These are recorded as your decisions for the launch checklist. Ask an accountant about sales tax; this page is not tax advice and does not verify compliance.</p>
      <Items items={items} step="tax" />
      <form action={saveTaxAction} className="space-y-3 rounded-xl border p-4 text-sm">
        <fieldset className="space-y-1"><legend className="font-semibold">Sales tax</legend>
          {([["stripe_tax", "Use Stripe Tax"], ["rate_table", "Use my own rate table"], ["not_collecting", "Not collecting yet (no nexus / below thresholds)"]] as const).map(([val, label]) => (
            <label key={val} className="flex min-h-11 items-center gap-2"><input type="radio" name="mode" value={val} defaultChecked={t?.mode === val} className="h-5 w-5" /> {label}</label>))}
        </fieldset>
        <label className="block">States where you are registered to collect (e.g. IL)<input name="registeredStates" defaultValue={t?.registeredStates ?? ""} className={input} /></label>
        <fieldset className="space-y-1"><legend className="font-semibold">Shipping</legend>
          {([["flat", "Flat rate"], ["free_over", "Flat rate, free above a total"], ["supplier_quote", "Pass through supplier freight quotes"]] as const).map(([val, label]) => (
            <label key={val} className="flex min-h-11 items-center gap-2"><input type="radio" name="shippingMode" value={val} defaultChecked={s?.mode === val} className="h-5 w-5" /> {label}</label>))}
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <label>Flat charge ($)<input name="flatDollars" inputMode="decimal" defaultValue={s?.flatDollars ?? ""} className={input} /></label>
          <label>Free above ($)<input name="freeOverDollars" inputMode="decimal" defaultValue={s?.freeOverDollars ?? ""} className={input} /></label>
        </div>
        <button className={primary}>Save decisions</button>
      </form>
    </section>
  );
}

async function LimitsStep({ items }: { items: ChecklistItem[] }) {
  const c = await db.controlSettings.findUnique({ where: { id: "singleton" } });
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Spend limits</h2>
      <p className="text-sm text-neutral-600">The most the system may spend with suppliers. A cap of $0 blocks all supplier spending. Saving caps does not switch supplier orders on.</p>
      <Items items={items} step="limits" />
      <form action={saveLimitsAction} className="grid grid-cols-2 gap-3 rounded-xl border p-4 text-sm">
        <label>Per order ($)<input name="perOrderCap" type="number" min="0" step="0.01" defaultValue={((c?.perOrderSupplierCapCents ?? 0) / 100).toString()} className={input} /></label>
        <label>Per day ($)<input name="dailyCap" type="number" min="0" step="0.01" defaultValue={((c?.dailySupplierSpendCapCents ?? 0) / 100).toString()} className={input} /></label>
        <div className="col-span-2"><button className={primary}>Save caps</button></div>
      </form>
    </section>
  );
}

async function LaunchStep({ items }: { items: ChecklistItem[] }) {
  const mode = await effectiveStripeMode(db);
  const ready = readinessFor(items, mode);
  const act = await currentActivation(db);
  const legal = items.find((i) => i.id === "legal");
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-bold">Launch checklist</h2>
      <ul className="space-y-2" data-testid="launch-checklist">
        {items.map((i) => (
          <li key={i.id} data-item={i.id} data-status={i.status} className="rounded border p-2 text-sm">
            <span className={`mr-2 rounded px-2 py-0.5 text-xs font-semibold ${chip[i.status]}`}>{chipText[i.status]}</span>
            <strong>{i.label}</strong> <span className="text-xs text-neutral-500">({i.requiredFor.join(" + ")})</span>
            <p className="text-neutral-600">{i.detail}</p>
          </li>
        ))}
      </ul>
      <form action={legalAction} className="flex items-center gap-2 rounded border p-3 text-sm">
        <input type="checkbox" name="reviewed" defaultChecked={legal?.status === "done"} className="h-5 w-5" id="legal" />
        <label htmlFor="legal">The shipping, returns, privacy and terms pages have been reviewed by a qualified person.</label>
        <button className={btn}>Save</button>
      </form>

      <div className="space-y-3 rounded-xl border-2 border-neutral-900 p-4 text-sm" data-testid="activate-panel">
        <h3 className="text-base font-bold">Activate business</h3>
        <p>Detected Stripe mode: <strong>{mode === "none" ? "no key" : mode.toUpperCase()}</strong>. {mode === "live" ? "LIVE: this will switch on real payments and real supplier orders." : "TEST: this records your authorisation only. No live payments and no supplier spending are enabled."}</p>
        {act ? <p className="rounded bg-emerald-50 p-2" data-testid="activation-record">Authorised {act.authorisedAt.toISOString()} in {act.mode.toUpperCase()} mode{act.liveRequested ? " (live payments requested)" : ""}.</p> : null}
        {ready.ready ? null : <div data-testid="activate-blockers"><p className="font-semibold">Blocked by:</p><ul className="list-disc pl-5">{ready.blockers.map((b) => <li key={b.id}>{b.label}</li>)}{mode === "none" ? <li>No Stripe key</li> : null}</ul></div>}
        <form action={activateAction} className="space-y-3">
          <label className="flex items-start gap-2"><input type="checkbox" name="authorise" disabled={!ready.ready} className="mt-1 h-5 w-5" /> I am the owner and I authorise this launch.</label>
          <label className="block">Type {ACTIVATE_PHRASE}<input name="phrase" disabled={!ready.ready} autoComplete="off" className={input} /></label>
          {mode === "live" ? <label className="block">LIVE only: type {LIVE_PHRASE}<input name="livePhrase" disabled={!ready.ready} autoComplete="off" className={input} /></label> : null}
          <button data-testid="activate-button" disabled={!ready.ready} className={`${primary} disabled:cursor-not-allowed disabled:opacity-40`}>Activate business</button>
        </form>
        {act ? <form action={revokeAction}><button className={btn}>Revoke authorisation (turns live checkout and supplier orders off)</button></form> : null}
      </div>
    </section>
  );
}
