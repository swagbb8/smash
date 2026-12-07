"use client";

import { useEffect } from "react";

/** Tells the server this product was viewed. The route handler at /api/recent writes the sm_recent cookie. */
export function RecordProductView({ slug }: { slug: string }) {
  useEffect(() => {
    void fetch("/api/recent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug }),
      keepalive: true,
    }).catch(() => {
      // Recently viewed is a convenience; a failed write must never affect the page.
    });
  }, [slug]);
  return null;
}
