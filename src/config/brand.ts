// Single source of truth for branding. Change values here (or via env) to rebrand.
// The store name and support email can also be set by the owner in the setup wizard: refreshBrand()
// (src/lib/ops/brand-runtime.ts) loads them on the server, and these getters return them.
const runtime: { name?: string; supportEmail?: string } = {};
export function setRuntimeBrand(v: { name?: string; supportEmail?: string }) {
  runtime.name = v.name?.trim() || undefined;
  runtime.supportEmail = v.supportEmail?.trim() || undefined;
}

export const brand = {
  get name(): string { return runtime.name ?? process.env.NEXT_PUBLIC_BRAND_NAME ?? "SMASH"; },
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE ?? "Your whole wishlist, one cart.",
  get logoText(): string { return runtime.name ?? process.env.NEXT_PUBLIC_BRAND_LOGO ?? "SMASH"; },
  logoUrl: process.env.NEXT_PUBLIC_BRAND_LOGO_URL ?? "",
  colors: {
    primary: process.env.NEXT_PUBLIC_BRAND_PRIMARY ?? "#2B36F5",
    accent: process.env.NEXT_PUBLIC_BRAND_ACCENT ?? "#15133D",
    surface: "#FFFFFF",
  },
  get supportEmail(): string { return runtime.supportEmail ?? process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "support@example.com"; },
  currency: "usd",
  country: "US",
};
