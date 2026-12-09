import { refreshBrand } from "@/lib/ops/brand-runtime";
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { SavedProvider, SavedCount } from "@/components/Saved";
import localFont from "next/font/local";
import "./globals.css";
import { brand } from "@/config/brand";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { db } from "@/lib/db";
import { readVisitorId as visitorId } from "@/lib/visitor";
import { departmentCovers } from "@/lib/storefront/department-covers";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import StoreChrome from "@/components/StoreChrome";
import { TabBar } from "@/components/TabBar";

// Archivo (SIL Open Font License), variable in weight and width. Bundled locally so builds never depend on a font CDN.
const archivo = localFont({
  src: [
    { path: "./fonts/archivo-latin.woff2", weight: "100 900", style: "normal" },
    { path: "./fonts/archivo-latin-italic.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-archivo",
  display: "swap",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
});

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

const navLink = "inline-flex min-h-11 items-center rounded-full px-3 text-sm font-semibold text-ink hover:bg-paper";
const footLink = "inline-flex min-h-11 items-center text-sm text-white/75 hover:text-white";

function Icon({ d }: { d: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}
const HEART = "M12 20.5s-7.5-4.4-7.5-10.1A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 7.5 2.8c0 5.7-7.5 10.1-7.5 10.1Z";
const PERSON = "M12 12.5a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4Zm-7.5 8c.7-3.4 3.7-5.6 7.5-5.6s6.8 2.2 7.5 5.6";
const SEARCH = "M10.8 18.1a7.3 7.3 0 1 0 0-14.6 7.3 7.3 0 0 0 0 14.6Zm5.2-2.1 4.5 4.5";
const BAG = "M5.5 8.5h13l-1.1 11.5H6.6L5.5 8.5Zm3.5 0a3 3 0 0 1 6 0";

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
  // Only departments that have something to sell get a chip; if the count is unavailable, show them all.
  const covers = await departmentCovers(STOREFRONT_CATEGORIES.map((c) => c.slug)).catch(() => null);
  const navDepartments = covers && covers.size > 0 ? STOREFRONT_CATEGORIES.filter((c) => (covers.get(c.slug)?.count ?? 0) > 0) : STOREFRONT_CATEGORIES;
  const brandStyle = { ["--brand-primary" as string]: brand.colors.primary, ["--brand-accent" as string]: brand.colors.accent };
  return (
    <html lang="en" className={archivo.variable}>
      <body style={brandStyle} className="min-h-screen bg-white font-sans text-ink antialiased">
        <SavedProvider>
        <ServiceWorkerRegister />
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:shadow-lg">
          Skip to content
        </a>

        <StoreChrome>
        <header className="sticky top-0 z-40 border-b border-line bg-white/90 backdrop-blur-md">
          <div className="mx-auto flex h-[3.75rem] max-w-7xl items-center gap-2 px-3 md:h-auto md:gap-6 md:px-4 md:py-3">
            <Link href="/" aria-label={`${brand.name} home`} className="flex min-h-11 shrink-0 items-center rounded-md pr-0.5 text-[1.45rem] leading-none text-cobalt md:pr-1 md:text-[2rem]">
              {brand.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={brand.logoUrl} alt={brand.name} className="h-7 md:h-8" />
              ) : <span className="type-wordmark">{brand.logoText}</span>}
            </Link>

            <form action="/shop" role="search" className="flex min-w-0 flex-1 md:max-w-2xl">
              <label htmlFor="site-search" className="sr-only">Search products</label>
              <div className="flex h-11 w-full items-center rounded-full bg-paper pl-3 pr-1 ring-1 ring-transparent focus-within:bg-white focus-within:ring-2 focus-within:ring-cobalt md:h-12 md:pl-4">
                <span className="text-ink/60"><Icon d={SEARCH}/></span>
                <input
                  id="site-search"
                  name="q"
                  type="search"
                  autoComplete="off"
                  enterKeyHint="search"
                  placeholder="Search anything"
                  className="h-full min-w-0 flex-1 bg-transparent px-2 text-base text-ink placeholder:text-ink/55 focus:outline-none md:px-3 md:text-sm"
                />
                <button type="submit" className="hidden h-10 shrink-0 rounded-full bg-ink px-5 text-sm font-bold text-white hover:bg-cobalt md:block">
                  Search
                </button>
              </div>
            </form>

            <nav aria-label="Account and cart" className="flex shrink-0 items-center gap-x-0.5">
              <Link href="/track" className="hidden min-h-11 items-center rounded-full px-3 text-sm font-semibold text-ink hover:bg-paper lg:inline-flex">Track order</Link>
              <Link href="/wishlist" aria-label="Saved items" className={`${navLink} relative hidden w-11 justify-center px-0 md:inline-flex lg:w-auto lg:px-3`}>
                <span className="lg:hidden"><Icon d={HEART}/></span><span className="hidden lg:inline">Saved</span>
                <SavedCount />
              </Link>
              <Link href="/account" aria-label="Account" className={`${navLink} hidden w-11 justify-center px-0 md:inline-flex lg:w-auto lg:px-3`}>
                <span className="lg:hidden"><Icon d={PERSON}/></span><span className="hidden lg:inline">Account</span>
              </Link>
              <Link href="/cart" aria-label={`Cart, ${cartCount} item${cartCount === 1 ? "" : "s"}`} className="relative ml-0.5 inline-flex h-11 min-w-11 items-center justify-center gap-2 rounded-full bg-cobalt text-sm font-bold text-white hover:brightness-110 md:ml-1 md:pl-4 md:pr-1.5">
                <span className="md:hidden"><Icon d={BAG}/></span>
                <span className="hidden md:inline">Cart</span>
                <span className={`absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-volt px-1 text-[0.7rem] font-extrabold text-ink md:static md:h-8 md:min-w-8 md:px-2 md:text-sm ${cartCount === 0 ? "max-md:hidden" : ""}`}>{cartCount}</span>
              </Link>
            </nav>
          </div>

          <nav aria-label="Categories" className="hidden md:block">
            <ul className="scroll-quiet mx-auto flex max-w-7xl gap-2 overflow-x-auto px-4 pb-3">
              <li className="shrink-0"><Link href="/shop" className="inline-flex min-h-10 items-center whitespace-nowrap rounded-full bg-ink px-4 text-sm font-semibold text-white">All</Link></li>
              <li className="shrink-0"><Link href="/smash" className="inline-flex min-h-10 items-center whitespace-nowrap rounded-full bg-volt px-4 text-sm font-bold text-ink">Smash or pass</Link></li>
              <li className="shrink-0"><Link href="/kits" className="inline-flex min-h-10 items-center whitespace-nowrap rounded-full bg-cobalt px-4 text-sm font-bold text-white">Kits</Link></li>
              <li className="shrink-0"><Link href="/spin" className="inline-flex min-h-10 items-center whitespace-nowrap rounded-full border border-ink px-4 text-sm font-bold text-ink">Daily spin</Link></li>
              {navDepartments.map((c) => (
                <li key={c.slug} className="shrink-0">
                  <Link href={`/shop?category=${c.slug}`} className="inline-flex min-h-10 items-center whitespace-nowrap rounded-full border border-line px-4 text-sm font-medium text-ink hover:border-ink">
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </header>
        </StoreChrome>

        <main id="main" className="mx-auto min-h-[70vh] w-full max-w-7xl px-4 pb-24 pt-5 md:py-8">{children}</main>

        <StoreChrome><TabBar /></StoreChrome>

        <StoreChrome hideOn={["/smash"]}>
        <footer className="on-dark mt-8 bg-ink text-white md:mt-20">
          <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 md:grid-cols-[1.4fr_1fr_1fr]">
            <div>
              <p className="type-wordmark text-4xl text-white">{brand.name}</p>
              <p className="mt-3 max-w-xs text-sm text-white/75">{brand.tagline} Prices in US dollars. Shipping and returns policies apply.</p>
            </div>
            <nav aria-label="Help" className="flex flex-col items-start">
              <p className="mb-1 text-sm font-bold text-volt">Help</p>
              <Link href="/track" className={footLink}>Track an order</Link>
              <Link href="/contact" className={footLink}>Contact us</Link>
              <a href={`mailto:${brand.supportEmail}`} className={footLink}>{brand.supportEmail}</a>
            </nav>
            <nav aria-label="Policies" className="flex flex-col items-start">
              <p className="mb-1 text-sm font-bold text-volt">Policies</p>
              {POLICY_LINKS.map(([href, label]) => (
                <Link key={href} href={href} className={footLink}>{label}</Link>
              ))}
            </nav>
          </div>
          <p className="border-t border-white/10 px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-5 text-center text-xs text-white/60 md:pb-5">
            © {new Date().getFullYear()} {brand.name}. All rights reserved.
          </p>
        </footer>
        </StoreChrome>
        </SavedProvider>
      </body>
    </html>
  );
}
