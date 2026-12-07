import { refreshBrand } from "@/lib/ops/brand-runtime";
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { brand } from "@/config/brand";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { db } from "@/lib/db";
import { readVisitorId as visitorId } from "@/lib/visitor";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import StoreChrome from "@/components/StoreChrome";

export async function generateMetadata(): Promise<Metadata> {
  await refreshBrand(db);
  return {
  title: { default: brand.name, template: `%s · ${brand.name}` },
  description: brand.tagline,
  applicationName: brand.name,
  manifest: "/manifest.webmanifest",
  icons: { icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }, { url: "/icons/icon.svg", type: "image/svg+xml" }], apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  appleWebApp: { capable: true, title: brand.name, statusBarStyle: "default" },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: brand.colors.primary,
};

const POLICY_LINKS = [["/policies/shipping", "Shipping"], ["/policies/returns", "Returns"], ["/policies/privacy", "Privacy"], ["/policies/terms", "Terms"], ["/product-safety", "Product safety"]] as const;

const linkClass = "min-h-11 items-center rounded-md px-2 text-sm font-medium text-neutral-800 hover:text-neutral-900 hover:underline";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await refreshBrand(db);
  let cartCount = 0;
  try {
    const id = await visitorId();
    if (!id) throw new Error("no cart yet");
    const agg = await db.cartItem.aggregate({ where: { cartId: id }, _sum: { quantity: true } });
    cartCount = agg._sum.quantity ?? 0;
  } catch {
    // Database unavailable: render the shell without cart count rather than failing the page.
  }
  const brandStyle = { ["--brand-primary" as string]: brand.colors.primary, ["--brand-accent" as string]: brand.colors.accent };
  return (
    <html lang="en">
      <body style={brandStyle} className="min-h-screen bg-white text-neutral-900 antialiased">
        <ServiceWorkerRegister />
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:shadow-lg">
          Skip to content
        </a>

        <StoreChrome>
        <header className="sticky top-0 z-40 border-b border-neutral-200 bg-white/95 backdrop-blur">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 md:flex-nowrap md:gap-x-6">
            <Link href="/" aria-label={`${brand.name} home`} className="order-1 flex min-h-11 shrink-0 items-center rounded-md text-xl font-extrabold tracking-tight md:text-2xl" style={{ color: "var(--brand-primary)" }}>
              {brand.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={brand.logoUrl} alt={brand.name} className="h-8" />
              ) : <span>{brand.logoText}</span>}
            </Link>

            <nav aria-label="Account and cart" className="order-2 ml-auto flex items-center gap-x-1 md:order-3 md:ml-0">
              <Link href="/track" className={`${linkClass} hidden lg:flex`}>Track order</Link>
              <Link href="/wishlist" className={`${linkClass} flex`}>Wishlist</Link>
              <Link href="/account" className={`${linkClass} flex`}>Account</Link>
              <Link href="/cart" className="ml-1 inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold text-white" style={{ background: "var(--brand-primary)" }}>
                Cart ({cartCount})
              </Link>
            </nav>

            <form action="/shop" role="search" className="order-3 flex w-full md:order-2 md:w-auto md:max-w-2xl md:flex-1">
              <label htmlFor="site-search" className="sr-only">Search products</label>
              <input
                id="site-search"
                name="q"
                type="search"
                autoComplete="off"
                placeholder={`Search ${brand.name} products`}
                className="h-11 min-w-0 flex-1 rounded-l-full border border-r-0 border-neutral-300 bg-white px-4 text-base placeholder:text-neutral-600 md:text-sm"
              />
              <button type="submit" className="h-11 shrink-0 rounded-r-full bg-neutral-900 px-5 text-sm font-semibold text-white hover:bg-neutral-800">
                Search
              </button>
            </form>
          </div>

          <nav aria-label="Categories" className="border-t border-neutral-200">
            <ul className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-2">
              <li className="shrink-0"><Link href="/shop" className={`${linkClass} inline-flex whitespace-nowrap font-semibold`}>All products</Link></li>
              {STOREFRONT_CATEGORIES.map((c) => (
                <li key={c.slug} className="shrink-0">
                  <Link href={`/shop?category=${c.slug}`} className="inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-3 text-sm text-neutral-700 hover:text-neutral-900 hover:underline">
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </header>
        </StoreChrome>

        <main id="main" className="mx-auto min-h-[70vh] w-full max-w-7xl px-4 py-6 md:py-8">{children}</main>

        <StoreChrome>
        <footer className="mt-16 border-t border-neutral-200 bg-neutral-50">
          <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 text-sm md:grid-cols-3">
            <div>
              <p className="text-lg font-extrabold" style={{ color: "var(--brand-primary)" }}>{brand.name}</p>
              <p className="mt-1 text-neutral-700">{brand.tagline}</p>
              <p className="mt-4 text-neutral-700">Prices in USD. Shipping and returns policies apply.</p>
            </div>
            <nav aria-label="Help" className="flex flex-col items-start">
              <p className="mb-1 font-semibold text-neutral-900">Help</p>
              <Link href="/track" className={`${linkClass} -ml-2 flex`}>Order tracking</Link>
              <Link href="/contact" className={`${linkClass} -ml-2 flex`}>Contact us</Link>
              <a href={`mailto:${brand.supportEmail}`} className={`${linkClass} -ml-2 flex`}>{brand.supportEmail}</a>
            </nav>
            <nav aria-label="Policies" className="flex flex-col items-start">
              <p className="mb-1 font-semibold text-neutral-900">Policies</p>
              {POLICY_LINKS.map(([href, label]) => (
                <Link key={href} href={href} className={`${linkClass} -ml-2 flex`}>{label}</Link>
              ))}
            </nav>
          </div>
          <p className="border-t border-neutral-200 px-4 py-4 text-center text-xs text-neutral-700">
            © {new Date().getFullYear()} {brand.name}. All rights reserved.
          </p>
        </footer>
        </StoreChrome>
      </body>
    </html>
  );
}
