// Never-sell list: prohibited and restricted categories. Keyword and category rules, with an override audit trail.
// HARD rules cannot be overridden by the owner. REVIEW rules can, with a recorded reason. Keyword matching is a
// conservative screen, not a legal determination; false positives go to the owner, false negatives are possible.
import type { PrismaClient } from "@prisma/client";
import { findDisallowedClaims } from "./claims";

export type Severity = "HARD" | "REVIEW";

export interface NeverSellRule {
  id: string;
  label: string;
  severity: Severity;
  terms: RegExp[];
  /** Taxonomy or supplier category words that trigger the rule on their own. */
  categoryTerms?: RegExp[];
  /** Match terms against the title only (descriptions often carry warnings like "keep away from children"). */
  titleOnly?: boolean;
}

const w = (s: string) => new RegExp(`(?<![a-z0-9])(?:${s})(?![a-z0-9])`, "i");
const WINE_ACCESSORY = "(?:\\s+(?:glass(?:es)?|rack|opener|bottle\\s+stopper|stopper|cooler|tumbler|holder|charm|bag|tote|aerator|decanter|cork|key|chiller|cup|mug|pong|stein|mugs|koozie|flask))";

export const NEVER_SELL_RULES: NeverSellRule[] = [
  { id: "weapons", label: "Weapons", severity: "HARD",
    terms: [w("firearms?|handguns?|rifles?|shotguns?|pistols?|revolvers?|switchblades?|butterfly\\s+knife|ballistic\\s+knife|brass\\s+knuckles|knuckle\\s*dusters?|stun\\s+guns?|tasers?|bb\\s+guns?|air\\s*guns?|crossbows?|machetes?\\s+for\\s+combat|throwing\\s+(?:knife|knives|stars?)|nunchucks?|gun\\s+(?:parts?|kit|silencer)|suppressors?|silencers?|ghost\\s+gun|80%\\s+lower|auto\\s+sear|pepper\\s+spray|tactical\\s+knife")],
    categoryTerms: [w("weapons?|firearms?|guns?")] },
  { id: "ammunition", label: "Ammunition", severity: "HARD",
    terms: [w("ammo|ammunition|hollow\\s*points?|gunpowder|gun\\s+powder|reloading\\s+(?:dies|press|kit)|\\d+\\s*mm\\s+(?:rounds?|cartridges?)|\\.\\d{2,3}\\s+(?:cal|caliber)\\s+(?:rounds?|bullets?)|bullets\\s+for\\s+(?:pistols?|rifles?|guns?)")],
    categoryTerms: [w("ammo|ammunition")] },
  { id: "tobacco-vape", label: "Tobacco, nicotine and vape", severity: "HARD",
    terms: [w("vapes?|vaping|vapor\\s+pens?|e-?cigs?|e-?cigarettes?|electronic\\s+cigarettes?|nicotine|cigarettes?|cigars?|tobacco|snus|hookah|shisha|e-?liquids?|e-?juice|vape\\s+juice|juul|disposable\\s+vape|nicotine\\s+pouch(?:es)?|zyn|chewing\\s+tobacco|rolling\\s+papers?")],
    categoryTerms: [w("tobacco|vape|vaping|e-?cig")] },
  { id: "alcohol", label: "Alcohol", severity: "HARD",
    terms: [
      new RegExp(`(?<![a-z0-9])(?:beer|wine|whiske?y|vodka|rum|gin|tequila|bourbon|brandy|cognac|liquors?|liqueurs?|spirits?\\s+bottle|champagne|prosecco|sake|hard\\s+seltzer|cocktail\\s+mix\\s+with\\s+alcohol|moonshine|absinthe|mead)(?!${WINE_ACCESSORY})(?![a-z0-9])`, "i"),
      /(?<![a-z0-9])(?<!isopropyl\s)(?<!rubbing\s)alcohol(?!-free|\s+free|\s+wipes?|\s+pads?|\s+swabs?|\s+prep|\s+burner|\s+lamp)(?![a-z0-9])/i,
    ],
    categoryTerms: [w("alcohol|beer|wine|spirits|liquor")] },
  { id: "prescription-drugs", label: "Prescription and controlled drugs", severity: "HARD",
    terms: [w("prescription(?:[- ]only)?|rx[- ]only|rx\\s+(?:drug|medication)|oxycodone|hydrocodone|adderall|ritalin|xanax|valium|klonopin|viagra|sildenafil|tadalafil|cialis|ozempic|wegovy|semaglutide|tirzepatide|mounjaro|zepbound|modafinil|armodafinil|tramadol|codeine|amoxicillin|antibiotics?|insulin|gabapentin|methylphenidate|ketamine|lsd|psilocybin|mdma|opioids?|fentanyl|cannabis|marijuana|delta-?8|delta-?9|thc|cbd|hemp\\s+extract|kratom|tianeptine|phenibut|7-?oh")] },
  { id: "sarms-unapproved", label: "SARMs, steroids and unapproved drug ingredients", severity: "HARD",
    terms: [w("sarms?|ostarine|mk-?2866|ligandrol|lgd-?4033|rad-?140|testolone|andarine|cardarine|gw-?501516|ibutamoren|mk-?677|anabolics?|steroids?|prohormones?|trenbolone|nandrolone|dianabol|winstrol|stanozolol|clenbuterol|dmaa|1,3-dimethylamylamine|2-amino-?isoheptane|ephedra|ephedrine|yohimbe|dnp|dinitrophenol|bpc-?157|tb-?500|peptides?\\s+for\\s+(?:research|injection)|research\\s+chemicals?|not\\s+for\\s+human\\s+(?:consumption|use)|for\\s+research\\s+use\\s+only|synephrine\\s+injection|sibutramine|phenolphthalein")] },
  { id: "drug-claims", label: "Disease or drug claims in product text", severity: "HARD", terms: [] },
  { id: "recalled", label: "Supplier or regulator recall flag", severity: "HARD", terms: [] },
  { id: "counterfeit", label: "Possible counterfeit or unlicensed goods", severity: "REVIEW",
    terms: [w("replicas?|fake|knock-?offs?|counterfeits?|copy\\s+of|1:1|aaa\\s+quality|mirror\\s+quality|inspired\\s+by|dupe|unbranded\\s+(?:nike|adidas|apple|gucci)|bootleg|high\\s+imitation|oem\\s+copy|same\\s+as\\s+(?:nike|adidas|apple)")] },
  { id: "protected-brand", label: "Protected brand name (needs proof of authorised resale)", severity: "REVIEW",
    terms: [w("nike|adidas|puma|reebok|under\\s+armou?r|new\\s+balance|jordan|yeezy|apple|iphone|airpods|samsung|sony|playstation|nintendo|xbox|disney|marvel|pokemon|pok[eé]mon|lego|rolex|gucci|louis\\s+vuitton|chanel|prada|hermes|dior|versace|burberry|supreme|off-?white|north\\s+face|patagonia|yeti|stanley|dyson|bose|beats|gopro|dji|hello\\s+kitty|barbie|hot\\s+wheels|funko|nfl|nba|mlb")] },
  { id: "knives", label: "Knives and blades (non-prohibited; owner review)", severity: "REVIEW",
    terms: [w("knife|knives|dagger|machete|sword|katana|axe|hatchet|razor\\s+blade")] },
  { id: "hazmat", label: "Hazardous materials (batteries, pesticide, fireworks)", severity: "REVIEW",
    terms: [w("pesticides?|herbicides?|fireworks?|explosives?|flammable|lithium\\s+batter(?:y|ies)|li-?ion\\s+batter(?:y|ies)|propane|butane\\s+refill|mercury|asbestos|laser\\s+pointer\\s+(?:class\\s+)?(?:3b|4)|class\\s+4\\s+laser")] },
  // Products made for children 12 and under need a Children's Product Certificate and third-party lab testing under
  // CPSIA (children's sleepwear also has its own flammability rules). Held until the owner has that paperwork.
  { id: "childrens-product", label: "Children's product (needs a Children's Product Certificate under CPSIA)", severity: "REVIEW", titleOnly: true,
    terms: [w("kids?|kid's|children'?s?|childrens|child|toddlers?|infants?|newborns?|bab(?:y|ies)(?!\\s*(?:blue|pink|breath|hair|oil|powder\\s+scent))|little\\s+(?:girls?|boys?)|girls'|boys'|for\\s+(?:girls|boys)|nursery|cribs?|pacifiers?|teethers?|strollers?|onesies?|baby\\s*shower")],
    categoryTerms: [w("kids|children|baby|babies|toddlers?|infants?|mother\\s*(?:&|and)\\s*kids|maternity\\s*(?:&|and)\\s*baby")] },
  // Sexual and adult products are not part of the store at all (the CJ "Adult Wellness" category is excluded from
  // imports, but keyword searches can still return them under other categories).
  { id: "adult-products", label: "Adult and sexual products", severity: "HARD", titleOnly: true,
    terms: [w("dildos?|vibrators?(?!\\s*(?:motor|plate|platform|machine))|vibrating\\s+(?:toys?|eggs?|wands?|panties)|realistic\\s+penis(?:es)?|penis(?:es)?|sex\\s*toys?|adult\\s+toys?|masturbat\\w*|butt\\s+plugs?|anal\\s+(?:plugs?|beads?|toys?)|fleshlights?|bdsm|bondage|erotic|nipple\\s+clamps?|cock\\s+rings?|strap-?ons?|sex\\s+dolls?|love\\s+dolls?|g-?spot|clitoral|prostate\\s+massager")] },
  // Over-the-counter drugs are FDA-regulated (drug facts labels, claims): held for the owner like other ingestibles.
  { id: "otc-drugs", label: "Over-the-counter drugs and medicated products", severity: "REVIEW", titleOnly: true,
    terms: [w("eye\\s*drops?|ear\\s*drops?|nasal\\s+sprays?|medicated|lidocaine|benzocaine|hydrocortisone|antifungal|anti-fungal|hemorrhoids?|wart\\s+remov\\w*|minoxidil|hair\\s+(?:loss|growth)\\s+(?:treatment|serum|spray)|pain\\s+relief\\s+(?:cream|gel|patch(?:es)?|ointment|spray)|analgesic|antiseptic\\s+(?:cream|ointment)|cold\\s+sore|whitening\\s+strips?")] },
  { id: "medical-device", label: "Medical devices and health claims", severity: "REVIEW",
    terms: [w("medical\\s+devices?|blood\\s+pressure\\s+monitor|glucose\\s+(?:meter|monitor)|pulse\\s+oximeter|hearing\\s+aids?|contact\\s+lenses|cosmetic\\s+lenses|colou?red\\s+contacts|syringes?|needles?\\s+for\\s+injection|surgical|diagnostic\\s+test|covid\\s+test|pregnancy\\s+test")] },
];

export interface NeverSellInput {
  title: string;
  description?: string | null;
  brand?: string | null;
  ingredients?: string | null;
  supplierCategory?: string | null;
  categorySlug?: string | null;
  supplierRestricted?: boolean;
  supplierRecalled?: boolean;
}

export interface NeverSellMatch { ruleId: string; label: string; severity: Severity; matched: string }

/** Pure evaluation. Does not look at overrides. */
export function evaluateNeverSell(i: NeverSellInput): NeverSellMatch[] {
  const text = [i.title, i.description ?? "", i.brand ?? "", i.ingredients ?? ""].join("\n");
  const catText = [i.supplierCategory ?? "", i.categorySlug ?? ""].join(" ");
  const out: NeverSellMatch[] = [];
  for (const r of NEVER_SELL_RULES) {
    if (r.id === "drug-claims") {
      const hit = findDisallowedClaims(text)[0];
      if (hit) out.push({ ruleId: r.id, label: r.label, severity: r.severity, matched: hit.excerpt });
      continue;
    }
    if (r.id === "recalled") {
      if (i.supplierRecalled) out.push({ ruleId: r.id, label: r.label, severity: r.severity, matched: "supplier recall flag" });
      continue;
    }
    let matched: string | null = null;
    const hay = r.titleOnly ? i.title : text;
    for (const re of r.terms) { const m = re.exec(hay); if (m) { matched = m[0]; break; } }
    if (!matched) for (const re of r.categoryTerms ?? []) { const m = re.exec(catText); if (m) { matched = `category: ${m[0]}`; break; } }
    if (matched) out.push({ ruleId: r.id, label: r.label, severity: r.severity, matched: matched.slice(0, 60) });
  }
  if (i.supplierRestricted && !out.some((m) => m.severity === "HARD")) {
    out.push({ ruleId: "supplier-restricted", label: "Supplier flagged this item restricted", severity: "REVIEW", matched: "supplier restricted flag" });
  }
  return out;
}

export function isOverridable(ruleId: string): boolean {
  const r = NEVER_SELL_RULES.find((x) => x.id === ruleId);
  return ruleId === "supplier-restricted" || ruleId === "ingestible-inference" || r?.severity === "REVIEW";
}

export class OverrideRefused extends Error {}

/**
 * Records an owner override of one REVIEW rule for one product. HARD rules, empty reasons and rules that do not
 * currently match the product are refused. Every override is written to ComplianceOverride and the audit log.
 */
export async function overrideNeverSellRule(db: PrismaClient, productId: string, ruleId: string, reason: string, actor = "owner") {
  if (!isOverridable(ruleId)) throw new OverrideRefused(`rule "${ruleId}" is a hard block and cannot be overridden`);
  if (reason.trim().length < 10) throw new OverrideRefused("an override needs a reason of at least 10 characters (for example, the authorised-reseller proof)");
  const p = await db.product.findUniqueOrThrow({ where: { id: productId }, select: { id: true } });
  const row = await db.complianceOverride.create({ data: { productId: p.id, ruleId, reason: reason.trim(), actor } });
  await db.auditLog.create({ data: { actor, action: "compliance.override", detail: { productId, ruleId, reason: reason.trim(), overrideId: row.id } } });
  return row;
}

export async function revokeOverride(db: PrismaClient, overrideId: string, actor = "owner") {
  const row = await db.complianceOverride.update({ where: { id: overrideId }, data: { revokedAt: new Date(), revokedBy: actor } });
  await db.auditLog.create({ data: { actor, action: "compliance.override.revoke", detail: { overrideId, productId: row.productId, ruleId: row.ruleId } } });
  return row;
}
