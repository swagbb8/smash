// Browser test: departments, product-safety fields, held/blocked items are not sellable, admin review queue,
// category mapping, recalls and overrides pages, policy template banners.
// Needs a running server with the dev seed (npx tsx scripts/seed.ts 120), which includes the sandbox compliance items.
// Run: BASE=http://localhost:3111 node e2e/compliance.mjs
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3111";
const results = [];
const check = (name, ok, detail = "") => { results.push(Boolean(ok)); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
const go = (p) => page.goto(`${BASE}${p}`, { waitUntil: "domcontentloaded", timeout: 60000 });
const body = () => page.locator("body").innerText();

try {
  // Departments
  for (const slug of ["supplements", "energy-drinks", "groceries", "clothing", "electronics", "automotive", "pet-supplies", "fitness-equipment", "home", "beauty", "toys", "tools", "office", "outdoors"]) {
    const res = await go(`/category/${slug}`);
    check(`department page /category/${slug} loads`, res?.status() === 200, String(res?.status()));
  }
  await go("/category/supplements");
  check("department page shows its description", (await page.getByTestId("department-blurb").count()) === 1);
  for (const slug of ["office", "outdoors", "fitness-equipment", "toys"]) {
    await go(`/category/${slug}`);
    check(`${slug} department has sandbox products`, (await page.locator('a[href^="/product/"]').count()) > 0);
  }

  // Header nav carries every requested department
  await go("/");
  const nav = await page.locator('nav[aria-label="Categories"]').innerText();
  check("header lists the requested departments", ["Supplements", "Energy Drinks", "Groceries", "Pets", "Office", "Outdoors"].every((n) => nav.includes(n)));

  // Supplement product page carries the required fields
  await go("/shop?q=whey");
  const wheyHref = await page.locator('a[href^="/product/"]').first().getAttribute("href");
  check("cleared supplement is searchable", !!wheyHref);
  await go(wheyHref);
  const panel = page.getByTestId("product-safety");
  check("supplement page shows product information section", (await panel.count()) === 1);
  const t = await body();
  check("supplement facts table shown", (await page.getByTestId("facts-panel").count()) === 1 && t.includes("Supplement Facts"));
  check("supplement disclaimer shown", (await page.getByTestId("supplement-disclaimer").innerText()).includes("not been evaluated by the Food and Drug Administration"));
  check("ingredients, net quantity, manufacturer, allergens shown", ["Ingredients", "Net quantity", "Manufacturer", "Contains: milk, soy"].every((s) => t.includes(s)));

  // Energy drink: caffeine statement and age notice
  await go("/shop?q=citrus+energy");
  const edHref = await page.locator('a[href^="/product/"]').first().getAttribute("href");
  await go(edHref);
  check("energy drink shows caffeine statement and age notice", (await page.getByTestId("caffeine").innerText()).includes("160 mg") && (await page.getByTestId("age-notice").innerText()).includes("18"));

  // Held, blocked and quarantined-style products are not for sale
  for (const q of ["creatine", "vape", "rifle", "lemon energy", "oddball", "joint support"]) {
    await go(`/shop?q=${encodeURIComponent(q)}`);
    check(`held or blocked item "${q}" is not in search`, (await page.locator('a[href^="/product/"]').count()) === 0);
  }

  // Policy and safety pages are marked as drafts needing counsel
  for (const slug of ["shipping", "returns", "privacy", "terms"]) {
    await go(`/policies/${slug}`);
    check(`/policies/${slug} marked draft for counsel`, (await body()).includes("to be reviewed by counsel"));
  }
  await go("/product-safety");
  check("/product-safety marked draft for counsel", (await body()).includes("to be reviewed by counsel"));

  // Admin
  await go("/admin/compliance");
  check("admin compliance redirects anonymous visitors", page.url().includes("/admin/login"), page.url());
  await page.locator('input[name="password"]').fill(process.env.ADMIN_PASSWORD ?? "test-admin-pass-123");
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }).catch(() => {}), page.getByRole("button", { name: "Sign in" }).click()]);
  await go("/admin/compliance");
  let a = await body();
  check("review queue lists held and blocked sandbox items", ["Creatine Monohydrate", "Disposable Vape", "Rifle Scope Mount", "Lemon Energy Drink"].every((s) => a.includes(s)));
  check("queue says why each is held", a.includes("Supplement Facts panel missing") && a.includes("caffeine statement") && a.includes("hard block"));

  // Fix the held creatine product through the form: add the facts rows and age review, it must clear
  const item = page.locator("li", { hasText: "Creatine Monohydrate 300 g" }).first();
  await item.locator("summary").click();
  const form = item.locator("form", { has: page.getByRole("button", { name: "Save and re-check" }) });
  await form.locator('textarea[name="facts"]').fill("Creatine monohydrate | 5 g");
  await form.locator('input[name="ageReviewed"]').check();
  await form.locator('input[name="allergensDeclared"]').check();
  await Promise.all([page.waitForURL(/msg=/, { timeout: 20000 }).catch(() => {}), form.getByRole("button", { name: "Save and re-check" }).click()]);
  a = await body();
  check("completing the data clears the hold", a.includes("now sellable"), a.slice(0, 160).replace(/\n/g, " "));
  await go("/shop?q=creatine");
  check("cleared product is now searchable", (await page.locator('a[href^="/product/"]').count()) >= 1);

  await go("/admin/compliance/categories");
  a = await body();
  check("unmapped queue shows the unknown supplier category", a.includes("Miscellaneous") && a.includes("Oddball Widget"));
  await page.locator("tr", { hasText: "Miscellaneous" }).locator("select").selectOption({ label: "Tools & Hardware" });
  await Promise.all([page.waitForURL(/msg=/, { timeout: 20000 }).catch(() => {}), page.locator("tr", { hasText: "Miscellaneous" }).getByRole("button", { name: "Map", exact: true }).click()]);
  check("mapping a category re-checks its products", (await body()).includes("re-checked"));
  await go("/shop?q=oddball");
  check("mapped product becomes sellable", (await page.locator('a[href^="/product/"]').count()) === 1);

  await go("/admin/compliance/recalls");
  a = await body();
  check("recalls page renders with run button", a.includes("Recall monitoring") && a.includes("Run recall check now"));
  await go("/admin/compliance/overrides");
  a = await body();
  check("rules page lists hard and review rules", a.includes("Hard block") && a.includes("weapons") && a.includes("Override audit trail"));
} catch (e) {
  check("compliance journey completed without exception", false, e.message);
} finally {
  check("no client-side JavaScript errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
