import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Content-Security-Policy. Scripts are limited to this origin plus the inline bootstrap that Next.js emits;
// a nonce-based policy (via a proxy file) is the stronger follow-up, see docs/SECURITY-AUDIT.md.
// Checkout is a redirect to Stripe, so form-action must allow checkout.stripe.com. Catalogue images come from
// supplier hosts that vary, so img-src allows https: (see remotePatterns note below).
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${isProd ? "" : " ws: wss:"}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://checkout.stripe.com",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join("; ");

const nextConfig: NextConfig = {
  // Docker image: self-contained server output. Off by default so Netlify's adapter builds normally.
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  // Commerce pages are per-visitor (cart, wishlist, admin) and read the DB, so they render dynamically.
  cacheComponents: false,
  poweredByHeader: false,
  // Supplier images can come from any HTTPS host; narrowing this needs the list of supplier CDNs (owner decision).
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  // Tailwind v4 needs its Turbopack loader for utility classes to be generated (Next 16 default bundler).
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } } },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
        // HSTS only in production: browsers ignore it over plain HTTP anyway, and a dev host must not pin it.
        ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
      ],
    },
    // Owner pages, the cron endpoint and per-visitor pages must never be stored by a cache.
    { source: "/admin/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    // The service worker script itself must never be served stale, or a bad worker could not be replaced.
    { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    { source: "/account", headers: [{ key: "Cache-Control", value: "no-store" }] },
    { source: "/track", headers: [{ key: "Cache-Control", value: "no-store" }] },
  ],
};

export default nextConfig;
