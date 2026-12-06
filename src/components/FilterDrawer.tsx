"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Filters on the shop page. Below md it is a drawer that slides in from the right over a backdrop
 * (Escape or the backdrop closes it). From md up the same content is a plain sidebar.
 */
export function FilterDrawer({ activeCount, children }: { activeCount: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-controls="shop-filter-panel"
        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-neutral-300 bg-white px-5 text-sm font-semibold md:hidden"
      >
        Filters{activeCount > 0 ? ` (${activeCount} active)` : ""}
      </button>

      <div
        id="shop-filter-panel"
        onClick={(e) => { if (e.target === e.currentTarget) close(); }}
        className={open ? "fixed inset-0 z-50 bg-neutral-900/50 md:static md:z-auto md:bg-transparent" : "hidden md:block"}
      >
        <div
          role={open ? "dialog" : undefined}
          aria-modal={open ? true : undefined}
          aria-label="Filters"
          className={open ? "ml-auto flex h-full w-[min(22rem,90vw)] flex-col overflow-y-auto bg-white p-5 shadow-xl md:h-auto md:w-auto md:overflow-visible md:bg-transparent md:p-0 md:shadow-none" : undefined}
        >
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-bold">Filters</h2>
            <button ref={closeRef} type="button" onClick={close} className="inline-flex min-h-11 items-center px-3 text-sm font-semibold md:hidden">
              Close
            </button>
          </div>
          {children}
        </div>
      </div>
    </>
  );
}
