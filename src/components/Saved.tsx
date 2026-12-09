"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";

type Ctx = { saved: Set<string>; ready: boolean; toggle: (slug: string) => Promise<void>; error: string | null };
const SavedContext = createContext<Ctx>({ saved: new Set(), ready: false, toggle: async () => {}, error: null });

export function SavedProvider({ children }: { children: React.ReactNode }) {
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/wishlist", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { slugs: [] }))
      .then((b: { slugs: string[] }) => { if (live) { setSaved(new Set(b.slugs)); setReady(true); } })
      .catch(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, []);

  const toggle = useCallback(async (slug: string) => {
    setError(null);
    const was = saved.has(slug);
    setSaved((s) => { const n = new Set(s); if (was) n.delete(slug); else n.add(slug); return n; });
    try {
      const r = await fetch("/api/wishlist", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug }) });
      const b = (await r.json().catch(() => ({}))) as { status?: string; error?: string };
      if (!r.ok) throw new Error(b.error ?? "Couldn't update your saved items. Try again.");
      setSaved((s) => { const n = new Set(s); if (b.status === "saved") n.add(slug); else n.delete(slug); return n; });
    } catch (e) {
      setSaved((s) => { const n = new Set(s); if (was) n.add(slug); else n.delete(slug); return n; });
      setError(e instanceof Error ? e.message : "Couldn't update your saved items. Try again.");
    }
  }, [saved]);

  return <SavedContext.Provider value={{ saved, ready, toggle, error }}>{children}</SavedContext.Provider>;
}

export const useSaved = () => useContext(SavedContext);

const HEART = "M12 20.5s-7.5-4.6-9.6-9.2C1 8.2 2.7 4.5 6.4 4.5c2.1 0 3.6 1.2 4.4 2.6h2.4c.8-1.4 2.3-2.6 4.4-2.6 3.7 0 5.4 3.7 4 6.8-2.1 4.6-9.6 9.2-9.6 9.2Z";

/** Heart on product photos. Sits outside the card link so it is its own button. */
export function HeartButton({ slug, title, className = "" }: { slug: string; title: string; className?: string }) {
  const { saved, toggle } = useSaved();
  const on = saved.has(slug);
  return (
    <button type="button" onClick={() => toggle(slug)} aria-pressed={on} aria-label={on ? `Remove ${title} from saved` : `Save ${title}`}
      className={`group/heart flex h-11 w-11 items-center justify-center ${className}`}>
      <span className={`flex h-9 w-9 items-center justify-center rounded-full shadow-[0_4px_12px_-6px_rgba(21,19,61,0.5)] transition ${on ? "bg-sale text-white" : "bg-white/95 text-ink group-hover/heart:text-sale"}`}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" className={on ? "heart-pop" : ""}>
          <path d={HEART} fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      </span>
    </button>
  );
}

/** Full-width save button for the product page. */
export function SaveButton({ slug, title }: { slug: string; title: string }) {
  const { saved, toggle, error } = useSaved();
  const on = saved.has(slug);
  return (
    <div>
      <button type="button" onClick={() => toggle(slug)} aria-pressed={on} aria-label={on ? `Remove ${title} from saved` : `Save ${title}`}
        className={`inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full px-5 text-sm font-bold transition ${on ? "bg-sale text-white" : "text-ink ring-2 ring-inset ring-ink/25 hover:ring-ink"}`}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" className={on ? "heart-pop" : ""}>
          <path d={HEART} fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        </svg>
        {on ? "Saved" : "Save for later"}
      </button>
      {error ? <p role="alert" className="mt-2 text-sm font-semibold text-sale">{error}</p> : null}
    </div>
  );
}

/** Count bubble on the header heart. */
export function SavedCount() {
  const { saved, ready } = useSaved();
  if (!ready || saved.size === 0) return null;
  return (
    <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-sale px-1 text-[0.7rem] font-extrabold text-white">
      {saved.size > 99 ? "99+" : saved.size}<span className="sr-only"> saved</span>
    </span>
  );
}
