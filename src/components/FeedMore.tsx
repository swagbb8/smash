"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ProductCard } from "@/components/ProductCard";
import type { FeedCard } from "@/lib/storefront/home-feed";

/**
 * Keeps the home grid going: the next page loads by itself when the shopper nears the end (or when they tap the
 * button), until the feed runs out; then a link hands over to the full shop list.
 */
export function FeedMore({ feed, startDone, moreHref, moreLabel }: { feed: string; startDone: boolean; moreHref: string; moreLabel: string }) {
  const [items, setItems] = useState<FeedCard[]>([]);
  const [page, setPage] = useState(2);
  const [done, setDone] = useState(startDone);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const sentinel = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (loading || done) return;
    setLoading(true);
    setFailed(false);
    try {
      const r = await fetch(`/api/feed?feed=${encodeURIComponent(feed)}&page=${page}`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(String(r.status));
      const body = (await r.json()) as { items: FeedCard[]; done: boolean };
      setItems((prev) => {
        const known = new Set(prev.map((p) => p.slug));
        return [...prev, ...body.items.filter((p) => !known.has(p.slug))];
      });
      setPage((p) => p + 1);
      setDone(body.done);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [feed, page, loading, done]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || done || failed || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) void load(); }, { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [load, done, failed]);

  return (
    <>
      {items.length > 0 ? (
        <ul className="mt-7 grid grid-cols-2 gap-x-3 gap-y-7 sm:grid-cols-3 md:gap-x-5 lg:grid-cols-4 xl:grid-cols-6">
          {items.map((p) => (
            <li key={p.slug}><ProductCard p={p} morph /></li>
          ))}
        </ul>
      ) : null}
      <div ref={sentinel} className="mt-8 flex flex-col items-center gap-3" aria-live="polite">
        {!done ? (
          <button type="button" onClick={() => void load()} disabled={loading}
            className="inline-flex min-h-12 items-center rounded-full border-2 border-ink px-7 font-bold text-ink hover:bg-ink hover:text-white disabled:opacity-60">
            {loading ? "Loading more…" : failed ? "Couldn't load. Try again" : "Show more"}
          </button>
        ) : (
          <Link href={moreHref} className="inline-flex min-h-12 items-center rounded-full border-2 border-ink px-7 font-bold text-ink hover:bg-ink hover:text-white">
            {moreLabel}
          </Link>
        )}
      </div>
    </>
  );
}
