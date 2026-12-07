// Browser test: sign up, subscribe with consent, refuse a subscription without consent, cancel in one click.
// Needs a running server with a seeded catalogue (npx tsx scripts/seed.ts 60).
// Run: BASE=http://localhost:3103 node e2e/customer.mjs
// Nothing here checks out, pays or reaches a supplier; subscriptions are recorded only.
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3103";
const results = [];
const check = (name, ok, detail = "") => { results.push(Boolean(ok)); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text()); });

const text = async () => page.locator("body").innerText();
const settle = () => page.waitForTimeout(1500);

try {
  const email = `e2e-${Date.now()}@example.com`;

  // 1. Sign up
  await page.goto(`${BASE}/account`, { waitUntil: "domcontentloaded", timeout: 60000 });
  const signUp = page.locator("form", { has: page.getByRole("button", { name: "Create account" }) });
  await signUp.locator('input[name="name"]').fill("E2E Tester");
  await signUp.locator('input[name="email"]').fill(email);
  await signUp.locator('input[name="password"]').fill("a fine long passphrase");
  await Promise.all([settle(), signUp.getByRole("button", { name: "Create account" }).click()]);
  await page.waitForTimeout(800);
  check("sign-up signs the shopper in", (await text()).includes("Hello, E2E Tester"));

  // 2. Find a product that has a subscribe form
  await page.goto(`${BASE}/shop`, { waitUntil: "domcontentloaded", timeout: 60000 });
  const links = await page.locator('a[href^="/product/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute("href")))]);
  check("catalogue has products", links.length > 0, `${links.length} links`);
  let productPath = null;
  for (const href of links.slice(0, 8)) {
    await page.goto(`${BASE}${href}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    if ((await page.getByRole("button", { name: /^Subscribe every \d+ days$/ }).count()) > 0) { productPath = href; break; }
  }
  check("a product page offers subscribe and save", productPath !== null, productPath ?? "none found");
  if (!productPath) throw new Error("no subscribable product on the first pages of /shop");

  // 3. Viewing the product should feed Recently viewed on the homepage
  await page.waitForTimeout(800);
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  check("homepage shows Recently viewed after a product view", (await text()).includes("Recently viewed"));

  // 4. Subscription form: consent box is required and carries the exact terms
  await page.goto(`${BASE}${productPath}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  const subForm = page.locator("form", { has: page.getByRole("button", { name: /^Subscribe every \d+ days$/ }) });
  const consent = subForm.locator('input[name="consent"]');
  check("consent checkbox is required", (await consent.evaluate((el) => el.required)) === true);
  check("consent checkbox starts unticked", (await consent.isChecked()) === false);
  check("terms wording is shown beside the checkbox", (await subForm.innerText()).includes("automatic recurring order every 30 days"));

  // 5. Without consent the browser refuses to submit
  await subForm.getByRole("button", { name: /^Subscribe every/ }).click();
  await page.waitForTimeout(800);
  check("cannot subscribe without consent (browser check)", page.url().endsWith(productPath) && (await text()).indexOf("Subscription saved") === -1);

  // 6. Without consent the server also refuses, even if the browser check is bypassed
  await subForm.evaluate((form) => {
    const box = form.querySelector('input[name="consent"]');
    box.required = false;
    form.requestSubmit();
  });
  await page.waitForTimeout(1500);
  await settle();
  const refused = await text();
  check("cannot subscribe without consent (server check)", refused.includes("Subscription consent was not recorded") && !refused.includes("Subscription saved"), page.url().replace(BASE, ""));

  // 7. With consent the subscription is saved
  await page.goto(`${BASE}${productPath}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  const form2 = page.locator("form", { has: page.getByRole("button", { name: /^Subscribe every \d+ days$/ }) });
  await form2.locator('input[name="consent"]').check();
  await Promise.all([page.waitForURL(/\/account\?subscribed=1/, { timeout: 20000 }), form2.getByRole("button", { name: /^Subscribe every/ }).click()]);
  await settle();
  const saved = await text();
  check("subscription is saved after consent", saved.includes("Subscription saved") && saved.includes("Every 30 days"));
  check("account shows the subscription as active", saved.includes("Active"));
  check("renewals are said to be uncharged", saved.includes("Renewals are not charged yet"));

  // 8. Cancel in one click; the customer stays signed in
  await page.getByRole("button", { name: "Cancel subscription" }).click();
  await settle();
  await page.waitForTimeout(800);
  const cancelled = await text();
  check("cancel shows the subscription as cancelled", cancelled.includes("Cancelled") && !cancelled.includes("Cancel subscription"));
  check("still signed in after cancelling", cancelled.includes("Hello, E2E Tester"));

  check("no client-side page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (e) {
  check("script completed without an exception", false, e.message);
} finally {
  await browser.close();
}

const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} checks passed`);
process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
