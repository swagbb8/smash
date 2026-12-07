// Page sweep: every storefront and admin page at mobile (390x844) and desktop (1280x900).
// Checks per page and viewport: HTTP status, no console errors / page errors, no horizontal overflow,
// tap targets (hard fail under 24x24 CSS px, WCAG 2.5.8; counts under 44x44 are reported as advisory),
// every image has alt text, the page has exactly one h1.
// Remote images are answered locally with a 1x1 PNG, so the sandbox's missing internet never causes errors
// and nothing waits for "networkidle".
// Run: BASE=http://localhost:3109 ADMIN_PASSWORD=... node e2e/pages.mjs   (writes /tmp/w9-pages.json)
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3100";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "test-admin-pass-123";
const VIEWPORTS = [
  { name: "mobile", width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: "desktop", width: 1280, height: 900 },
];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const results = [];
const failures = [];
const record = (r) => { results.push(r); if (!r.ok) failures.push(r); console.log(`${r.ok ? "PASS" : "FAIL"} [${r.viewport}] ${r.path} ${r.problems.join("; ")}${r.advisory ? `  (advisory: ${r.advisory})` : ""}`); };

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });

async function newContext(vp) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, deviceScaleFactor: vp.isMobile ? 3 : 1 });
  await ctx.route((url) => !url.href.startsWith(BASE), (route) => route.request().resourceType() === "image"
    ? route.fulfill({ status: 200, contentType: "image/png", body: PNG })
    : route.abort());
  return ctx;
}

async function auditPage(page, path, vp, expect = {}) {
  const errors = [];
  const onConsole = (m) => { if (m.type() === "error") errors.push(`console: ${m.text().slice(0, 160)}`); };
  const onPageError = (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`);
  page.on("console", onConsole); page.on("pageerror", onPageError);
  const problems = [];
  let advisory = "";
  try {
    const resp = await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 30000 });
    const status = resp?.status() ?? 0;
    const okStatus = expect.status ? expect.status.includes(status) : status === 200;
    if (!okStatus) problems.push(`status ${status}`);
    await page.waitForTimeout(600); // hydration
    const m = await page.evaluate((isMobile) => {
      const de = document.documentElement;
      const overflow = Math.max(de.scrollWidth, document.body.scrollWidth) - de.clientWidth;
      const wide = overflow > 1 ? [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > de.clientWidth + 1).slice(0, 3).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)}`) : [];
      const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && !e.closest("[hidden]") && !e.closest("details:not([open]) > :not(summary)"); };
      const hardSmall = [], softSmall = [];
      let total = 0;
      for (const e of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button]')) {
        if (!vis(e)) continue;
        const s = getComputedStyle(e);
        if (e.tagName === "A" && s.display === "inline") continue; // inline text links are exempt (WCAG 2.5.8)
        { const rr = e.getBoundingClientRect(); if (rr.width <= 2 && rr.height <= 2) continue; } // sr-only skip link until focused
        if (e.tagName === "INPUT" && (e.type === "checkbox" || e.type === "radio")) { const lab = e.closest("label"); if (lab) { const r = lab.getBoundingClientRect(); if (r.width >= 24 && r.height >= 24) { total++; continue; } } }
        total++;
        const r = e.getBoundingClientRect();
        const label = `${e.tagName.toLowerCase()}:${(e.getAttribute("aria-label") || e.textContent || e.getAttribute("name") || e.getAttribute("href") || "").trim().slice(0, 24)}@${Math.round(r.width)}x${Math.round(r.height)}`;
        if (r.width < 24 || r.height < 24) hardSmall.push(label);
        else if (isMobile && (r.width < 44 || r.height < 44)) softSmall.push(label);
      }
      const imgsNoAlt = [...document.images].filter((i) => !i.hasAttribute("alt")).length;
      return { overflow, wide, hardSmall, softSmall, total, imgsNoAlt, h1: document.querySelectorAll("h1").length };
    }, !!vp.isMobile);
    if (m.overflow > 1) problems.push(`horizontal overflow ${m.overflow}px (${m.wide.join(", ")})`);
    if (m.hardSmall.length) problems.push(`tap targets under 24px: ${m.hardSmall.slice(0, 4).join(", ")}${m.hardSmall.length > 4 ? ` +${m.hardSmall.length - 4}` : ""}`);
    if (m.imgsNoAlt) problems.push(`${m.imgsNoAlt} images without alt`);
    if (!expect.noH1 && m.h1 !== 1) problems.push(`${m.h1} h1 elements`);
    if (m.softSmall.length) advisory = `${m.softSmall.length}/${m.total} targets under 44px`;
    page.removeListener("console", onConsole); page.removeListener("pageerror", onPageError);
    const real = expect.status?.includes(404) ? errors.filter((e) => !/status of 404/.test(e)) : errors;
    if (real.length) problems.push(...real.slice(0, 3));
    record({ path, viewport: vp.name, ok: problems.length === 0, problems, advisory, softSmall: m.softSmall.slice(0, 6), targets: m.total });
  } catch (e) {
    page.removeListener("console", onConsole); page.removeListener("pageerror", onPageError);
    record({ path, viewport: vp.name, ok: false, problems: [`exception: ${e.message.slice(0, 160)}`], advisory: "" });
  }
}

for (const vp of VIEWPORTS) {
  // ---- storefront (anonymous visitor) ----
  const ctx = await newContext(vp);
  const page = await ctx.newPage();
  await page.goto(BASE + "/shop", { waitUntil: "domcontentloaded" });
  const productHref = await page.locator('a[href^="/product/"]').first().getAttribute("href");
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  const categoryHref = (await page.locator('a[href^="/category/"]').first().getAttribute("href").catch(() => null)) ?? "/category/electronics";
  const policyHref = (await page.locator('a[href^="/policies/"]').first().getAttribute("href").catch(() => null)) ?? "/policies/shipping";
  const storefront = ["/", "/shop", "/shop?q=mug", "/shop?q=zzzznothing", "/shop?sort=price-asc&min=5&max=40&page=2", productHref, categoryHref, policyHref, "/cart", "/wishlist", "/track", "/account", "/checkout/cancel", "/checkout/success"];
  for (const p of storefront) await auditPage(page, p, vp);
  await auditPage(page, "/product/does-not-exist", vp, { status: [404], noH1: true });
  await auditPage(page, "/category/does-not-exist", vp, { status: [404], noH1: true });
  await auditPage(page, "/admin", vp, { status: [200], noH1: true }); // anonymous: lands on the login form
  await auditPage(page, "/admin/login", vp);

  // cart with an item in it
  await page.goto(BASE + productHref, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /add to cart/i }).first().click();
  await page.waitForTimeout(1200);
  await auditPage(page, "/cart", { ...vp, name: `${vp.name}+item` });
  await ctx.close();

  // ---- admin (signed in) ----
  const actx = await newContext(vp);
  const apage = await actx.newPage();
  await apage.goto(BASE + "/admin/login", { waitUntil: "domcontentloaded" });
  await apage.waitForTimeout(600);
  await apage.fill('input[name="password"]', ADMIN_PASSWORD);
  await apage.locator('form:has(input[name="password"]) button').first().click();
  await apage.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  const adminPages = ["/admin", "/admin/comparison", "/admin/connections", "/admin/coupons", "/admin/finance", "/admin/orders", "/admin/products", "/admin/refunds", "/admin/reviews", "/admin/settings", "/admin/suppliers"];
  for (const p of adminPages) await auditPage(apage, p, vp, { noH1: true });
  await actx.close();
}
await browser.close();

const failed = failures.length;
const advisoryPages = results.filter((r) => r.advisory && r.viewport.startsWith("mobile"));
writeFileSync("/tmp/w9-pages.json", JSON.stringify({ base: BASE, total: results.length, failed, results }, null, 2));
console.log(`\n${results.length - failed}/${results.length} page checks passed; ${advisoryPages.length} mobile pages have targets under 44px (advisory)`);
process.exit(failed ? 1 : 0);
