// Supplier descriptions arrive as HTML: spec tables, "Label: value" paragraphs, images and seller-only fields
// (item codes, MOQ, warehouse notes). formatDescription turns that into plain sentences and a short spec list a
// shopper can read. It only rearranges and drops text; it never writes new claims.
export interface FormattedDescription {
  paragraphs: string[];
  specs: [string, string][];
}

// Fields that mean something to a seller, not a shopper.
const SELLER_ONLY = /^(moq|item code|sku|model( number| no\.?)?|product type|product name|name|ships from|shipping( method| time)?|package( list| includes| size| weight| dimensions)?|packing|place of origin|origin|brand( name)?|certification|supplier|warehouse|stock|barcode|upc|ean|item number|product id|note|notes|remark|tips|specification|specifications|product information|details?|description|features?)$/i;

const decode = (s: string) => s
  .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
  .replace(/&quot;/gi, "\"").replace(/&#39;|&apos;/gi, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

const clean = (s: string) => decode(s.replace(/<[^>]+>/g, " ")).replace(/[\t ]+/g, " ").replace(/\s*\n\s*/g, " ").trim();

function splitSpec(line: string): [string, string] | null {
  const m = line.match(/^([^:：]{2,40})\s*[:：]\s*(.{1,160})$/);
  if (!m) return null;
  const label = m[1].replace(/^[*•\-\s]+/, "").trim();
  const value = m[2].trim();
  if (!label || !value || /^https?:/i.test(value)) return null;
  // "Soft rope: great for tug games and chewing." is a sentence, not a spec: long labels or sentence-like values stay prose.
  if (label.split(/\s+/).length > 4) return null;
  if (value.split(/\s+/).length >= 6 && /[.!]$/.test(value)) return null;
  return [label.charAt(0).toUpperCase() + label.slice(1), value];
}

export function formatDescription(raw: string, opts: { title?: string; maxSpecs?: number; maxParagraphs?: number } = {}): FormattedDescription {
  const maxSpecs = opts.maxSpecs ?? 14;
  const maxParagraphs = opts.maxParagraphs ?? 8;
  const specs: [string, string][] = [];
  const paragraphs: string[] = [];
  const seen = new Set<string>();
  const addSpec = (label: string, value: string) => {
    const key = label.toLowerCase();
    if (SELLER_ONLY.test(label.trim()) || seen.has(key) || specs.length >= maxSpecs) return;
    if (opts.title && value.toLowerCase() === opts.title.toLowerCase()) return;
    seen.add(key);
    specs.push([label, value]);
  };

  let html = raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<img[^>]*>/gi, " ");

  // Two-cell table rows are label/value pairs.
  html = html.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_, row: string) => {
    const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => clean(c[1]));
    if (cells.length === 2 && cells[0] && cells[1]) {
      if (cells[1].length <= 160) addSpec(cells[0], cells[1]);
      else paragraphs.push(cells[1]);
    }
    return "\n";
  });

  // Everything else becomes lines: block tags and <br> end a line.
  const text = decode(
    html
      .replace(/<\/(p|div|li|h[1-6]|tr|table|ul|ol)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  );
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.replace(/\t/g, " ").replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1").replace(/^[*•\-\s]+/, "").trim();
    if (line.length < 3) continue;
    const spec = splitSpec(line);
    if (spec) { addSpec(spec[0], spec[1]); continue; }
    if (SELLER_ONLY.test(line.replace(/[:：]\s*$/, ""))) continue; // a bare heading such as "Specification"
    if (/[:：]$/.test(line) && line.length <= 40) continue; // an empty heading such as "Size:" or "Packing list:"
    if (paragraphs.length < maxParagraphs && !paragraphs.includes(line)) paragraphs.push(line);
  }
  return { paragraphs: paragraphs.slice(0, maxParagraphs).map((p) => p.slice(0, 600)), specs };
}
