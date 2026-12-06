import { brand } from "@/config/brand";

// Policy pages for the footer. Facts here must match what the store actually does (checked against the code).
// Anything that needs legal wording is marked counsel: true and shown with a "To be reviewed by counsel" tag.

export interface PolicySection { heading: string; paragraphs: string[]; counsel: boolean }
export interface Policy { title: string; intro: string; sections: PolicySection[] }

export const POLICY_SLUGS = ["shipping", "returns", "privacy", "terms"] as const;
export type PolicySlug = (typeof POLICY_SLUGS)[number];

export function getPolicy(slug: string): Policy | null {
  const email = brand.supportEmail;
  const policies: Record<PolicySlug, Policy> = {
    shipping: {
      title: "Shipping",
      intro: `How orders from ${brand.name} are shipped.`,
      sections: [
        { heading: "Where we ship", counsel: false, paragraphs: ["Checkout collects US shipping addresses only, so orders currently ship within the United States."] },
        { heading: "Shipping charges", counsel: true, paragraphs: [
          "Orders of $50.00 or more ship free. Other orders pay a flat $5.99 at checkout.",
          "These are current placeholder rates. They will be confirmed against carrier or supplier quotes before this page is final.",
        ] },
        { heading: "Delivery times", counsel: true, paragraphs: ["Delivery times are not set for this store yet. They depend on the supplier and the carrier, and will be stated here once confirmed."] },
        { heading: "Tracking your order", counsel: false, paragraphs: ["Enter your order number and the email you used at checkout on the Track order page. Shipment and tracking details appear once a supplier has shipped the items."] },
        { heading: "Shipping questions", counsel: false, paragraphs: [`Email ${email} with your order number.`] },
      ],
    },
    returns: {
      title: "Returns and refunds",
      intro: `What to do if you want to return an item bought from ${brand.name}.`,
      sections: [
        { heading: "Return window and conditions", counsel: true, paragraphs: ["The return window and the conditions for returns are not set for this store yet."] },
        { heading: "How to ask for a return", counsel: false, paragraphs: [`Email ${email} with your order number and the item you want to return.`] },
        { heading: "Refunds", counsel: true, paragraphs: ["The refund method and the time a refund takes are not set for this store yet."] },
      ],
    },
    privacy: {
      title: "Privacy",
      intro: `What ${brand.name} collects when you shop with us, and why.`,
      sections: [
        { heading: "What we collect", counsel: true, paragraphs: [
          "Your name and email when you create an account or check out.",
          "The shipping details and order history needed to fulfil your orders.",
          "The items in your cart and wishlist.",
        ] },
        { heading: "Payments", counsel: false, paragraphs: ["Card details are entered on the Stripe payment page. This store does not store card numbers."] },
        { heading: "Passwords", counsel: false, paragraphs: ["Account passwords are stored as salted scrypt hashes, never as plain text."] },
        { heading: "Cookies", counsel: true, paragraphs: [
          "A visitor cookie keeps your cart and wishlist between visits.",
          "A sign-in cookie keeps you signed in to your account.",
        ] },
        { heading: "Who receives your order details", counsel: true, paragraphs: ["Order and shipping details are passed to the supplier that fulfils your order."] },
        { heading: "How long we keep data, and your choices", counsel: true, paragraphs: ["How long data is kept, and how to ask for access or deletion, are not set for this store yet."] },
      ],
    },
    terms: {
      title: "Terms of sale",
      intro: `The basic terms that apply to purchases from ${brand.name}.`,
      sections: [
        { heading: "Prices and currency", counsel: false, paragraphs: ["Prices are shown in US dollars."] },
        { heading: "Orders", counsel: true, paragraphs: ["Your order is confirmed once payment is received. Order acceptance, cancellation and dispute handling are not written yet."] },
        { heading: "Coupons", counsel: false, paragraphs: ["Each coupon code has its own conditions, such as a minimum spend, an expiry date or a limit on use. A code applies only if it is valid at checkout."] },
        { heading: "Sales tax", counsel: true, paragraphs: ["Sales tax will be added where it applies, once it is configured for this store."] },
        { heading: "Questions", counsel: false, paragraphs: [`Email ${email} with any question about these terms.`] },
      ],
    },
  };
  return (POLICY_SLUGS as readonly string[]).includes(slug) ? policies[slug as PolicySlug] : null;
}
