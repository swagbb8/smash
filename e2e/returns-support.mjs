// Browser test: contact form, return request, cancellation request, then the owner side (inbox, returns, shipping/tax).
// Needs a running server and a seeded catalogue. Creates sandbox orders with scripts/e2e-seed-order.ts. Nothing is paid or refunded.
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE ?? "http://localhost:3100";
const results = [];
const check = (name, ok, detail = "") => { results.push(Boolean(ok)); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const seed = (status) => JSON.parse(execFileSync("npx", ["tsx", "scripts/e2e-seed-order.ts", status], { encoding: "utf8" }).trim().split("\n").pop());

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
const text = () => page.locator("body").innerText();
const settle = () => page.waitForTimeout(2500);
const until = (re, ms = 20000) => page.waitForFunction((src) => new RegExp(src).test(document.body.innerText), re.source, { timeout: ms }).then(() => true).catch(() => false);

try {
  // Contact form
  const contactEmail = `contact-${Date.now()}@example.com`;
  await page.goto(`${BASE}/contact`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator('input[name="email"]').fill(contactEmail);
  await page.locator('input[name="subject"]').fill("E2E where is my parcel");
  await page.locator('textarea[name="message"]').fill("This is an automated browser test message.");
  await Promise.all([settle(), page.getByRole("button", { name: "Send message" }).click()]);
  const sent = await text();
  check("contact form confirms with a TCK reference", /TCK-\d{8}-[0-9A-F]{6}/.test(sent));

  // Return request from the track page
  const delivered = seed("DELIVERED");
  await page.goto(`${BASE}/track?order=${delivered.number}`, { waitUntil: "domcontentloaded" });
  check("order number prefilled from the link, email is not", (await page.locator('input[name="number"][placeholder]').inputValue()) === delivered.number && (await page.locator('input[name="email"][placeholder]').inputValue()) === "");
  await page.locator('input[name="email"][placeholder]').fill(delivered.email);
  await Promise.all([settle(), page.getByRole("button", { name: "Find order" }).click()]);
  check("delivered order offers a return form", (await text()).includes("Request a return"));
  const returnForm = page.locator("form", { has: page.getByRole("button", { name: "Submit return request" }) });
  await returnForm.locator('input[name="item"]').first().check();
  await returnForm.locator('select[name="reason"]').selectOption("DAMAGED");
  await returnForm.getByRole("button", { name: "Submit return request" }).click();
  check("return request is accepted with an RMA number", await until(/Return RMA-\d{8}-[0-9A-F]{6} requested/));
  // React clears the form after a server action, so look the order up again with both fields.
  await page.locator('input[name="number"][placeholder]').fill(delivered.number);
  await page.locator('input[name="email"][placeholder]').fill(delivered.email);
  await page.getByRole("button", { name: "Find order", exact: true }).click({ timeout: 60000 });
  check("track page now shows the return as waiting for approval", await until(/Waiting for approval/));

  // Cancellation request
  const paid = seed("PAID");
  await page.goto(`${BASE}/track`, { waitUntil: "domcontentloaded" });
  await page.locator('input[name="number"][placeholder]').fill(paid.number);
  await page.locator('input[name="email"][placeholder]').fill(paid.email);
  await Promise.all([settle(), page.getByRole("button", { name: "Find order" }).click()]);
  check("paid order offers cancellation and no return", (await text()).includes("Cancel this order") && !(await text()).includes("Request a return"));
  await page.getByRole("button", { name: "Request cancellation" }).click();
  check("cancellation request is accepted", await until(/Your cancellation request is in/));

  // Owner side
  await page.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" });
  await page.locator('input[name="password"]').fill(process.env.ADMIN_PASSWORD ?? "test-admin-pass-123");
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }).catch(() => {}), page.getByRole("button", { name: "Sign in" }).click()]);
  await page.goto(`${BASE}/admin/support`, { waitUntil: "domcontentloaded" });
  check("support inbox lists the contact ticket", (await text()).includes("E2E where is my parcel"));
  await page.getByText("E2E where is my parcel").first().click();
  await page.waitForTimeout(1500);
  await page.locator('textarea[name="body"]').fill("Replying from the browser test.");
  await page.getByRole("button", { name: "Send reply" }).click();
  check("reply is recorded and queued for email (dev outbox until a provider is live)", await until(/queued for email/));
  await page.goto(`${BASE}/admin/returns`, { waitUntil: "domcontentloaded" });
  const admin = await text();
  check("returns page shows the RMA and the cancellation", /RMA-\d{8}/.test(admin) && admin.includes(paid.number));
  await page.getByRole("button", { name: "Approve" }).first().click();
  check("owner can approve a return", await until(/Approved: send the item back/));
  await page.goto(`${BASE}/admin/shipping-tax`, { waitUntil: "domcontentloaded" });
  const st = await text();
  check("shipping and tax settings render with all three tax modes", st.includes("Off (no tax collected)") && st.includes("Stripe Tax") && st.includes("rate table"));
  await page.goto(`${BASE}/admin/claims`, { waitUntil: "domcontentloaded" });
  check("claims page renders", (await text()).includes("Supplier claims"));
  check("no page errors", errs.length === 0, errs.join(" | "));
} catch (e) {
  check("script completed", false, String(e).slice(0, 300));
}
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
