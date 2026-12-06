import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Commerce pages are per-visitor (cart, wishlist, admin) and read the DB, so they render dynamically.
  cacheComponents: false,
  poweredByHeader: false,
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  headers: async () => [
    { source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "X-Content-Type-Options", value: "nosniff" }, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] },
  ],
};

export default nextConfig;
