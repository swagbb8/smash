"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PRICE_PRESETS, SORTS, shopHref, type ShopParams } from "@/lib/storefront/shop-params";

type Dept = { slug: string; name: string };

/**
 * The filter sheet: slides up from the bottom on phones, opens as a panel on bigger screens.
 * Choices update a live result count; nothing changes on the page until "Show N results".
 */
export function ShopFilters({ params, departments, total, activeCount }: { params: ShopParams; departments: Dept[]; total: number; activeCount: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ShopParams>(params);
  const [count, setCount] = useState<number | null>(total);
  const sheet = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dragY = useRef<{ start: number; dy: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => { setDraft(params); setCount(total); }, [params, total]);

  // Live count while choosing.
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    const t = window.setTimeout(async () => {
      try {
        const href = shopHref(draft).replace("/shop", "/api/shop/count");
        const r = await fetch(href, { signal: ctl.signal });
        if (r.ok) setCount(((await r.json()) as { total: number }).total);
      } catch { /* keep the last count */ }
    }, 180);
    return () => { ctl.abort(); window.clearTimeout(t); };
  }, [draft, open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sheet.current?.querySelector<HTMLElement>("button, input")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", onKey); };
  }, [open]);

  function close() { setOpen(false); trigger.current?.focus(); }
  function apply() { setOpen(false); router.push(shopHref(draft)); }
  const set = (patch: Partial<ShopParams>) => setDraft((d) => ({ ...d, ...patch }));

  // Drag the handle down to close.
  function down(e: React.PointerEvent) { (e.target as HTMLElement).setPointerCapture(e.pointerId); dragY.current = { start: e.clientY, dy: 0 }; if (sheet.current) sheet.current.style.transition = "none"; }
  function move(e: React.PointerEvent) { const d = dragY.current; if (!d || !sheet.current) return; d.dy = Math.max(0, e.clientY - d.start); sheet.current.style.transform = `translateY(${d.dy}px)`; }
  function up() {
    const d = dragY.current; dragY.current = null;
    if (!sheet.current) return;
    sheet.current.style.transition = "";
    sheet.current.style.transform = "";
    if (d && d.dy > 110) close();
  }

  const chip = (on: boolean) => `inline-flex min-h-11 items-center rounded-full px-4 text-sm font-bold transition active:scale-95 ${on ? "bg-ink text-white" : "bg-paper text-ink hover:bg-line"}`;

  return (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}
        className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full bg-ink px-4 text-sm font-bold text-white transition active:scale-95">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /><circle cx="16" cy="7" r="2.2" fill="none" stroke="currentColor" strokeWidth="2.2" /><circle cx="10" cy="17" r="2.2" fill="none" stroke="currentColor" strokeWidth="2.2" /></svg>
        Filter{activeCount ? <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-volt px-1 text-xs font-extrabold text-ink">{activeCount}</span> : null}
      </button>

      {mounted ? createPortal(
      <div className={`fixed inset-0 z-50 ${open ? "" : "pointer-events-none"}`} inert={!open}>
        <div onClick={close} className={`absolute inset-0 bg-ink/50 backdrop-blur-[2px] transition-opacity duration-300 ${open ? "opacity-100" : "opacity-0"}`} />
        <div ref={sheet} role="dialog" aria-modal="true" aria-labelledby="filter-title"
          className={`sheet absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col rounded-t-[28px] bg-white text-ink shadow-[0_-20px_50px_-20px_rgba(21,19,61,0.5)] md:inset-x-auto md:bottom-auto md:right-6 md:top-6 md:max-h-[calc(100dvh-3rem)] md:w-[26rem] md:rounded-[28px] ${open ? "sheet-open" : ""}`}>
          <div onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} className="flex cursor-grab touch-none justify-center pb-1 pt-3 md:hidden">
            <span className="h-1.5 w-12 rounded-full bg-line" />
          </div>
          <div className="flex items-center justify-between px-5 pb-2 pt-1 md:pt-5">
            <h2 id="filter-title" className="type-wide text-[1.5rem]">Filter</h2>
            <button type="button" onClick={close} aria-label="Close filters" className="flex h-11 w-11 items-center justify-center rounded-full bg-paper">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
            </button>
          </div>

          <div className="flex-1 space-y-7 overflow-y-auto overscroll-contain px-5 pb-6 pt-2">
            <fieldset>
              <legend className="mb-3 text-sm font-extrabold">Sort by</legend>
              <div className="flex flex-wrap gap-2">
                {SORTS.map((s) => (
                  <button key={s.value} type="button" aria-pressed={draft.sort === s.value} onClick={() => set({ sort: s.value })} className={chip(draft.sort === s.value)}>{s.label}</button>
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend className="mb-3 text-sm font-extrabold">Price</legend>
              <div className="flex flex-wrap gap-2">
                {PRICE_PRESETS.map((p) => {
                  const on = (draft.min ?? undefined) === (p.min ?? undefined) && (draft.max ?? undefined) === (p.max ?? undefined);
                  return <button key={p.label} type="button" aria-pressed={on} onClick={() => set(on ? { min: undefined, max: undefined } : { min: p.min, max: p.max })} className={chip(on)}>{p.label}</button>;
                })}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="text-xs font-bold text-ink/70">Min $
                  <input inputMode="decimal" value={draft.min ?? ""} onChange={(e) => set({ min: /^\d{0,6}(\.\d{0,2})?$/.test(e.target.value) ? e.target.value || undefined : draft.min })}
                    placeholder="0" className="mt-1 h-11 w-full rounded-xl border-2 border-line px-3 text-base font-semibold text-ink focus:border-cobalt focus:outline-none" />
                </label>
                <label className="text-xs font-bold text-ink/70">Max $
                  <input inputMode="decimal" value={draft.max ?? ""} onChange={(e) => set({ max: /^\d{0,6}(\.\d{0,2})?$/.test(e.target.value) ? e.target.value || undefined : draft.max })}
                    placeholder="Any" className="mt-1 h-11 w-full rounded-xl border-2 border-line px-3 text-base font-semibold text-ink focus:border-cobalt focus:outline-none" />
                </label>
              </div>
            </fieldset>

            <fieldset>
              <legend className="mb-3 text-sm font-extrabold">Department</legend>
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={!draft.category} onClick={() => set({ category: undefined })} className={chip(!draft.category)}>Everything</button>
                {departments.map((d) => (
                  <button key={d.slug} type="button" aria-pressed={draft.category === d.slug} onClick={() => set({ category: draft.category === d.slug ? undefined : d.slug })} className={chip(draft.category === d.slug)}>{d.name}</button>
                ))}
              </div>
            </fieldset>

            {draft.q ? (
              <div className="flex items-center justify-between rounded-2xl bg-paper px-4 py-3 text-sm">
                <span>Searching for <b>“{draft.q}”</b></span>
                <button type="button" onClick={() => set({ q: undefined })} className="min-h-11 font-bold text-cobalt underline">Remove</button>
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-3 border-t border-line px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
            <button type="button" onClick={() => setDraft({ sort: "trending" })} className="min-h-12 px-2 text-sm font-bold underline">Clear all</button>
            <button type="button" onClick={apply} disabled={count === 0}
              className="inline-flex min-h-12 flex-1 items-center justify-center rounded-full bg-cobalt px-5 font-extrabold text-white transition active:scale-[.98] disabled:bg-ink/30">
              {count === null ? "Show results" : count === 0 ? "No matches" : `Show ${count.toLocaleString("en-US")} result${count === 1 ? "" : "s"}`}
            </button>
          </div>
        </div>
      </div>, document.body) : null}
    </>
  );
}
