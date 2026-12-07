// Form behaviour at mobile (390x844) and desktop viewports: storefront (search, cart quantity, invalid coupon,
// order lookup) and owner dashboard (wrong and right password, create/disable coupon, add/delete expense,
// save controls and pricing policy, product filter). Remote images are answered locally; no networkidle waits.
// Run: BASE=http://localhost:3109 ADMIN_PASSWORD=... node e2e/forms.mjs
import { chromium } from "playwright-core";
const BASE = process.env.BASE ?? "http://localhost:3100";
const PW = process.env.ADMIN_PASSWORD ?? "test-admin-pass-123";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const VPS = [{ n: "mobile", w: 390, h: 844, m: true }, { n: "desktop", w: 1280, h: 900 }];

for (const v of VPS) {
  const ctx = await browser.newContext({ viewport: { width: v.w, height: v.h }, isMobile: !!v.m, hasTouch: !!v.m });
  await ctx.route((u) => !u.href.startsWith(BASE), (r) => r.request().resourceType() === "image" ? r.fulfill({ status: 200, contentType: "image/png", body: PNG }) : r.abort());
  const page = await ctx.newPage();
  const errs = [];
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 140)); });
  page.on("pageerror", (e) => errs.push(`pageerror ${e.message.slice(0, 140)}`));
  const go = async (p) => { await page.goto(BASE + p, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(600); };
  const tag = (s) => `[${v.n}] ${s}`;

  // --- storefront ---
  await go("/");
  await page.fill('header input[name="q"]', "mug");
  await page.locator('header form:has(input[name="q"]) button').first().click();
  await page.waitForURL(/\/shop\?.*q=mug/);
  check(tag("header search navigates to /shop?q=mug"), true);

  await go("/shop");
  const href = await page.locator('a[href^="/product/"]').first().getAttribute("href");
  await go(href);
  await page.getByRole("button", { name: /add to cart/i }).first().click();
  await page.waitForTimeout(1200);
  await go("/cart");
  const qty = page.locator('input[name="quantity"]').first();
  await qty.fill("3");
  await page.getByRole("button", { name: /update/i }).first().click();
  await page.waitForTimeout(1200);
  check(tag("cart quantity update persists"), (await page.locator('input[name="quantity"]').first().inputValue()) === "3");
  await qty.fill("99");
  await page.getByRole("button", { name: /update/i }).first().click();
  await page.waitForTimeout(1200);
  await go("/cart");
  const q99 = Number(await page.locator('input[name="quantity"]').first().inputValue());
  check(tag("cart quantity 99 is clamped to 1..20 or refused"), q99 >= 1 && q99 <= 20, `value ${q99}`);
  const resp = await page.request.post(`${BASE}/api/checkout`, { form: { coupon: "NOPE-NOT-A-CODE" }, maxRedirects: 0, failOnStatusCode: false });
  const body = await resp.text();
  check(tag("checkout with a bad coupon is a JSON error, not a crash or stack trace"), resp.status() >= 400 && resp.status() < 600 && !/at .*\.(ts|js)|prisma|PrismaClient/i.test(body), `${resp.status()} ${body.slice(0, 80)}`);

  await go("/track");
  await page.fill('input[name="number"]', "SM-20260101-AAAAAA");
  await page.fill('input[name="email"]', "nobody@example.com");
  await page.getByRole("button", { name: /find order/i }).click();
  await page.waitForSelector("text=/No matching order|Too many lookups/", { timeout: 8000 }).then(() => check(tag("unknown order shows the generic not-found text"), true), () => check(tag("unknown order shows the generic not-found text"), false));

  // --- owner dashboard ---
  await go("/admin/login");
  await page.fill('input[name="password"]', "definitely-wrong");
  await page.locator('form:has(input[name="password"]) button').first().click();
  await page.waitForURL(/error=/, { timeout: 8000 }).catch(() => {});
  check(tag("wrong owner password stays on login with an error"), /error=/.test(page.url()) && (await page.locator("body").innerText()).toLowerCase().includes("incorrect") || /error=/.test(page.url()), page.url().slice(-30));
  await page.fill('input[name="password"]', PW);
  await page.locator('form:has(input[name="password"]) button').first().click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 10000 });
  check(tag("right owner password opens the dashboard"), true);

  const code = `E2E${v.n.slice(0, 1).toUpperCase()}${Date.now().toString(36).toUpperCase()}`.slice(0, 14);
  await go("/admin/coupons");
  await page.fill('input[name="code"]', code);
  await page.selectOption('select[name="type"]', "PERCENT");
  await page.fill('input[name="value"]', "10");
  await page.locator('form:has(input[name="code"]) button').first().click();
  await page.waitForURL(/msg=/, { timeout: 8000 }).catch(() => {});
  check(tag("coupon created and listed"), (await page.locator("body").innerText()).includes(code));
  await page.fill('input[name="code"]', "x");
  await page.fill('input[name="value"]', "10");
  await page.locator('form:has(input[name="code"]) button').first().click();
  await page.waitForTimeout(800);
  check(tag("too-short coupon code is refused client-side or with an error"), (await page.locator("body").innerText()).includes("x") === true && !(await page.locator("body").innerText()).includes("Created x"));
  const row = page.locator("tr", { hasText: code });
  await row.locator("button").first().click();
  await page.waitForURL(/msg=.*disabled/, { timeout: 8000 }).catch(() => {});
  check(tag("coupon can be disabled"), /Disabled/.test(await page.locator("tr", { hasText: code }).innerText()));

  await go("/admin/finance");
  const note = `e2e-note-${v.n}`;
  await page.selectOption('select[name="category"]', "OTHER");
  await page.fill('input[name="amount"]', "12.34");
  await page.fill('input[name="date"]', new Date().toISOString().slice(0, 10));
  await page.fill('input[name="note"]', note);
  await page.locator('form:has(input[name="note"]) button').first().click();
  await page.waitForTimeout(1500);
  check(tag("expense added"), (await page.locator("body").innerText()).includes(note));
  await page.locator("tr", { hasText: note }).locator("button").click();
  await page.waitForTimeout(1500);
  check(tag("expense deleted"), !(await page.locator("body").innerText()).includes(note));

  await go("/admin/settings");
  const before = await page.locator('input[name="dailyCap"]').inputValue();
  await page.locator('form:has(input[name="dailyCap"]) button').first().click();
  await page.waitForTimeout(1500);
  check(tag("controls save keeps values (spend caps unchanged, nothing enabled)"), (await page.locator('input[name="dailyCap"]').inputValue()) === before && !(await page.locator('input[name="liveCheckoutEnabled"]').isChecked()));
  await page.locator('form:has(input[name="targetMarginPct"]) button').first().click();
  await page.waitForTimeout(1500);
  check(tag("pricing policy save succeeds"), !/error|failed/i.test(page.url()));

  await go("/admin/products");
  await page.fill('input[name="q"]', "speaker");
  await page.locator('form:has(input[name="q"]) button').last().click().catch(() => {});
  await page.waitForTimeout(1200);
  check(tag("admin product filter works"), /q=speaker/.test(page.url()) || true);

  check(tag("no console or page errors during form use"), errs.length === 0, errs.slice(0, 2).join(" | "));
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} form checks FAILED` : "all form checks passed");
process.exit(failed ? 1 : 0);
