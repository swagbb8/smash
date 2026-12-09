import { formatDescription } from "./description";
import { stripClaims } from "../compliance/claims";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * What the product page shows under "About this item".
 * Lines go through the claims filter. A line that only repeats the product name is dropped, and supplier HTML is
 * never shown raw: plainFallback is only the already-filtered plain description, and only when it holds no markup.
 */
export function aboutThisItem(rawDescription: string, title: string, plainFallback: () => string | null | undefined) {
  const formatted = formatDescription(rawDescription, { title });
  const lines = formatted.paragraphs.map((p) => stripClaims(p).text.trim()).filter((l) => l && key(l) !== key(title));
  const specs = formatted.specs.map(([k, v]) => [k, stripClaims(v).text.trim()] as const).filter(([, v]) => v);
  let plain = "";
  if (!lines.length && !specs.length && formatted.paragraphs.length === 0 && formatted.specs.length === 0) {
    const f = (plainFallback() ?? "").trim();
    if (f && !/<[a-z!/]/i.test(f) && key(f) !== key(title)) plain = f;
  }
  return { lines, specs, plain };
}
