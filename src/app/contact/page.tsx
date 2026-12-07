import { ContactForm } from "./ContactForm";

export const metadata = { title: "Contact us" };

export default function ContactPage() {
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-bold">Contact us</h1>
      <p className="text-sm text-neutral-700">Questions about an order, a return or a product? Send a message and we will reply by email. To cancel or return an order, use the <a className="underline" href="/track">order tracking page</a>.</p>
      <ContactForm />
    </div>
  );
}
