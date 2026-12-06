import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { brand } from "@/config/brand";
import { db } from "@/lib/db";
import { readVisitorId as visitorId } from "@/lib/visitor";

export const metadata: Metadata = {
  title: { default: brand.name, template: `%s · ${brand.name}` },
  description: brand.tagline,
};


const CATEGORIES = [
  ["clothing", "Clothing"], ["electronics", "Electronics"], ["automotive", "Automotive"],
  ["pet-supplies", "Pet Supplies"], ["home-decor", "Home Decor"], ["tools", "Tools"],
  ["beauty", "Beauty"], ["kitchen", "Kitchen"],
] as const;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let cartCount = 0;
  try {
    const id = await visitorId();
    if (!id) throw new Error("no cart yet");
    const agg = await db.cartItem.aggregate({ where: { cartId: id }, _sum: { quantity: true } });
    cartCount = agg._sum.quantity ?? 0;
  } catch {
    // Database unavailable: render the shell without cart count rather than failing the page.
  }
  return (
    <html lang="en">
      <body style={{ ["--brand-primary" as string]: brand.colors.primary, ["--brand-accent" as string]: brand.colors.accent }} className="bg-white text-neutral-900 antialiased">
        <header className="sticky top-0 z-40 border-b bg-white/95 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-3">
            <Link href="/" className="flex items-center gap-2 font-extrabold tracking-tight" style={{ color: "var(--brand-primary)" }}>
              {brand.logoUrl ? <img src={brand.logoUrl} alt={brand.name} className="h-8" /> : <span className="text-2xl">{brand.logoText}</span>}
            </Link>
            <form action="/shop" className="hidden flex-1 md:block">
              <input name="q" placeholder="Search products, brands…" className="w-full rounded-full border px-4 py-2 text-sm focus:outline-none focus:ring-2" style={{ ["--tw-ring-color" as string]: "var(--brand-primary)" }} />
            </form>
            <nav className="ml-auto flex items-center gap-4 text-sm font-medium">
              <Link href="/wishlist">Wishlist</Link>
              <Link href="/account">Account</Link>
              <Link href="/track">Track order</Link>
              <Link href="/cart" className="rounded-full px-3 py-1 text-white" style={{ background: "var(--brand-primary)" }}>Cart ({cartCount})</Link>
            </nav>
          </div>
          <nav className="overflow-x-auto border-t">
            <ul className="mx-auto flex max-w-7xl gap-5 px-4 py-2 text-sm">
              <li><Link href="/shop" className="font-semibold">All</Link></li>
              {CATEGORIES.map(([slug, name]) => (
                <li key={slug}><Link href={`/shop?category=${slug}`} className="whitespace-nowrap text-neutral-600 hover:text-neutral-900">{name}</Link></li>
              ))}
            </ul>
          </nav>
        </header>
        <main className="mx-auto min-h-[70vh] max-w-7xl px-4 py-6">{children}</main>
        <footer className="mt-16 border-t bg-neutral-50">
          <div className="mx-auto grid max-w-7xl gap-6 px-4 py-10 text-sm md:grid-cols-3">
            <div>
              <p className="font-extrabold" style={{ color: "var(--brand-primary)" }}>{brand.name}</p>
              <p className="mt-1 text-neutral-600">{brand.tagline}</p>
            </div>
            <div className="space-y-1">
              <Link href="/track" className="block">Order tracking</Link>
              <a href={`mailto:${brand.supportEmail}`} className="block">Contact: {brand.supportEmail}</a>
            </div>
            <p className="text-neutral-500">© {new Date().getFullYear()} {brand.name}. Prices in USD. Shipping and returns policies apply.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
