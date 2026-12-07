"use client";

import { useState } from "react";
import { ProductImage } from "@/components/ProductImage";

/** Main image with a thumbnail row. Thumbnails are real buttons with names and pressed state. */
export function ProductGallery({ images, title }: { images: string[]; title: string }) {
  const [active, setActive] = useState(0);
  const current = images[active];
  return (
    <div className="space-y-3">
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-neutral-100">
        <ProductImage
          key={current ?? "none"}
          src={current}
          alt={images.length > 0 ? `${title}, image ${active + 1} of ${images.length}` : `${title}, no image available`}
          loading="eager"
        />
      </div>
      {images.length > 1 ? (
        <ul aria-label="Product images" className="grid grid-cols-4 gap-2 sm:grid-cols-5">
          {images.map((src, i) => (
            <li key={`${src}-${i}`}>
              <button
                type="button"
                onClick={() => setActive(i)}
                aria-label={`Show image ${i + 1} of ${images.length}`}
                aria-pressed={i === active}
                className={`block aspect-square w-full overflow-hidden rounded-lg border-2 bg-neutral-100 ${i === active ? "border-neutral-900" : "border-transparent hover:border-neutral-400"}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
