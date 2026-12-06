"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Product image with a neutral fallback when the source fails to load (supplier URLs can 404 or be blocked).
 * The fallback is labelled, so nothing looks like a real photo when there is none.
 */
export function ProductImage({ src, alt, className = "", loading = "lazy" }: { src?: string | null; alt: string; className?: string; loading?: "lazy" | "eager" }) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);
  // The image may have failed before hydration, when onError could not fire yet.
  useEffect(() => {
    const el = ref.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, [src]);
  if (!src || failed) {
    return (
      <span role="img" aria-label={alt || "Product image unavailable"} className={`flex h-full w-full items-center justify-center bg-neutral-100 px-3 text-center text-xs font-medium text-neutral-600 ${className}`}>
        Image unavailable
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img ref={ref} src={src} alt={alt} loading={loading} onError={() => setFailed(true)} className={`h-full w-full object-cover ${className}`} />
  );
}
