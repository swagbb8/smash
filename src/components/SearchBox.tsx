"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

type Hit = { slug: string; title: string; image: string | null; priceCents: number };
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

/** Header search with live suggestions (photo, name, price). Enter or the button still runs a full search. */
export function SearchBox({ icon }: { icon: React.ReactNode }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLFormElement>(null);
  const listId = useId();

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits([]); setTotal(0); return; }
    const ctl = new AbortController();
    const t = window.setTimeout(async () => {
      try {
        const r = await fetch(`/api/search/suggest?q=${encodeURIComponent(term)}`, { signal: ctl.signal });
        if (!r.ok) return;
        const b = (await r.json()) as { items: Hit[]; total: number };
        setHits(b.items); setTotal(b.total); setActive(-1);
      } catch { /* typing on: ignore */ }
    }, 140);
    return () => { ctl.abort(); window.clearTimeout(t); };
  }, [q]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);

  const showList = open && q.trim().length >= 2;

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!showList || hits.length === 0) { if (e.key === "Escape") setOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % (hits.length + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a <= 0 ? hits.length : a - 1)); }
    else if (e.key === "Escape") { setOpen(false); }
    else if (e.key === "Enter" && active >= 0 && active < hits.length) { e.preventDefault(); setOpen(false); router.push(`/product/${hits[active].slug}`); }
  }

  return (
    <form ref={box} action="/shop" role="search" className="relative flex min-w-0 flex-1 md:max-w-2xl" onSubmit={() => setOpen(false)}>
      <label htmlFor="site-search" className="sr-only">Search products</label>
      <div className="flex h-11 w-full items-center rounded-full bg-paper pl-3 pr-1 ring-1 ring-transparent focus-within:bg-white focus-within:ring-2 focus-within:ring-cobalt md:h-12 md:pl-4">
        <span className="text-ink/60">{icon}</span>
        <input
          id="site-search" name="q" type="search" autoComplete="off" enterKeyHint="search" placeholder="Search anything"
          value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey}
          role="combobox" aria-expanded={showList} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
          className="h-full min-w-0 flex-1 bg-transparent px-2 text-base text-ink placeholder:text-ink/55 focus:outline-none md:px-3 md:text-sm"
        />
        <button type="submit" className="hidden h-10 shrink-0 rounded-full bg-ink px-5 text-sm font-bold text-white hover:bg-cobalt md:block">Search</button>
      </div>

      {showList ? (
        <div className="suggest-in absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-[22px] border border-line bg-white shadow-[0_24px_50px_-24px_rgba(21,19,61,0.55)] max-md:fixed max-md:left-3 max-md:right-3 max-md:top-[3.6rem]">
          {hits.length === 0 ? (
            <p className="px-4 py-4 text-sm text-ink/65">No matches yet. Try another word.</p>
          ) : (
            <ul id={listId} role="listbox" aria-label="Suggestions">
              {hits.map((h, i) => (
                <li key={h.slug} id={`${listId}-${i}`} role="option" aria-selected={active === i}>
                  <a href={`/product/${h.slug}`} onClick={(e) => { e.preventDefault(); setOpen(false); router.push(`/product/${h.slug}`); }}
                    className={`flex min-h-14 items-center gap-3 px-3 py-2 ${active === i ? "bg-paper" : "hover:bg-paper"}`}>
                    <span className="h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-paper">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {h.image ? <img src={h.image} alt="" loading="lazy" className="h-full w-full object-cover mix-blend-multiply" /> : null}
                    </span>
                    <span className="line-clamp-2 flex-1 text-sm font-semibold text-ink">{h.title}</span>
                    <span className="shrink-0 text-sm font-extrabold text-ink">{fmt(h.priceCents)}</span>
                  </a>
                </li>
              ))}
              <li id={`${listId}-${hits.length}`} role="option" aria-selected={active === hits.length}>
                <a href={`/shop?q=${encodeURIComponent(q.trim())}`} onClick={() => setOpen(false)}
                  className={`flex min-h-12 items-center justify-center border-t border-line text-sm font-extrabold text-cobalt ${active === hits.length ? "bg-paper" : "hover:bg-paper"}`}>
                  See all {total.toLocaleString("en-US")} results
                </a>
              </li>
            </ul>
          )}
        </div>
      ) : null}
    </form>
  );
}
