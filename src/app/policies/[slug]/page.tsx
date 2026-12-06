import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { brand } from "@/config/brand";
import { getPolicy } from "@/config/policies";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const policy = getPolicy((await params).slug);
  return { title: policy ? policy.title : "Not found" };
}

export default async function PolicyPage({ params }: { params: Promise<{ slug: string }> }) {
  const policy = getPolicy((await params).slug);
  if (!policy) notFound();

  return (
    <article className="mx-auto max-w-3xl space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold">{policy.title}</h1>
        <p className="text-neutral-800">{policy.intro}</p>
      </header>

      <aside className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
        <p className="font-semibold">Draft wording: to be reviewed by counsel</p>
        <p className="mt-1">
          This is placeholder text for {brand.name}. Do not rely on it as final terms until counsel has reviewed and approved the wording.
        </p>
      </aside>

      {policy.sections.map((section) => (
        <section key={section.heading} aria-labelledby={`policy-${section.heading.replace(/\W+/g, "-").toLowerCase()}`} className="space-y-2">
          <h2 id={`policy-${section.heading.replace(/\W+/g, "-").toLowerCase()}`} className="text-lg font-bold">
            {section.heading}
            {section.counsel ? (
              <span className="ml-2 inline-block rounded bg-amber-100 px-2 py-0.5 align-middle text-xs font-semibold text-amber-950">To be reviewed by counsel</span>
            ) : null}
          </h2>
          {section.paragraphs.map((text) => (
            <p key={text} className="leading-relaxed text-neutral-800">{text}</p>
          ))}
        </section>
      ))}

      <p className="border-t border-neutral-200 pt-6 text-sm text-neutral-800">
        Questions: <a href={`mailto:${brand.supportEmail}`} className="font-semibold underline">{brand.supportEmail}</a>
      </p>
      <Link href="/shop" className="btn-primary">Continue shopping</Link>
    </article>
  );
}
