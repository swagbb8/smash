import { NextResponse, type NextRequest } from "next/server";

/**
 * Private preview gate. When PREVIEW_PASSWORD is set (a private test deploy), every page and asset asks for a
 * password with the browser's own sign-in prompt (HTTP Basic auth, any user name). Leave it unset for a public store.
 * Machine endpoints stay reachable because they have their own protection: cron (bearer CRON_SECRET), Stripe and
 * email webhooks (signatures), health checks (no data).
 */
// /brand/asset/<sha256>.<png|svg>: company artwork only, so print suppliers can fetch production files from a private preview.
const OPEN_PATHS = [/^\/brand\/asset\/[a-f0-9]{64}\.(png|svg)$/, /^\/api\/health$/, /^\/api\/ready$/, /^\/api\/cron$/, /^\/api\/stripe\/webhook$/, /^\/api\/email\/webhooks\//];

function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export function proxy(req: NextRequest) {
  const password = process.env.PREVIEW_PASSWORD;
  if (!password) return NextResponse.next();
  if (OPEN_PATHS.some((re) => re.test(req.nextUrl.pathname))) return NextResponse.next();

  const header = req.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6));
      const given = decoded.slice(decoded.indexOf(":") + 1);
      if (safeEqual(given, password)) {
        const res = NextResponse.next();
        res.headers.set("X-Robots-Tag", "noindex, nofollow");
        return res;
      }
    } catch {
      // malformed header: fall through to the prompt
    }
  }
  return new NextResponse("This SMASH preview is private.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="SMASH preview", charset="UTF-8"', "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" },
  });
}

export const config = {
  // Everything except Next's own build files; those are useless without a page and are fingerprinted.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
