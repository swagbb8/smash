import type { Metadata } from "next";
import { db } from "@/lib/db";
import { readVisitorId } from "@/lib/visitor";
import { SPIN_PRIZES, todaysSpin } from "@/lib/promotions/spin";
import { SpinWheel } from "@/components/SpinWheel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Daily spin", description: "One free spin a day for a real discount code." };

export default async function SpinPage() {
  const today = await todaysSpin(db, await readVisitorId()).catch(() => null);
  const initial = today ? { percent: today.percent, code: today.code, expiresAt: today.expiresAt.toISOString(), used: today.used } : null;
  return (
    <div className="space-y-6 md:space-y-10">
      <div className="max-w-2xl">
        <h1 className="type-wide text-[2.4rem] md:text-[3.4rem]">Daily spin</h1>
        <p className="mt-3 text-base text-ink/75">Spin once a day and win a discount code for your next order.</p>
      </div>
      <SpinWheel initial={initial} />
      <section aria-labelledby="odds-heading" className="max-w-xl rounded-2xl border border-line p-5 text-sm text-ink/80">
        <h2 id="odds-heading" className="font-bold text-ink">The odds</h2>
        <ul className="mt-2 space-y-1">
          {SPIN_PRIZES.map((p) => <li key={p.percent}>{p.percent}% off: {p.weight} in 100 spins</li>)}
        </ul>
        <p className="mt-3">No purchase needed to spin. One spin per person per day. Codes work once, on orders over $20, for 48 hours.</p>
      </section>
    </div>
  );
}
