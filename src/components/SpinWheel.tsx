"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Result = { percent: number; code: string; expiresAt: string };

// Eight wedges around the wheel. The wheel only shows the prize the server already picked.
const WEDGES = [5, 10, 5, 15, 5, 10, 5, 10];
const COLORS = ["var(--cobalt)", "var(--volt)", "var(--ink)", "var(--volt)", "var(--cobalt)", "var(--volt)", "var(--ink)", "var(--volt)"];
const TEXT = ["#fff", "var(--ink)", "#fff", "var(--ink)", "#fff", "var(--ink)", "#fff", "var(--ink)"];
const STEP = 360 / WEDGES.length;

function wedgePath(i: number) {
  const a0 = ((i * STEP - 90) * Math.PI) / 180;
  const a1 = (((i + 1) * STEP - 90) * Math.PI) / 180;
  const r = 100;
  return `M0 0 L${r * Math.cos(a0)} ${r * Math.sin(a0)} A${r} ${r} 0 0 1 ${r * Math.cos(a1)} ${r * Math.sin(a1)} Z`;
}

function expiresText(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
}

export function SpinWheel({ initial }: { initial: (Result & { used?: boolean }) | null }) {
  const [result, setResult] = useState<(Result & { used?: boolean }) | null>(initial);
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result && result !== initial) panel.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [result, initial]);

  async function spin() {
    if (spinning || result) return;
    setSpinning(true);
    setMessage(null);
    try {
      const r = await fetch("/api/spin", { method: "POST", credentials: "same-origin" });
      if (r.status === 429) { setMessage("Today's spins from this network are used up. Come back tomorrow."); setSpinning(false); return; }
      if (!r.ok) throw new Error(String(r.status));
      const body = (await r.json()) as Result;
      const matches = WEDGES.map((p, i) => (p === body.percent ? i : -1)).filter((i) => i >= 0);
      const target = matches[Math.floor(Math.random() * matches.length)] ?? 0;
      // Land the middle of the winning wedge under the pointer at the top, after a few full turns.
      setRotation(360 * 6 + (360 - (target * STEP + STEP / 2)));
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      setTimeout(() => { setResult(body); setSpinning(false); }, reduced ? 0 : 4300);
    } catch {
      setMessage("The spin didn't go through. Try again in a moment.");
      setSpinning(false);
    }
  }

  async function copy() {
    if (!result) return;
    try { await navigator.clipboard.writeText(result.code); setCopied(true); } catch { setCopied(false); }
  }

  return (
    <div className="grid items-center gap-6 md:grid-cols-2 md:gap-10">
      <div className="relative mx-auto w-full max-w-[15rem] sm:max-w-[22rem]">
        <svg viewBox="-110 -118 220 228" className="w-full" aria-hidden="true">
          <g style={{ transform: `rotate(${rotation}deg)`, transition: spinning ? "transform 4.2s cubic-bezier(.15,.75,.2,1)" : "none" }} className="motion-reduce:!transition-none">
            {WEDGES.map((p, i) => {
              const mid = ((i * STEP + STEP / 2 - 90) * Math.PI) / 180;
              return (
                <g key={i}>
                  <path d={wedgePath(i)} fill={COLORS[i]} stroke="#fff" strokeWidth="2" />
                  <text x={64 * Math.cos(mid)} y={64 * Math.sin(mid)} fill={TEXT[i]} fontSize="17" fontWeight="900" textAnchor="middle" dominantBaseline="middle"
                    transform={`rotate(${i * STEP + STEP / 2} ${64 * Math.cos(mid)} ${64 * Math.sin(mid)})`} style={{ fontStretch: "125%" }}>
                    {p}%
                  </text>
                </g>
              );
            })}
            <circle r="16" fill="#fff" stroke="var(--ink)" strokeWidth="3" />
          </g>
          <path d="M-11 -112 L11 -112 L0 -92 Z" fill="var(--ink)" />
        </svg>
      </div>

      <div ref={panel} className="text-center md:text-left" aria-live="polite">
        {result ? (
          <div className="rounded-[28px] bg-paper p-6">
            <p className="text-sm font-semibold text-cobalt">{initial && result === initial ? "Your spin today" : "You won"}</p>
            <p className="type-wide mt-1 text-[3rem] leading-none">{result.percent}% off</p>
            <p className="mt-4 text-sm text-ink/75">Your code</p>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2 md:justify-start">
              <span className="rounded-xl border-2 border-dashed border-ink bg-white px-4 py-2 font-mono text-lg font-bold tracking-wider">{result.code}</span>
              <button type="button" onClick={copy} className="inline-flex min-h-11 items-center rounded-full border-2 border-ink px-4 text-sm font-bold hover:bg-ink hover:text-white">
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            {result.used ? (
              <p className="mt-4 text-sm font-semibold text-ink">You already used today&apos;s code. Spin again tomorrow.</p>
            ) : (
              <>
                <div className="mt-5 flex flex-wrap justify-center gap-3 md:justify-start">
                  <Link href={`/cart?coupon=${encodeURIComponent(result.code)}`} className="inline-flex min-h-12 items-center rounded-full bg-cobalt px-6 font-extrabold text-white hover:brightness-110">Use it in my cart</Link>
                  <Link href="/?feed=popular#feed" className="inline-flex min-h-12 items-center rounded-full px-5 font-bold text-ink ring-2 ring-inset ring-ink/30 hover:bg-white">Keep shopping</Link>
                </div>
                <p className="mt-4 text-xs text-ink/70">
                  One use, on orders over $20, until {expiresText(result.expiresAt)}. On a few low-price items the discount may be smaller so every item still ships at a fair price.
                </p>
              </>
            )}
          </div>
        ) : (
          <div>
            <p className="max-w-sm text-base text-ink/80">One free spin every day. Every spin wins a real discount code.</p>
            <button type="button" onClick={spin} disabled={spinning}
              className="mt-6 inline-flex min-h-14 items-center rounded-full bg-volt px-10 text-xl font-extrabold text-ink shadow-[0_10px_24px_-10px_rgba(21,19,61,0.6)] hover:brightness-105 disabled:opacity-70">
              {spinning ? "Spinning…" : "Spin the wheel"}
            </button>
            {message ? <p role="alert" className="mt-4 text-sm font-semibold text-sale">{message}</p> : null}
          </div>
        )}
      </div>
    </div>
  );
}
