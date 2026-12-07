// Browser test for /admin/setup. Run against `next start` with a seeded DB:
//   BASE=http://localhost:3110 ADMIN_PASSWORD=... node e2e/setup-wizard.mjs
// It never activates the business and never calls Stripe or a supplier: it checks gating, saving and masking.
import { chromium } from "playwright-core";
import { PrismaClient } from "@prisma/client";

const BASE = process.env.BASE ?? "http://localhost:3110";
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const SECRET = "sk_test_E2Esecret0123456789";

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const text = () => page.locator("body").innerText();
const go = (p) => page.goto(`${BASE}${p}`, { waitUntil: "domcontentloaded", timeout: 60000 });
const submit = async (form, label) => { const before = page.url(); await Promise.all([page.waitForURL((u) => u.href !== before && /[?&](ok|err)=/.test(u.search), { timeout: 30000 }), form.getByRole("button", { name: label }).click()]); await page.waitForLoadState("domcontentloaded"); };

try {
  await go("/admin/setup");
  check("anonymous visitor is sent to login", page.url().includes("/admin/login"), page.url());
  await page.locator('input[name="password"]').fill(process.env.ADMIN_PASSWORD ?? "test-admin-pass-123");
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }).catch(() => {}), page.getByRole("button", { name: "Sign in" }).click()]);

  await go("/admin/setup");
  check("wizard shows 8 steps and a progress line", (await page.locator('nav[aria-label="Setup steps"] a').count()) === 8 && /of 8 steps done/.test(await page.getByTestId("setup-progress").innerText()));

  // Identity: validation then save
  await go("/admin/setup?step=identity");
  let form = page.locator("form", { has: page.locator('input[name="legalName"]') });
  await form.locator('input[name="legalName"]').fill("E2E Trading LLC");
  await form.locator('input[name="brandName"]').fill("E2E Shop");
  await form.locator('input[name="supportEmail"]').fill("bad@x");
  await form.locator('textarea[name="address"]').fill("1 Test Street, Wheaton IL 60187");
  await submit(form, "Save");
  check("invalid support email is rejected with a message", /valid support email/i.test(await text()));
  form = page.locator("form", { has: page.locator('input[name="legalName"]') });
  await form.locator('input[name="legalName"]').fill("E2E Trading LLC");
  await form.locator('input[name="brandName"]').fill("E2E Shop");
  await form.locator('textarea[name="address"]').fill("1 Test Street, Wheaton IL 60187");
  await form.locator('input[name="supportEmail"]').fill("owner@e2e-shop.test");
  await submit(form, "Save");
  check("identity saved", /Store identity saved/.test(await text()) && (await page.locator("input[name=legalName]").inputValue()) === "E2E Trading LLC");

  // Stripe: live key refused without confirmation; test key saved and never echoed
  await go("/admin/setup?step=stripe");
  form = page.locator("form", { has: page.locator('input[name="secretKey"]') });
  await form.locator('input[name="secretKey"]').fill("sk_live_E2Ereject0123456789");
  await submit(form, "Save (encrypted)");
  check("live key refused without the explicit confirmation", /LIVE key/.test(await text()));
  form = page.locator("form", { has: page.locator('input[name="secretKey"]') });
  await form.locator('input[name="secretKey"]').fill(SECRET);
  await form.locator('input[name="webhookSecret"]').fill("whsec_E2Esecret0123456789");
  await submit(form, "Save (encrypted)");
  const html = await page.content();
  check("Stripe details saved", /saved \(hidden\)/.test(html) && (await page.getByTestId("stripe-status").innerText()).includes("SAVED UNTESTED"));
  check("saved secrets are not present anywhere in the page", !html.includes(SECRET) && !html.includes("whsec_E2Esecret") && !page.url().includes("E2Esecret"));
  check("secret inputs are password fields and empty", (await page.locator('input[name="secretKey"]').getAttribute("type")) === "password" && (await page.locator('input[name="secretKey"]').inputValue()) === "");

  // Suppliers: signup links, planned adapter honesty
  await go("/admin/setup?step=suppliers");
  const sup = await text();
  check("supplier step lists sign-up links", (await page.locator('a[href^="https://"][target="_blank"]').count()) >= 2);
  check("planned suppliers say no adapter exists", /No adapter exists for this supplier yet/.test(sup));
  check("sandbox is not offered as a real supplier", (await page.locator('[data-supplier="mock"]').count()) === 0);

  // Launch: honest checklist and disabled activation
  await go("/admin/setup?step=launch");
  check("checklist lists items with honest statuses", (await page.locator('[data-testid="launch-checklist"] [data-item]').count()) >= 12);
  const supplierStatus = await page.locator('[data-item="supplier"]').first().getAttribute("data-status");
  check("no real supplier connected is reported as not done", supplierStatus === "todo", supplierStatus ?? "");
  check("Activate business is disabled", await page.getByTestId("activate-button").isDisabled());
  check("blockers are listed", (await page.getByTestId("activate-blockers").innerText()).includes("real supplier"));
  check("no activation is on record", (await page.getByTestId("activation-record").count()) === 0);

  // Alerts page renders
  await go("/admin/alerts");
  check("alerts page renders a summary", (await page.getByTestId("alert-summary").innerText()).length > 0);
  check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
  // Leave no test credentials behind: a stored key would be applied at the next server start and change other tests.
  const db = new PrismaClient();
  await db.integrationConfig.deleteMany({ where: { code: "stripe" } });
  await db.setupSetting.deleteMany({ where: { key: "identity" } });
  await db.$disconnect();
}
console.log(failed === 0 ? "setup wizard checks passed" : `${failed} setup wizard check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
