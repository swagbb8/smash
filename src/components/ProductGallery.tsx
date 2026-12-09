"use client";

import { ViewTransition, useEffect, useRef, useState } from "react";
import { ProductImage } from "@/components/ProductImage";

/**
 * Photos swipe sideways on phones (scroll snap) with dots underneath; on bigger screens thumbnails pick the photo.
 * Thumbnails and arrows are real buttons with names and pressed state.
 */
export function ProductGallery({ images, title, slug, children }: { images: string[]; title: string; slug?: string; children?: React.ReactNode }) {
  const [active, setActive] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const count = Math.max(images.length, 1);

  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const onScroll = () => setActive(Math.round(el.scrollLeft / Math.max(el.clientWidth, 1)));
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  function go(i: number) {
    const el = track.current;
    const n = (i + count) % count;
    setActive(n);
    if (!el) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: n * el.clientWidth, behavior: reduced ? "auto" : "smooth" });
  }

  return (
    <div className="space-y-3 md:sticky md:top-44 md:self-start">
      <div className="relative">
        <ViewTransition name={slug ? `product-${slug}` : undefined} share="morph" default="none">
        <div ref={track} className="scroll-quiet flex aspect-square snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-[28px] bg-paper"
          role="group" aria-roledescription="carousel" aria-label={`${title} photos`}>
          {(images.length ? images : [undefined]).map((src, i) => (
            <div key={`${src ?? "none"}-${i}`} className="relative aspect-square w-full shrink-0 snap-center" aria-hidden={i !== active}>
              <ProductImage
                src={src}
                alt={images.length > 0 ? `${title}, photo ${i + 1} of ${images.length}` : `${title}, no photo available`}
                loading={i === 0 ? "eager" : "lazy"}
                className="mix-blend-multiply"
              />
            </div>
          ))}
        </div>
        </ViewTransition>
        {children}
        {images.length > 1 ? (
          <>
            <button type="button" onClick={() => go(active - 1)} aria-label="Previous photo"
              className="absolute left-3 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-ink shadow-[0_4px_14px_-6px_rgba(21,19,61,0.5)] hover:bg-white md:flex">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <button type="button" onClick={() => go(active + 1)} aria-label="Next photo"
              className="absolute right-3 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-ink shadow-[0_4px_14px_-6px_rgba(21,19,61,0.5)] hover:bg-white md:flex">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <div className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-1.5 rounded-full bg-white/90 px-2.5 py-1.5 md:hidden" aria-hidden="true">
              {images.map((_, i) => <span key={i} className={`h-1.5 rounded-full transition-all ${i === active ? "w-4 bg-ink" : "w-1.5 bg-ink/30"}`} />)}
            </div>
            <p className="sr-only" aria-live="polite">Photo {active + 1} of {images.length}</p>
          </>
        ) : null}
      </div>
      {images.length > 1 ? (
        <ul aria-label="Choose a photo" className="hidden grid-cols-6 gap-2 md:grid">
          {images.map((src, i) => (
            <li key={`${src}-${i}`}>
              <button type="button" onClick={() => go(i)} aria-label={`Show photo ${i + 1} of ${images.length}`} aria-pressed={i === active}
                className={`block aspect-square w-full overflow-hidden rounded-xl bg-paper ring-2 ring-inset transition ${i === active ? "ring-ink" : "ring-transparent hover:ring-ink/30"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt="" loading="lazy" className="h-full w-full object-contain mix-blend-multiply" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
