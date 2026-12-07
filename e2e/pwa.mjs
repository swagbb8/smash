// Lighthouse-style mobile/PWA checks that run locally with the system Chrome (no Lighthouse install needed).
// Run: BASE=http://localhost:3110 node e2e/pwa.mjs   (against `next start`: the service worker registers in production only)
import { chromium, devices } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3110";
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "allow" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(1500);

  // Document basics
  check("html lang set", !!(await page.getAttribute("html", "lang")));
  check("title present", (await page.title()).length > 0);
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  check("viewport meta is device-width and allows zoom", /width=device-width/.test(viewport ?? "") && !/user-scalable=no|maximum-scale=1(?!\d)/.test(viewport ?? ""), viewport);
  check("theme-color meta", !!(await page.locator('meta[name="theme-color"]').count()));
  check("apple-touch-icon link", !!(await page.locator('link[rel="apple-touch-icon"]').count()));
  check("manifest link", !!(await page.locator('link[rel="manifest"]').count()));
  check("no horizontal scroll at 390px", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // Manifest
  const mres = await page.request.get(`${BASE}/manifest.webmanifest`);
  const m = await mres.json().catch(() => ({}));
  check("manifest served as JSON", mres.ok() && /json/.test(mres.headers()["content-type"] ?? ""));
  check("manifest has name, start_url, standalone display", !!m.name && m.start_url === "/" && m.display === "standalone");
  const sizes = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`);
  check("manifest has 192, 512 and a maskable icon", sizes.includes("192x192:any") && sizes.includes("512x512:any") && sizes.includes("512x512:maskable"), sizes.join(","));
  for (const i of m.icons ?? []) {
    const r = await page.request.get(`${BASE}${i.src}`);
    check(`icon ${i.src} loads as image`, r.ok() && /image\/png/.test(r.headers()["content-type"] ?? ""));
  }
  const apple = await page.request.get(`${BASE}/icons/apple-touch-icon.png`);
  check("apple-touch-icon loads", apple.ok());

  // Service worker + offline fallback
  const swRes = await page.request.get(`${BASE}/sw.js`);
  check("sw.js served with no-store", swRes.ok() && /no-store|no-cache/.test(swRes.headers()["cache-control"] ?? ""));
  const reg = await page.evaluate(async () => { if (!("serviceWorker" in navigator)) return "unsupported"; const r = await navigator.serviceWorker.ready; return r.active ? r.active.state : "none"; });
  check("service worker is active", reg === "activated" || reg === "activating", reg);
  const offlinePage = await page.request.get(`${BASE}/offline.html`);
  check("offline.html exists", offlinePage.ok());
  await page.reload({ waitUntil: "domcontentloaded" });
  await ctx.setOffline(true);
  await page.goto(`${BASE}/shop`, { waitUntil: "domcontentloaded" }).catch(() => {});
  check("offline navigation shows the fallback page", (await page.locator("body").innerText()).includes("You are offline"));
  await ctx.setOffline(false);

  // Tap targets and images on the home page and the shop
  for (const path of ["/", "/shop"]) {
    await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    const small = await page.evaluate(() => [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select")]
      .filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && !el.closest(".sr-only") && (r.height < 40 || r.width < 40); })
      .map((el) => `${el.tagName}:${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 20)}`).slice(0, 6));
    check(`tap targets on ${path} are at least 40px`, small.length === 0, small.join(" | "));
    const noAlt = await page.evaluate(() => [...document.images].filter((i) => !i.hasAttribute("alt")).length);
    check(`images on ${path} have alt attributes`, noAlt === 0, String(noAlt));
    const noLabel = await page.evaluate(() => [...document.querySelectorAll("input:not([type=hidden]):not([type=submit])")].filter((i) => !i.labels?.length && !i.getAttribute("aria-label")).length);
    check(`form inputs on ${path} have labels`, noLabel === 0, String(noLabel));
  }
  check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}
console.log(failed === 0 ? "pwa checks passed" : `${failed} pwa check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
