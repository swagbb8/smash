import Link from "next/link";
import { brand } from "@/config/brand";
import { hasAdminSession } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { getControls } from "@/lib/runtime";
import { stripeMode } from "@/lib/payments/stripe";
import { logoutAction } from "./actions";

const NAV = [
  ["/admin", "Overview"], ["/admin/automation", "Automation"], ["/admin/orders", "Orders"], ["/admin/products", "Products"],
  ["/admin/connections", "Supplier connections"], ["/admin/suppliers", "Supplier tools"], ["/admin/comparison", "Supplier comparison"],
  ["/admin/refunds", "Refunds"], ["/admin/returns", "Returns & cancellations"], ["/admin/claims", "Supplier claims"], ["/admin/support", "Support inbox"],
  ["/admin/finance", "Finance"], ["/admin/coupons", "Coupons"], ["/admin/kits", "Kits"], ["/admin/reviews", "Reviews"], ["/admin/shipping-tax", "Shipping & tax"], ["/admin/compliance", "Compliance"],
  ["/admin/alerts", "Alerts"], ["/admin/email", "Email"], ["/admin/setup", "Setup wizard"], ["/admin/settings", "Settings"],
] as const;

/**
 * Owner area layout: no store header, search, cart or footer (StoreChrome hides them on /admin). A top bar shows
 * store mode, kill-switch state and open alerts; the sidebar becomes a Menu button on a phone. The login page
 * renders without either, because the bar and menu only appear for a signed-in owner.
 */
// "Add to Home Screen" on the admin pages installs the owner command center, not the shop.
export const metadata = { manifest: "/admin.webmanifest", appleWebApp: { capable: true, title: "SMASH Admin", statusBarStyle: "default" as const } };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const signedIn = await hasAdminSession().catch(() => false);
  if (!signedIn) return <div className="min-w-0">{children}</div>;
  const [controls, openAlerts] = await Promise.all([
    getControls().catch(() => null),
    db.automationAlert.count({ where: { resolvedAt: null } }).catch(() => 0),
  ]);
  const mode = stripeMode();
  const storeMode = mode === "live" && controls?.liveCheckoutEnabled ? "LIVE" : mode === "none" ? "SANDBOX" : "TEST";
  const modeClass = storeMode === "LIVE" ? "bg-red-600 text-white" : storeMode === "TEST" ? "bg-amber-200 text-amber-950" : "bg-neutral-200 text-neutral-900";
  const killed = !!controls?.emergencyShutdown;
  const links = NAV.map(([href, label]) => (
    <Link key={href} href={href} className="flex min-h-11 items-center rounded px-3 hover:bg-neutral-100">{label}</Link>
  ));
  return (
    <div data-testid="admin-shell" className="admin-ui -mx-4 -my-6 md:-my-8">
      <header data-testid="admin-topbar" className="sticky top-0 z-40 flex flex-wrap items-center gap-2 border-b bg-white px-4 py-2 text-sm">
        <Link href="/admin" className="mr-2 font-extrabold" style={{ color: "var(--brand-primary)" }}>{brand.name} · Owner</Link>
        <Link href="/admin/command" className="rounded-full bg-neutral-900 px-3 py-1 text-xs font-extrabold text-white">Command</Link>
        <Link href="/admin/network" className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-extrabold">Supplier network</Link>
        <Link href="/admin/branding" className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-extrabold">Branding</Link>
        <span data-testid="store-mode" className={`rounded px-2 py-0.5 text-xs font-bold ${modeClass}`}>{storeMode}</span>
        <Link href="/admin/automation" data-testid="kill-state" className={`rounded px-2 py-0.5 text-xs font-bold ${killed ? "bg-red-600 text-white" : "bg-green-100 text-green-900"}`}>
          {killed ? "STOPPED (kill switch on)" : "Automation on"}
        </Link>
        <Link href="/admin/automation#alerts" data-testid="alert-count" className={`rounded px-2 py-0.5 text-xs font-bold ${openAlerts ? "bg-amber-200 text-amber-950" : "bg-neutral-100 text-neutral-700"}`}>
          {openAlerts} open alert{openAlerts === 1 ? "" : "s"}
        </Link>
        <form action={logoutAction} className="ml-auto"><button className="min-h-11 px-2 text-neutral-600 underline">Sign out</button></form>
      </header>
      <div className="grid gap-4 px-4 py-4 md:grid-cols-[210px_1fr] md:gap-6">
        <details data-testid="admin-menu" className="rounded border md:hidden">
          <summary className="flex min-h-11 cursor-pointer items-center px-3 font-semibold">Menu</summary>
          <nav aria-label="Owner menu" className="border-t p-1 text-sm">{links}</nav>
        </details>
        <nav aria-label="Owner sections" data-testid="admin-sidebar" className="hidden space-y-0.5 text-sm md:block">{links}</nav>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
