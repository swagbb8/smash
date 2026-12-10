"use client";

import { useState } from "react";

/** Makes a share link for your smashes, then opens the phone's share sheet (or copies the link). */
export function SharePicks() {
  const [state, setState] = useState<"idle" | "busy" | "copied" | "error">("idle");
  const [msg, setMsg] = useState("");

  async function share() {
    setState("busy");
    try {
      const r = await fetch("/api/picks", { method: "POST", credentials: "same-origin" });
      const b = (await r.json()) as { path?: string; count?: number; error?: string };
      if (!r.ok || !b.path) throw new Error(b.error ?? "Couldn't make a link. Try again.");
      const url = `${window.location.origin}${b.path}`;
      const text = `My ${b.count} smashes on SMASH`;
      if (navigator.share) {
        try { await navigator.share({ title: text, text, url }); setState("idle"); return; }
        catch (e) { if (e instanceof Error && e.name === "AbortError") { setState("idle"); return; } }
      }
      await navigator.clipboard.writeText(url);
      setState("copied"); setMsg("Link copied. Paste it anywhere.");
    } catch (e) {
      setState("error"); setMsg(e instanceof Error ? e.message : "Couldn't make a link. Try again.");
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <button type="button" onClick={share} disabled={state === "busy"}
        className="inline-flex min-h-12 items-center gap-2 rounded-full bg-volt px-6 font-extrabold text-ink transition active:scale-95 disabled:opacity-70">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12v7.5h14V12" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {state === "busy" ? "Making your link…" : "Share my smashes"}
      </button>
      {state === "copied" || state === "error" ? <p role="status" className={`text-sm font-semibold ${state === "error" ? "text-sale" : "text-ink"}`}>{msg}</p> : null}
    </div>
  );
}
