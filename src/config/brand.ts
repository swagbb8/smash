// Single source of truth for branding. Change values here (or via env) to rebrand.
export const brand = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME ?? "SMASH",
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE ?? "Everyday essentials, delivered",
  logoText: process.env.NEXT_PUBLIC_BRAND_LOGO ?? "SMASH",
  logoUrl: process.env.NEXT_PUBLIC_BRAND_LOGO_URL ?? "",
  colors: {
    primary: process.env.NEXT_PUBLIC_BRAND_PRIMARY ?? "#E11D48",
    accent: process.env.NEXT_PUBLIC_BRAND_ACCENT ?? "#111827",
    surface: "#FFFFFF",
  },
  supportEmail: process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "support@example.com",
  currency: "usd",
  country: "US",
} as const;
