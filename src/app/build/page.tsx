import type { Metadata } from "next";
import Link from "next/link";
import { money } from "@/lib/format";
import { PROJECTS } from "@/lib/build/projects";

export const metadata: Metadata = { title: "Build Mode", description: "Pick a project and a budget. SMASH fills it from the store, item by item, and you swap anything you like." };

export default function BuildPage() {
  return (
    <div className="space-y-10">
      <section className="max-w-3xl">
        <p className="text-sm font-semibold text-cobalt">Build Mode</p>
        <h1 className="type-wide mt-2 text-[2.6rem] leading-[0.95] md:text-[3.8rem]">Name the project. Set the budget. We fill the list.</h1>
        <p className="mt-4 max-w-prose text-base leading-relaxed text-ink/80">Every item is a real product in the store right now, picked to fit your budget. Swap anything, buy it all at once or a piece at a time, and send the link to anyone.</p>
      </section>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {PROJECTS.map((p) => (
          <li key={p.key}>
            <Link href={`/build/${p.key}`} className="group flex h-full min-h-40 flex-col justify-between rounded-3xl border-2 border-ink bg-white p-5 transition hover:-translate-y-0.5 hover:bg-volt focus-visible:bg-volt">
              <span>
                <span className="block text-xl font-extrabold leading-tight">{p.title}</span>
                <span className="mt-1 block text-sm text-ink/75">{p.pitch}</span>
              </span>
              <span className="mt-4 text-sm font-semibold text-ink/70">{p.slots.filter((s) => s.required).length}–{p.slots.length} items · from {money(p.minBudgetCents)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
