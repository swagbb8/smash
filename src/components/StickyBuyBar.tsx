"use client";

import { useEffect, useState } from "react";

type V = { id: string; priceCents: number };
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

/**
 * Phone-only bar pinned to the bottom with the price and an Add to cart button.
 * It appears once the main buy box has scrolled away, and submits that same form (form="buy"), so there is one cart path.
 */
export function StickyBuyBar({ variants, title }: { variants: V[]; title: string }) {
  const [show, setShow] = useState(false);
  const [price, setPrice] = useState(variants[0]?.priceCents ?? 0);

  useEffect(() => {
    const form = document.getElementById("buy") as HTMLFormElement | null;
    if (!form) return;
    const io = new IntersectionObserver(([e]) => setShow(!e.isIntersecting && e.boundingClientRect.top < 0), { threshold: 0 });
    io.observe(form);
    const onChange = () => {
      const id = new FormData(form).get("variantId");
      const v = variants.find((x) => x.id === id);
      if (v) setPrice(v.priceCents);
    };
    form.addEventListener("change", onChange);
    return () => { io.disconnect(); form.removeEventListener("change", onChange); };
  }, [variants]);

  return (
    <div className={`fixed inset-x-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 border-t border-line bg-white/95 px-4 pb-3 pt-3 backdrop-blur transition-transform duration-300 motion-reduce:transition-none md:hidden ${show ? "translate-y-0" : "pointer-events-none translate-y-[calc(100%+4.25rem)]"}`}
      aria-hidden={!show}>
      <div className="mx-auto flex max-w-7xl items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-ink/70">{title}</p>
          <p className="text-lg font-extrabold leading-tight text-ink">{fmt(price)}</p>
        </div>
        <button type="submit" form="buy" tabIndex={show ? 0 : -1}
          className="inline-flex min-h-12 items-center rounded-full bg-cobalt px-6 font-extrabold text-white hover:brightness-110">
          Add to cart
        </button>
      </div>
    </div>
  );
}
