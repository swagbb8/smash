import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/config/brand";

export const metadata: Metadata = { title: "Product safety and recalls" };

export default function ProductSafetyPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6">
      <h1 className="text-3xl font-bold">Product safety and recalls</h1>
      <aside className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
        <p className="font-semibold">Draft wording: to be reviewed by counsel</p>
        <p className="mt-1">This is a template for {brand.name}. Do not rely on it as final until counsel has reviewed and approved it.</p>
      </aside>
      <section className="space-y-2"><h2 className="text-lg font-bold">Food, supplements and drinks</h2>
        <p>Listings for food, supplements, energy drinks and pet food show the ingredients, allergen information, net quantity and manufacturer or importer before we offer them. A listing that is missing any of these is not shown for sale.</p></section>
      <section className="space-y-2"><h2 className="text-lg font-bold">Supplements</h2>
        <p>Supplement listings carry the standard FDA-style disclaimer. Statements about supplements have not been evaluated by the Food and Drug Administration, and supplements are not intended to diagnose, treat, cure or prevent any disease. Talk to a health professional before use.</p></section>
      <section className="space-y-2"><h2 className="text-lg font-bold">Age-restricted items</h2>
        <p>Some items, such as high-caffeine products, are marked for adults only. The minimum age appears on the product page.</p></section>
      <section className="space-y-2"><h2 className="text-lg font-bold">Recalls</h2>
        <p>We check U.S. FDA and Consumer Product Safety Commission recall notices regularly and take matching products off sale. If you bought something that is recalled, email <a className="underline" href={`mailto:${brand.supportEmail}`}>{brand.supportEmail}</a> with your order number. How refunds and replacements for recalled items work is to be confirmed by counsel.</p></section>
      <section className="space-y-2"><h2 className="text-lg font-bold">Items we do not sell</h2>
        <p>We do not sell weapons or ammunition, tobacco or vaping products, alcohol, prescription medicines, or unapproved drug ingredients.</p></section>
      <Link href="/shop" className="btn-primary">Continue shopping</Link>
    </article>
  );
}
