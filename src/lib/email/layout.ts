import { brand } from "@/config/brand";
import { colourOr, contrast, esc, lighten, readableOn, safeUrl } from "./html";

export type Block =
  | { t: "p"; text: string }
  | { t: "h"; text: string }
  | { t: "list"; rows: { left: string; sub?: string; right?: string }[] }
  | { t: "kv"; rows: [string, string][] }
  | { t: "button"; label: string; url: string }
  | { t: "note"; text: string }
  | { t: "code"; text: string };

export interface Content {
  subject: string;
  /** Hidden inbox preview text. */
  preheader: string;
  heading: string;
  blocks: Block[];
}

export interface RenderContext {
  siteUrl: string;
  unsubscribeUrl?: string;
  /** Why the recipient got this message, shown in the footer. */
  reason: string;
  internal?: boolean;
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

export interface Rendered { subject: string; html: string; text: string }

/** Plain-text twin of the HTML message. Every fact in the HTML is in here too. */
export function renderText(c: Content, ctx: RenderContext): string {
  const out: string[] = [c.heading, ""];
  for (const b of c.blocks) {
    if (b.t === "p" || b.t === "note") out.push(b.text, "");
    else if (b.t === "h") out.push(b.text.toUpperCase(), "");
    else if (b.t === "code") out.push(`    ${b.text}`, "");
    else if (b.t === "kv") out.push(...b.rows.map(([k, v]) => `${k}: ${v}`), "");
    else if (b.t === "list") out.push(...b.rows.map((r) => `- ${r.left}${r.sub ? ` (${r.sub})` : ""}${r.right ? `  ${r.right}` : ""}`), "");
    else if (b.t === "button") out.push(`${b.label}: ${b.url}`, "");
  }
  out.push("--", `${brand.name}${brand.tagline ? ` - ${brand.tagline}` : ""}`, `Questions? ${brand.supportEmail}`, ctx.reason);
  if (ctx.unsubscribeUrl) out.push(`Unsubscribe from these emails: ${ctx.unsubscribeUrl}`);
  return out.join("\n");
}

/**
 * Responsive, table-based HTML that survives Gmail, Outlook and Apple Mail.
 * - Light colours are inline (the default everywhere); a prefers-color-scheme block re-colours it for dark mode.
 * - No images are loaded and no tracking pixels or tracked links exist. The logo is text unless a logo URL is configured.
 * - Semantic content: lang, title, a real h1, link text that says where it goes, 16px body text, AA contrast checked in code.
 */
export function renderHtml(c: Content, ctx: RenderContext): string {
  const primary = colourOr(brand.colors.primary, "#E11D48");
  const ink = colourOr(brand.colors.accent, "#111827");
  // The logo and links sit on a white card, so they must stay readable there: darken-by-fallback to ink if the brand colour is too pale.
  const linkLight = contrast(primary, "#FFFFFF") >= 4.5 ? primary : ink;
  const linkDark = lighten(primary, 0.45);
  const btnText = readableOn(primary);
  const muted = "#4B5563";
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

  const body = c.blocks.map((b) => {
    switch (b.t) {
      case "p": return `<p class="txt" style="margin:0 0 16px;font-size:16px;line-height:24px;color:${ink};">${esc(b.text)}</p>`;
      case "h": return `<h2 class="txt" style="margin:24px 0 8px;font-size:18px;line-height:24px;color:${ink};">${esc(b.text)}</h2>`;
      case "note": return `<p class="muted" style="margin:0 0 16px;font-size:14px;line-height:22px;color:${muted};">${esc(b.text)}</p>`;
      case "code": return `<p class="code txt" style="margin:0 0 16px;padding:12px 16px;font-family:Consolas,Menlo,monospace;font-size:18px;letter-spacing:1px;background:#F3F4F6;color:${ink};border-radius:6px;">${esc(b.text)}</p>`;
      case "kv": return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${b.rows.map(([k, v]) =>
        `<tr><td class="muted" style="padding:4px 12px 4px 0;font-size:14px;line-height:22px;color:${muted};vertical-align:top;">${esc(k)}</td><td class="txt" style="padding:4px 0;font-size:14px;line-height:22px;color:${ink};text-align:right;vertical-align:top;">${esc(v)}</td></tr>`).join("")}</table>`;
      case "list": return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-top:1px solid #E5E7EB;" class="rule">${b.rows.map((r) =>
        `<tr><td class="rule txt" style="padding:10px 12px 10px 0;font-size:15px;line-height:22px;color:${ink};border-bottom:1px solid #E5E7EB;">${esc(r.left)}${r.sub ? `<br><span class="muted" style="font-size:13px;color:${muted};">${esc(r.sub)}</span>` : ""}</td>${r.right !== undefined ? `<td class="rule txt" align="right" style="padding:10px 0;font-size:15px;line-height:22px;color:${ink};border-bottom:1px solid #E5E7EB;white-space:nowrap;vertical-align:top;">${esc(r.right)}</td>` : ""}</tr>`).join("")}</table>`;
      case "button": return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td bgcolor="${primary}" style="border-radius:6px;background:${primary};"><a href="${esc(safeUrl(b.url))}" class="btn" style="display:inline-block;padding:14px 28px;font-size:16px;font-weight:700;line-height:20px;color:${btnText};text-decoration:none;border-radius:6px;">${esc(b.label)}</a></td></tr></table>`
        + `<p class="muted" style="margin:0 0 16px;font-size:13px;line-height:20px;color:${muted};word-break:break-all;">If the button does not work, copy this link into your browser:<br><a href="${esc(safeUrl(b.url))}" class="lnk" style="color:${linkLight};">${esc(b.url)}</a></p>`;
    }
  }).join("\n");

  const logo = brand.logoUrl
    ? `<img src="${esc(safeUrl(brand.logoUrl))}" alt="${esc(brand.name)}" height="32" style="display:block;height:32px;border:0;">`
    : `<span class="logo" style="font-size:24px;font-weight:800;letter-spacing:1px;color:${linkLight};">${esc(brand.logoText)}</span>`;

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(c.subject)}</title>
<style>
  body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;}
  a{color:${linkLight};}
  @media only screen and (max-width:620px){
    .wrap{width:100%!important;}
    .pad{padding:20px 16px!important;}
    .btn{display:block!important;text-align:center!important;}
  }
  @media (prefers-color-scheme:dark){
    .page{background:#0B0F14!important;}
    .card{background:#161B22!important;}
    .txt{color:#E6EDF3!important;}
    .muted{color:#A7B1BD!important;}
    .rule{border-color:#30363D!important;}
    .code{background:#0B0F14!important;}
    .logo,.lnk,a.lnk{color:${linkDark}!important;}
    .foot a{color:${linkDark}!important;}
  }
  [data-ogsc] .txt{color:#E6EDF3!important;}
  [data-ogsb] .card{background:#161B22!important;}
</style>
</head>
<body class="page" style="margin:0;padding:0;background:#F3F4F6;font-family:${font};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;" aria-hidden="true">${esc(c.preheader)}&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" bgcolor="#F3F4F6" style="background:#F3F4F6;">
<tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;">
    <tr><td style="padding:0 0 16px 4px;">${logo}</td></tr>
    <tr><td class="card pad" bgcolor="#FFFFFF" style="background:#FFFFFF;border-radius:8px;padding:32px;border-top:4px solid ${primary};">
      <h1 class="txt" style="margin:0 0 20px;font-size:24px;line-height:30px;color:${ink};">${esc(c.heading)}</h1>
      ${body}
    </td></tr>
    <tr><td class="foot muted" style="padding:16px 4px;font-size:12px;line-height:18px;color:${muted};">
      ${esc(brand.name)}${brand.tagline ? ` &middot; ${esc(brand.tagline)}` : ""}<br>
      Questions? <a href="mailto:${esc(brand.supportEmail)}" style="color:${linkLight};">${esc(brand.supportEmail)}</a><br>
      ${esc(ctx.reason)}${ctx.unsubscribeUrl ? `<br><a href="${esc(safeUrl(ctx.unsubscribeUrl))}" style="color:${linkLight};">Unsubscribe from these emails</a>` : ""}
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;
}

export function render(c: Content, ctx: RenderContext): Rendered {
  return { subject: c.subject.replace(/[\r\n]+/g, " ").slice(0, 200), html: renderHtml(c, ctx), text: renderText(c, ctx) };
}
