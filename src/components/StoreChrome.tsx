"use client";

import { usePathname } from "next/navigation";

/** Renders the storefront header/footer everywhere except the owner area, which has its own layout. */
export default function StoreChrome({ children }: { children: React.ReactNode }) {
  const path = usePathname() ?? "";
  if (path === "/admin" || path.startsWith("/admin/")) return null;
  return <>{children}</>;
}
