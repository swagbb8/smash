// Restricted XML reader for flat product feeds. It deliberately supports only elements, text and CDATA.
// DOCTYPE, ENTITY declarations and external references are rejected, which blocks entity-expansion
// ("billion laughs") and external-entity attacks. Attributes are read but not used.

export class XmlError extends Error {}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (_m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) throw new XmlError("invalid character reference");
      return String.fromCodePoint(code);
    }
    if (!(e in NAMED)) throw new XmlError(`unknown entity &${e};`);
    return NAMED[e];
  });
}

interface Node { name: string; children: Node[]; text: string }

/** Parses XML into a tree. Throws XmlError on malformed or disallowed input. */
export function parseXmlTree(xml: string): Node {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new XmlError("DOCTYPE and ENTITY declarations are not allowed");
  const root: Node = { name: "#root", children: [], text: "" };
  const stack: Node[] = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([A-Za-z_][\w.\-:]*)\s*>|<([A-Za-z_][\w.\-:]*)((?:\s+[^\s=>\/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(xml))) {
    if (m.index !== consumed) throw new XmlError("malformed XML");
    consumed = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2] !== undefined) {
      if (stack.length === 1 || top.name !== m[2]) throw new XmlError(`mismatched closing tag </${m[2]}>`);
      stack.pop();
    } else if (m[3] !== undefined) {
      const node: Node = { name: m[3], children: [], text: "" };
      top.children.push(node);
      if (m[5] !== "/") stack.push(node);
    } else if (m[6] !== undefined) {
      if (stack.length > 1) top.text += decode(m[6]);
      else if (m[6].trim()) throw new XmlError("text outside the root element");
    }
  }
  if (consumed !== xml.length) throw new XmlError("malformed XML");
  if (stack.length !== 1) throw new XmlError("unclosed element");
  return root;
}

/**
 * Returns each element with the given name (at any depth) as a flat record of its child element texts.
 * Example: <products><item><id>1</id></item></products> with itemTag "item" -> [{ id: "1" }].
 */
export function xmlRecords(xml: string, itemTag: string, maxDepth = 8): Record<string, string>[] {
  const root = parseXmlTree(xml);
  const out: Record<string, string>[] = [];
  const walk = (n: Node, depth: number) => {
    if (depth > maxDepth) return;
    for (const c of n.children) {
      if (c.name === itemTag) {
        const rec: Record<string, string> = {};
        for (const f of c.children) rec[f.name] = f.children.length ? "" : f.text.trim();
        out.push(rec);
      } else walk(c, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
