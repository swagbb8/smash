"use client";

import { usePathname } from "next/navigation";

/** Renders the storefront header/footer everywhere except the owner area, which has its own layout. */
export default function StoreChrome({ children, hideOn = [] }: { children: React.ReactNode; hideOn?: string[] }) {
  const path = usePathname() ?? "";
  if (path === "/admin" || path.startsWith("/admin/")) return null;
  if (hideOn.includes(path)) return null;
  return <>{children}</>;
}
