"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ViewTransition, useCallback, useEffect, useRef, useState } from "react";
import { useSaved } from "@/components/Saved";
import { addToCartWithStateAction } from "@/app/actions";
import type { DeckCard, DeckMode } from "@/lib/storefront/deck";

type Verdict = "smash" | "pass" | "cart";
const PASSED_KEY = "smash:passed";
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

function readPassed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(PASSED_KEY) ?? "[]") as string[]); } catch { return new Set(); }
}
function writePassed(s: Set<string>) {
  try { localStorage.setItem(PASSED_KEY, JSON.stringify([...s].slice(-400))); } catch { /* private mode: passing still works for this visit */ }
}

/**
 * Smash or Pass: one product at a time, full screen. Drag right to smash (save), left to pass, up to add to cart.
 * The same three moves are buttons and arrow keys. Tapping the photo opens the product.
 */
export function SmashDeck({ initial, nextPage: firstNext, mode: firstMode, modes }: { initial: DeckCard[]; nextPage: number | null; mode: DeckMode; modes: { key: DeckMode; label: string }[] }) {
  const router = useRouter();
  const { saved, toggle } = useSaved();
  const [queue, setQueue] = useState<DeckCard[]>(initial);
  const [history, setHistory] = useState<{ card: DeckCard; verdict: Verdict }[]>([]);
  const [smashed, setSmashed] = useState(0);
  const [toast, setToast] = useState<{ text: string; href?: string; cta?: string } | null>(null);
  const [announce, setAnnounce] = useState("");
  const nextPage = useRef(firstNext);
  const [mode, setMode] = useState<DeckMode>(firstMode);
  const modeRef = useRef<DeckMode>(firstMode);
  const generation = useRef(0);
  const loading = useRef(false);
  const seen = useRef(new Set(initial.map((c) => c.slug)));
  const topEl = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const drag = useRef<{ x: number; y: number; t: number; dx: number; dy: number; pts: { x: number; y: number; t: number }[]; armed: Verdict | null } | null>(null);

  // Drop cards already passed on this device, or already saved.
  useEffect(() => {
    const passed = readPassed();
    setQueue((q) => q.filter((c) => !passed.has(c.slug)));
  }, []);

  const loadMore = useCallback(async () => {
    if (loading.current || nextPage.current === null) return;
    loading.current = true;
    const gen = generation.current;
    try {
      const m = modeRef.current;
      const r = await fetch(`/api/deck?page=${nextPage.current}${m === "for-you" ? "" : `&mode=${encodeURIComponent(m)}`}`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(String(r.status));
      const b = (await r.json()) as { items: DeckCard[]; next: number | null };
      if (gen !== generation.current) return; // the shopper switched decks meanwhile
      nextPage.current = b.next;
      const passed = readPassed();
      const fresh = b.items.filter((c) => !seen.current.has(c.slug) && !passed.has(c.slug));
      fresh.forEach((c) => seen.current.add(c.slug));
      setQueue((q) => [...q, ...fresh]);
    } catch {
      // Try again on the next card.
    } finally {
      if (gen === generation.current) loading.current = false;
    }
  }, []);

  function switchMode(m: DeckMode) {
    if (m === modeRef.current || busy.current) return;
    generation.current += 1;
    loading.current = false;
    modeRef.current = m;
    setMode(m);
    nextPage.current = 1;
    seen.current = new Set();
    setQueue([]);
    setProgress(0);
    try { window.history.replaceState(null, "", m === "for-you" ? "/smash" : `/smash?mode=${encodeURIComponent(m)}`); } catch { /* fine */ }
    setAnnounce(`${modes.find((x) => x.key === m)?.label ?? "New"} deck`);
  }

  useEffect(() => { if (queue.length < 6) void loadMore(); }, [queue.length, loadMore]);

  const top = queue[0];

  const setProgress = (p: number) => stage.current?.style.setProperty("--p", String(Math.min(1, Math.max(0, p))));

  function paint(dx: number, dy: number) {
    const el = topEl.current;
    if (!el) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${reduced ? 0 : dx / 16}deg)`;
    const w = el.offsetWidth || 360;
    el.style.setProperty("--smash", String(Math.max(0, Math.min(1, dx / (w * 0.28)))));
    el.style.setProperty("--pass", String(Math.max(0, Math.min(1, -dx / (w * 0.28)))));
    el.style.setProperty("--cart", String(Math.max(0, Math.min(1, -dy / 160)) * (Math.abs(dx) < 60 ? 1 : 0)));
    setProgress(Math.max(Math.abs(dx) / (w * 0.4), -dy / 200));
  }

  const commit = useCallback(async (card: DeckCard, verdict: Verdict) => {
    setQueue((q) => q.filter((c) => c.slug !== card.slug));
    setHistory((h) => [...h.slice(-19), { card, verdict }]);
    setProgress(0);
    if (verdict === "pass") {
      const s = readPassed(); s.add(card.slug); writePassed(s);
      setAnnounce(`Passed on ${card.title}`);
      return;
    }
    // Smashes and carts teach the deck what you like.
    void fetch("/api/recent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: card.slug }), keepalive: true }).catch(() => {});
    if (verdict === "smash") {
      setSmashed((n) => n + 1);
      if (!saved.has(card.slug)) void toggle(card.slug);
      setAnnounce(`Smashed ${card.title}. Saved.`);
      return;
    }
    if (!card.variantId) {
      setToast({ text: "Pick a size or colour first", href: `/product/${card.slug}`, cta: "Choose" });
      setAnnounce(`${card.title} has options. Open it to choose.`);
      return;
    }
    const fd = new FormData();
    fd.set("variantId", card.variantId);
    fd.set("quantity", "1");
    const r = await addToCartWithStateAction(null, fd);
    if (r?.status === "added") {
      setToast({ text: "Added to your cart", href: "/cart", cta: "View cart" });
      setAnnounce(`${card.title} added to your cart.`);
      router.refresh();
    } else {
      setToast({ text: "That one can't be added right now" });
    }
  }, [router, saved, toggle]);

  const fling = useCallback((verdict: Verdict) => {
    const el = topEl.current;
    const card = queue[0];
    if (!el || !card || busy.current) return;
    busy.current = true;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const w = window.innerWidth;
    const d = drag.current;
    const startY = d?.dy ?? 0;
    const to = verdict === "smash" ? `translate3d(${w * 1.2}px, ${startY - 40}px, 0) rotate(28deg)`
      : verdict === "pass" ? `translate3d(${-w * 1.2}px, ${startY - 40}px, 0) rotate(-28deg)`
      : `translate3d(0, ${-window.innerHeight}px, 0) scale(.6)`;
    el.style.setProperty(verdict === "smash" ? "--smash" : verdict === "pass" ? "--pass" : "--cart", "1");
    el.style.transition = reduced ? "opacity 160ms ease" : "transform 340ms cubic-bezier(.3,.6,.35,1), opacity 340ms ease";
    if (reduced) el.style.opacity = "0"; else el.style.transform = to;
    setProgress(1);
    try { navigator.vibrate?.(verdict === "pass" ? 8 : 16); } catch { /* not supported */ }
    window.setTimeout(() => {
      drag.current = null;
      busy.current = false;
      void commit(card, verdict);
    }, reduced ? 170 : 330);
  }, [queue, commit]);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (busy.current || e.button !== 0) return;
    const el = topEl.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    el.style.transition = "none";
    drag.current = { x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, dy: 0, pts: [{ x: e.clientX, y: e.clientY, t: performance.now() }], armed: null };
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    d.dx = e.clientX - d.x;
    d.dy = Math.min(e.clientY - d.y, 40);
    d.pts.push({ x: e.clientX, y: e.clientY, t: performance.now() });
    if (d.pts.length > 6) d.pts.shift();
    const w = topEl.current?.offsetWidth ?? 360;
    const armed: Verdict | null = d.dx > w * 0.3 ? "smash" : d.dx < -w * 0.3 ? "pass" : d.dy < -140 && Math.abs(d.dx) < 60 ? "cart" : null;
    if (armed && armed !== d.armed) { try { navigator.vibrate?.(6); } catch { /* not supported */ } }
    d.armed = armed;
    paint(d.dx, d.dy);
  }
  function onPointerUp() {
    const d = drag.current;
    const el = topEl.current;
    if (!d || !el) return;
    const first = d.pts[0];
    const last = d.pts[d.pts.length - 1];
    const dt = Math.max(1, last.t - first.t);
    const vx = (last.x - first.x) / dt;
    const vy = (last.y - first.y) / dt;
    const moved = Math.hypot(d.dx, d.dy);
    if (moved < 6 && performance.now() - d.t < 350) {
      drag.current = null;
      el.style.transform = "";
      router.push(`/product/${queue[0]?.slug}`);
      return;
    }
    const w = el.offsetWidth || 360;
    if (d.dx > w * 0.3 || (vx > 0.55 && d.dx > 30)) return fling("smash");
    if (d.dx < -w * 0.3 || (vx < -0.55 && d.dx < -30)) return fling("pass");
    if ((d.dy < -140 || (vy < -0.6 && d.dy < -50)) && Math.abs(d.dx) < 80) return fling("cart");
    // Not far enough: spring back.
    el.style.transition = "transform 520ms cubic-bezier(.2,1.5,.4,1)";
    el.style.transform = "translate3d(0,0,0) rotate(0deg)";
    el.style.setProperty("--smash", "0"); el.style.setProperty("--pass", "0"); el.style.setProperty("--cart", "0");
    setProgress(0);
    drag.current = null;
  }

  function undo() {
    const last = history[history.length - 1];
    if (!last || busy.current) return;
    setHistory((h) => h.slice(0, -1));
    if (last.verdict === "pass") { const s = readPassed(); s.delete(last.card.slug); writePassed(s); }
    if (last.verdict === "smash") setSmashed((n) => Math.max(0, n - 1));
    returning.current = last.card.slug;
    setQueue((q) => [last.card, ...q]);
    setAnnounce(`Back: ${last.card.title}`);
  }

  // Arrow keys work anywhere on the page except while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowRight") { e.preventDefault(); fling("smash"); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); fling("pass"); }
      else if (e.key === "ArrowUp") { e.preventDefault(); fling("cart"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fling]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(t);
  }, [toast]);

  // When a new card reaches the top it glides forward from the stack; an undone card flies back in from the left.
  const returning = useRef<string | null>(null);
  useEffect(() => {
    const el = topEl.current;
    if (!el) return;
    el.style.opacity = "";
    el.style.setProperty("--smash", "0"); el.style.setProperty("--pass", "0"); el.style.setProperty("--cart", "0");
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (returning.current === top?.slug && !reduced) {
      returning.current = null;
      el.style.transition = "none";
      el.style.transform = `translate3d(${-window.innerWidth}px, -40px, 0) rotate(-24deg)`;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        el.style.transition = "transform 420ms cubic-bezier(.2,1.2,.4,1)";
        el.style.transform = "";
      }));
      return;
    }
    el.style.transition = "transform 260ms cubic-bezier(.2,.8,.3,1)";
    el.style.transform = "";
  }, [top?.slug]);

  const off = (c: DeckCard) => (c.compareAtCents !== null && c.compareAtCents > c.priceCents ? Math.round((1 - c.priceCents / c.compareAtCents) * 100) : 0);

  return (
    <section aria-label="Smash or pass" className="deck-stage on-dark relative -mx-4 -mt-5 flex h-[calc(100dvh-3.75rem-4.25rem-env(safe-area-inset-bottom))] flex-col overflow-hidden bg-ink px-4 pb-4 pt-3 text-white md:mx-auto md:mt-0 md:h-[48rem] md:max-w-xl md:rounded-[36px] md:px-6 md:pb-6"
      ref={stage} style={{ ["--p" as string]: 0 }}>
      <div className="flex items-center justify-between gap-3">
        <h1 className="type-wide whitespace-nowrap text-[1.25rem] leading-none md:text-[1.7rem]">Smash <span className="font-normal text-white/60">or</span> pass</h1>
        <div className="flex items-center gap-2">
          <button type="button" onClick={undo} disabled={history.length === 0} aria-label="Undo last swipe"
            className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white transition active:scale-90 disabled:opacity-30">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 7H5V3M5.6 7.2A8 8 0 1 1 4 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <Link href="/wishlist" className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-volt px-4 text-sm font-extrabold text-ink">
            <span key={smashed} className={smashed ? "count-pop" : ""}>{saved.size}</span> smashed
          </Link>
        </div>
      </div>

      <div className="scroll-quiet -mx-4 mt-3 flex shrink-0 gap-2 overflow-x-auto px-4 md:-mx-6 md:px-6" role="group" aria-label="Pick a deck">
        {modes.map((m) => (
          <button key={m.key} type="button" onClick={() => switchMode(m.key)} aria-pressed={mode === m.key}
            className={`inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm font-bold transition active:scale-95 ${mode === m.key ? "bg-volt text-ink" : "bg-white/10 text-white hover:bg-white/20"}`}>
            {m.label}
          </button>
        ))}
      </div>

      <div className="relative mt-3 flex-1">
        {queue.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-[28px] bg-white/5 p-8 text-center">
            <p className="type-wide text-2xl">{nextPage.current === null ? "You've seen it all" : "Dealing more…"}</p>
            {nextPage.current === null ? (
              <>
                <p className="mt-2 text-sm text-white/70">New products land every day. Check your smashes or browse the shop.</p>
                <div className="mt-6 flex flex-wrap justify-center gap-3">
                  <Link href="/wishlist" className="inline-flex min-h-12 items-center rounded-full bg-volt px-6 font-extrabold text-ink">My smashes</Link>
                  <Link href="/shop" className="inline-flex min-h-12 items-center rounded-full bg-white/10 px-6 font-bold text-white">Browse the shop</Link>
                </div>
              </>
            ) : null}
          </div>
        ) : (
          queue.slice(0, 3).map((c, i) => {
            const isTop = i === 0;
            return (
              <div key={c.slug}
                ref={isTop ? topEl : undefined}
                onPointerDown={isTop ? onPointerDown : undefined}
                onPointerMove={isTop ? onPointerMove : undefined}
                onPointerUp={isTop ? onPointerUp : undefined}
                onPointerCancel={isTop ? onPointerUp : undefined}
                aria-hidden={!isTop}
                className={`deck-card absolute inset-0 select-none overflow-hidden rounded-[28px] bg-white text-ink shadow-[0_30px_60px_-30px_rgba(0,0,0,0.8)] ${isTop ? "cursor-grab touch-none active:cursor-grabbing" : "pointer-events-none"}`}
                style={{ zIndex: 10 - i, ["--i" as string]: i }}
              >
                <div className="absolute inset-0 bg-paper">
                  {isTop ? (
                    <ViewTransition name={`product-${c.slug}`} share="morph" default="none">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={c.image} alt="" draggable={false} className="h-full w-full object-cover" />
                    </ViewTransition>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.image} alt="" draggable={false} loading="lazy" className="h-full w-full object-cover" />
                  )}
                </div>
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink via-ink/80 to-transparent px-5 pb-5 pt-24 text-white">
                  {c.brand ? <p className="text-xs font-semibold text-volt">{c.brand}</p> : null}
                  <h2 className="line-clamp-2 text-[1.35rem] font-extrabold leading-tight">{c.title}</h2>
                  <p className="mt-2 flex items-baseline gap-2">
                    <span className="text-[1.6rem] font-black tracking-tight">{fmt(c.priceCents)}</span>
                    {off(c) >= 1 ? <><span className="text-sm text-white/60 line-through"><span className="sr-only">Was </span>{fmt(c.compareAtCents!)}</span><span className="rounded-full bg-volt px-2 py-0.5 text-xs font-extrabold text-ink">{off(c)}% off</span></> : null}
                    {c.rating !== null ? <span className="ml-auto text-sm text-white/80"><span aria-hidden="true" className="text-volt">★</span> {c.rating.toFixed(1)}</span> : null}
                  </p>
                </div>
                {isTop ? (
                  <>
                    <span aria-hidden="true" className="stamp stamp-smash">SMASH</span>
                    <span aria-hidden="true" className="stamp stamp-pass">PASS</span>
                    <span aria-hidden="true" className="stamp stamp-cart">IN THE CART</span>
                  </>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {top ? (
        <div className="mt-4 flex items-center justify-center gap-5">
          <button type="button" onClick={() => fling("pass")} aria-label={`Pass on ${top.title}`}
            className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-white ring-2 ring-inset ring-white/25 transition active:scale-90">
            <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" /></svg>
          </button>
          <button type="button" onClick={() => fling("cart")} aria-label={top.variantId ? `Add ${top.title} to cart` : `Choose options for ${top.title}`}
            className="flex h-14 w-14 items-center justify-center rounded-full bg-cobalt text-white transition active:scale-90">
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8Zm3 0a3 3 0 0 1 6 0" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" onClick={() => fling("smash")} aria-label={`Smash ${top.title} (save it)`}
            className="flex h-16 w-16 items-center justify-center rounded-full bg-volt text-ink shadow-[0_0_0_6px_rgba(255,220,46,0.18)] transition active:scale-90">
            <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" fill="currentColor" /></svg>
          </button>
        </div>
      ) : null}
      <p className="mt-2 text-center text-xs text-white/55">Swipe right to smash, left to pass, up for cart. Tap for details.</p>

      <p className="sr-only" aria-live="polite">{announce}</p>
      {toast ? (
        <div role="status" className="absolute inset-x-4 top-16 z-30 mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-white px-4 py-3 text-ink shadow-[0_18px_40px_-16px_rgba(0,0,0,0.7)] toast-in">
          <span className="flex-1 text-sm font-bold">{toast.text}</span>
          {toast.href ? <Link href={toast.href} className="inline-flex min-h-11 items-center rounded-full bg-ink px-4 text-sm font-extrabold text-white">{toast.cta}</Link> : null}
        </div>
      ) : null}
    </section>
  );
}
