// Manual launch check: a Stripe TEST-mode purchase on a locally running store (localhost only), using Stripe's published test card.
// Run the store locally with the saved test key, then: node e2e/_stripe-test-purchase.mjs <product-slug>
// Stripe TEST-mode purchase on the locally running store (localhost), with Stripe's published test card.
import { chromium } from "playwright-core";
const BASE = "http://localhost:3100";
const proxy = process.env.HTTPS_PROXY;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", ...(proxy ? [`--proxy-server=${proxy}`, "--proxy-bypass-list=localhost;127.0.0.1"] : [])] });
const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
const step = (s) => console.log(new Date().toISOString().slice(11, 19), s);
try {
  await page.goto(`${BASE}/product/${process.argv[2]}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /add to cart/i }).first().click();
  await page.waitForTimeout(1500);
  await page.goto(`${BASE}/cart`, { waitUntil: "domcontentloaded" });
  step("cart: " + (await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 160));
  await page.getByRole("button", { name: /checkout securely/i }).click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 45000 });
  step("on Stripe Checkout (test mode)");
  await page.waitForTimeout(5000);
  // Stripe Checkout renders its fields inside Stripe Elements iframes: find each field in whichever frame holds it.
  const find = async (sel) => { for (const f of page.frames()) { const l = f.locator(sel).first(); if (await l.count().catch(() => 0)) return l; } return null; };
  const fill = async (sel, v, required = true) => {
    const l = await find(sel);
    const ok = l ? await l.fill(v, { timeout: 6000 }).then(() => true, () => false) : false;
    console.log("fill", sel.slice(0, 40), ok ? "ok" : "MISSING");
    if (!ok && required) throw new Error("could not fill " + sel);
    return ok;
  };
  const dump = async () => { for (const f of page.frames()) { const n = await f.$$eval("input,select,button", (els) => els.map((e) => `${e.tagName}[name=${e.getAttribute("name")}][ph=${e.getAttribute("placeholder")}][aria=${e.getAttribute("aria-label")}]`).slice(0, 30)).catch(() => []); if (n.length) console.log("FRAME", f.url().slice(0, 60), n.join(" ")); } };
  await fill('input[placeholder="you@example.com"], input[name="email"], input[type="email"]', "e2e-test@example.com");
  await fill('input[placeholder="Full name"], input[name="name"]', "Test Customer");
  const manual = await find('text=/enter address manually/i'); if (manual) await manual.click().catch(() => {});
  if (!(await fill('input[name="addressLine1"], input[placeholder="Address line 1"]', "1 Main St", false))) await fill('input[placeholder="Address"]', "1 Main St");
  await page.waitForTimeout(800);
  const manual2 = await find('text=/enter address manually/i'); if (manual2) await manual2.click().catch(() => {});
  await fill('input[name="locality"], input[placeholder="City"]', "Springfield", false);
  await fill('input[name="postalCode"]', "62701", false);
  const st = await find('select[name="administrativeArea"]'); if (st) await st.selectOption("IL").catch(() => {});
  const card = await find('text="Card"'); if (card) await card.click().catch(() => {});
  await page.waitForTimeout(1500);
  await dump();
  await fill('input[name="number"], input[placeholder="1234 1234 1234 1234"]', "4242424242424242");
  await fill('input[name="expiry"], input[placeholder="MM / YY"]', "1234");
  await fill('input[name="cvc"], input[placeholder="CVC"]', "123");
  await fill('input[name="postalCode"][autocomplete*="billing"], input[placeholder="ZIP"]', "62701", false);
  // Do not opt in to Stripe Link (that would create a Link account): untick "Save my information".
  const save = await find('input[type="checkbox"][name="enableStripePass"], input[type="checkbox"][id*="enableStripePass"]');
  if (save && (await save.isChecked().catch(() => false))) await save.uncheck({ force: true }).catch(async () => { const lbl = await find('text=/Save my information/'); if (lbl) await lbl.click(); });
  else { const lbl = await find('text=/Save my information/'); if (lbl) { const box = await find('input[type="checkbox"]:near(:text("Save my information"))'); if (box && await box.isChecked().catch(() => false)) await lbl.click(); } }
  await page.waitForTimeout(800);
  await page.screenshot({ path: "/home/claude/e2e-run/before-pay.png" });
  const payBtn = page.locator('button[type="submit"]:has-text("Pay"), [data-testid="hosted-payment-submit-button"]').first();
  if (await payBtn.count()) await payBtn.click(); else { const b = await find('button[type="submit"]:has-text("Pay")'); if (!b) throw new Error("no Pay button"); await b.click(); }
  await page.waitForURL((u) => u.toString().startsWith(BASE), { timeout: 90000 });
  step("back on the store: " + page.url().replace(/session_id=[^&]+/, "session_id=…"));
  step("page says: " + (await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 200));
} catch (e) {
  step("FAILED: " + e.message.split("\n")[0]);
  await page.screenshot({ path: "/home/claude/e2e-run/fail.png" }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
