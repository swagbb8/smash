// Supplier titles often carry notes meant for other sellers ("Ban The Sale Of Amazon", "Not Shipped On Weekends",
// "Prohibited From Being Sold On Wayfair...") and tricks to dodge marketplace filters ("T,oyota", "1Set Of").
// cleanProductTitle strips those so shoppers see a plain product name. It never adds words.
const NOISE: RegExp[] = [
  /\bban(?:ned)? the sale of (?:amazon|walmart|temu|tiktok|tk|wayfair|shein)\b/gi,
  /\b(?:prohibit(?:ed|ion)?|forbidden|banned)\s+(?:from\s+)?(?:being\s+)?(?:sold|selling|sales?)?\s*(?:on|of)?\s*(?:the\s+)?(?:amazon|walmart|temu|tiktok|tk|wayfair|shein)(?:\s+platform)?(?:\s+sales)?\b/gi,
  /\bprohibition of selling on the (?:amazon|walmart|temu|tiktok|wayfair|shein) platform\b/gi,
  /-{0,2}\s*prohibited from (?:being )?sold on\b.*$/gi, // runs to the end of the title (often cut off mid-word)
  /\b(?:prohibited|forbidden) platform\b[\s\-:]*.*$/gi,
  /\b(?:amazon|walmart)\s+(?:shipping|banned|sales?)\b.*?(?=,|$)/gi,
  /\b(?:walmart|amazon)\s+banned\b/gi,
  /\b(?:not|no)\s+(?:shipped|shipping|shipments?)\s+on\s+weekends?\b/gi,
  /\bnot available for weekend shipments?\b/gi,
  // Wholesale-listing filler aimed at other sellers.
  /\bcross-?border\b/gi,
  /\b(?:temu|aliexpress|shein|tiktok)\b/gi,
  /\bamazon(?=\s+(?:hot|best|explosive|popular|new)\b)/gi,
  /\b(?:hot|best|explosive|popular)[-\s](?:selling|sellers?|sale|sales|models?|items?)\b/gi,
  /\b(?:hot|explosive)(?=\s+\d)/gi,
  /\bnew european and american style\b/gi,
  /\beuropean and american(?: style)?\b/gi,
  /\bmanufacturers?\s+wholesale(?:\s+and\s+customi[sz]e)?(?:\s+(?:a\s+)?new\s+type\s+of)?\b/gi,
  /\bfactory\s+(?:direct(?:\s+sales?)?|wholesale)\b/gi,
  /^\s*recommend(?:ed)?\s+/gi,
];

export function cleanProductTitle(raw: string): string {
  let t = raw;
  for (const re of NOISE) t = t.replace(re, " ");
  t = t
    .replace(/\b([A-Z]),([a-z]{2,})\b/g, "$1$2") // "T,oyota" -> "Toyota", "S,upra" -> "Supra"
    .replace(/^1(?=[A-Z][a-z])/, "") // "1Set Of Rings" -> "Set Of Rings"
    .replace(/\b\d(?: \d)+(?=x\d)/g, (m) => m.replace(/ /g, "")) // "1 0 0x31x71cm" -> "100x31x71cm"
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/([,;:])(?:\s*[,;:])+/g, "$1")
    .replace(/(?:[\s,;:.\-–]+)$/g, "")
    .replace(/^[\s,;:.\-–]+/g, "")
    .trim();
  // Never return less than the original meaning: if cleaning left almost nothing, keep the original.
  return t.length >= 3 ? t : raw.trim();
}

/** True when a title is too thin to tell a shopper what the product is ("12", "New", "A"). */
export function isUselessTitle(title: string): boolean {
  const words = title.match(/[A-Za-z]{3,}/g) ?? [];
  return title.trim().length < 6 || words.length === 0;
}
