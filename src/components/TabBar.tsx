"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSaved } from "@/components/Saved";

const TABS = [
  { href: "/", label: "Home", d: "M4 11.2 12 4.5l8 6.7V20h-5.2v-5.4H9.2V20H4v-8.8Z", match: (p: string) => p === "/" },
  { href: "/shop", label: "Shop", d: "M4.5 4.5h6v6h-6zm9 0h6v6h-6zm-9 9h6v6h-6zm9 0h6v6h-6z", match: (p: string) => p.startsWith("/shop") || p.startsWith("/product") || p.startsWith("/kits") },
  { href: "/smash", label: "Smash", d: "", match: (p: string) => p.startsWith("/smash") },
  { href: "/wishlist", label: "Saved", d: "M12 20.5s-7.5-4.4-7.5-10.1A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 7.5 2.8c0 5.7-7.5 10.1-7.5 10.1Z", match: (p: string) => p.startsWith("/wishlist") },
  { href: "/account", label: "Me", d: "M12 12.5a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4Zm-7.5 8c.7-3.4 3.7-5.6 7.5-5.6s6.8 2.2 7.5 5.6", match: (p: string) => p.startsWith("/account") },
];

/** Phone-only bottom bar, like an app. The middle tab is the Smash or Pass deck. */
export function TabBar() {
  const path = usePathname() ?? "/";
  const { saved, ready } = useSaved();
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white/92 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
      <ul className="mx-auto grid h-[4.25rem] max-w-md grid-cols-5 items-center">
        {TABS.map((t) => {
          const on = t.match(path);
          if (t.href === "/smash") {
            return (
              <li key={t.href} className="flex justify-center">
                <Link href={t.href} aria-current={on ? "page" : undefined} aria-label="Smash or pass"
                  className={`-mt-6 flex h-[3.75rem] w-[3.75rem] items-center justify-center rounded-full border-4 border-white shadow-[0_10px_24px_-10px_rgba(21,19,61,0.7)] transition active:scale-90 ${on ? "bg-ink text-volt" : "bg-volt text-ink"}`}>
                  <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" fill="currentColor" /></svg>
                </Link>
              </li>
            );
          }
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={on ? "page" : undefined}
                className={`relative mx-auto flex h-14 w-16 flex-col items-center justify-center gap-0.5 rounded-2xl text-[0.7rem] font-bold transition active:scale-90 ${on ? "text-cobalt" : "text-ink/60"}`}>
                <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                  <path d={t.d} fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                </svg>
                {t.label}
                {t.href === "/wishlist" && ready && saved.size > 0 ? (
                  <span className="absolute right-2 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-sale px-1 text-[0.6rem] font-extrabold text-white">{saved.size > 99 ? "99+" : saved.size}</span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
