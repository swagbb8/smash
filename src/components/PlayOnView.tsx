"use client";

import { useEffect, useRef } from "react";

/** Adds the class "play" the first time this block is mostly on screen, so a one-time animation is actually seen. */
export function PlayOnView({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { node.classList.add("play"); io.disconnect(); }
    }, { threshold: 0.6 });
    io.observe(node);
    return () => io.disconnect();
  }, []);
  return <div ref={el} className={className}>{children}</div>;
}
