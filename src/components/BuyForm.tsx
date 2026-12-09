"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { addToCartWithStateAction, type AddState } from "@/app/actions";

/** The product page buy form. Fields are passed in from the server; this adds the confirmation toast. */
export function BuyForm({ children }: { children: React.ReactNode }) {
  const [state, action] = useActionState<AddState, FormData>(addToCartWithStateAction, null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!state) return;
    setOpen(true);
    const t = setTimeout(() => setOpen(false), state.status === "added" ? 6000 : 9000);
    return () => clearTimeout(t);
  }, [state]);

  return (
    <form id="buy" action={action} className="space-y-5">
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(10rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4 md:bottom-6">
        {open && state ? (
          <div role="status" className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-2xl bg-ink px-4 py-3 text-white shadow-[0_18px_40px_-16px_rgba(21,19,61,0.7)]">
            {state.status === "added" ? (
              <>
                <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-volt text-ink">
                  <svg viewBox="0 0 24 24" width="18" height="18"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
                <span className="flex-1 text-sm font-bold">Added to your cart</span>
                <Link href="/cart" className="inline-flex min-h-11 items-center rounded-full bg-white px-4 text-sm font-extrabold text-ink">View cart</Link>
              </>
            ) : (
              <span className="flex-1 text-sm font-semibold">{state.message}</span>
            )}
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="flex h-11 w-9 items-center justify-center text-white/70 hover:text-white">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
            </button>
          </div>
        ) : null}
      </div>
    </form>
  );
}

/** Main Add to cart button; shows progress while the item is being added. */
export function BuyButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}
      className="inline-flex h-14 flex-1 items-center justify-center rounded-full bg-cobalt text-lg font-extrabold text-white shadow-[0_12px_24px_-12px_rgba(43,54,245,0.8)] hover:brightness-110 disabled:opacity-75">
      {pending ? "Adding…" : "Add to cart"}
    </button>
  );
}
