import Link from "next/link";
import { brand } from "@/config/brand";
import { requireAdmin } from "@/lib/admin/auth";
import { logoutAction } from "./actions";


const NAV = [
  ["/admin", "Overview"], ["/admin/products", "Products"], ["/admin/connections", "Supplier connections"], ["/admin/suppliers", "Supplier tools"],
  ["/admin/comparison", "Supplier comparison"], ["/admin/orders", "Orders"], ["/admin/refunds", "Refunds"], ["/admin/finance", "Finance"], ["/admin/coupons", "Coupons"],
  ["/admin/reviews", "Reviews"], ["/admin/shipping-tax", "Shipping & tax"], ["/admin/returns", "Returns & cancellations"], ["/admin/claims", "Supplier claims"], ["/admin/support", "Support inbox"], ["/admin/compliance", "Compliance"],
  ["/admin/automation", "Automation"], ["/admin/alerts", "Alerts"], ["/admin/email", "Email"], ["/admin/setup", "Setup wizard"], ["/admin/settings", "Settings"],
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Login page lives under /admin too, so the guard is applied per-page; this layout only renders nav when logged in.
  return (
    <div className="grid gap-6 md:grid-cols-[200px_1fr]">
      <AdminNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

async function AdminNav() {
  try {
    await requireAdmin();
  } catch {
    return null; // redirect handled by requireAdmin in each page; nav hidden on login
  }
  return (
    <aside className="space-y-1 text-sm">
      <p className="mb-3 font-extrabold" style={{ color: "var(--brand-primary)" }}>{brand.name} · Owner</p>
      {NAV.map(([href, label]) => (
        <Link key={href} href={href} className="block rounded px-3 py-2 hover:bg-neutral-100">{label}</Link>
      ))}
      <form action={logoutAction}><button className="mt-4 px-3 text-neutral-500 underline">Sign out</button></form>
    </aside>
  );
}
