// Browser test: owner area layout (no store chrome, top bar, phone menu) and the Automation page
// (live summary, job controls, kill switch, limits, readable times), on desktop and on a 390px phone.
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3100";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "test-admin-pass-123";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const errors = [];

async function signIn(page) {
  await page.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" });
  await page.locator('input[name="password"]').fill(PASSWORD);
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }).catch(() => {}), page.getByRole("button", { name: "Sign in" }).click()]);
}
const text = (page) => page.locator("body").innerText();
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 15000 }).catch(() => {});
const row = (page, job) => page.locator(`tr[data-job="${job}"]`);

try {
  // ---------- desktop ----------
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(`${BASE}/admin/automation`, { waitUntil: "domcontentloaded" });
  check("anonymous visitor is sent to login", page.url().includes("/admin/login"), page.url());
  check("login page has no store header or footer", (await page.locator("#site-search").count()) === 0 && !(await text(page)).includes("All rights reserved"));
  const anon = await page.request.get(`${BASE}/admin/automation/status`);
  check("live status route refuses anonymous requests", anon.status() === 401, String(anon.status()));

  await signIn(page);
  await page.goto(`${BASE}/admin/automation`, { waitUntil: "networkidle" });
  let t = await text(page);
  check("admin has no store chrome (search, cart, footer)", (await page.locator("#site-search").count()) === 0 && !/Cart \(\d+\)/.test(t) && !t.includes("All rights reserved"));
  check("top bar shows store mode, kill-switch state and alert count",
    /^(SANDBOX|TEST|LIVE)$/.test((await page.getByTestId("store-mode").innerText()).trim()) && (await page.getByTestId("kill-state").count()) === 1 && /open alert/.test(await page.getByTestId("alert-count").innerText()));
  check("sidebar visible on desktop, phone menu hidden", (await page.getByTestId("admin-sidebar").isVisible()) && !(await page.getByTestId("admin-menu").isVisible()));
  check("page lists every job", ["fulfil", "sync", "discover", "watchdog", "reprice", "tracking", "retry"].every((j) => t.includes(j)));
  check("live activity and health summary shown", (await page.getByTestId("live-summary").count()) === 1 && t.includes("Orders today") && t.includes("Worker last seen") && t.includes("Database response"));
  const status = await page.request.get(`${BASE}/admin/automation/status`);
  const body = await status.text();
  check("live status route answers the owner, with no secrets in it", status.status() === 200 && body.includes('"activity"') && !/sk_(test|live)_|whsec_|SECRETS_KEY|CRON_SECRET|password/i.test(body));
  check("times are plain: no 'never' / raw ISO stamps in the job table", !/\bnever\b/i.test(await page.getByTestId("jobs-scroll").innerText()) && !/\d{4}-\d{2}-\d{2}T\d{2}/.test(await page.getByTestId("jobs-scroll").innerText()));
  check("costs, import progress and limits sections shown", t.includes("Costs") && t.includes("Import progress") && (await page.getByTestId("limits-form").count()) === 1);

  await row(page, "reprice").getByRole("button", { name: "Pause" }).click();
  await until(page, () => document.querySelector('tr[data-job="reprice"]')?.textContent?.includes("Paused"));
  check("pause shows a Paused badge", (await row(page, "reprice").innerText()).includes("Paused"));
  await row(page, "reprice").getByRole("button", { name: "Resume" }).click();
  await until(page, () => !document.querySelector('tr[data-job="reprice"] td:nth-child(2)')?.textContent?.includes("Paused"));
  check("resume clears the pause", !(await row(page, "reprice").locator("td").nth(1).innerText()).includes("Paused"));

  await row(page, "watchdog").getByRole("button", { name: "Run now" }).click();
  await until(page, () => [...document.querySelectorAll('tr[data-run="watchdog"]')].some((r) => r.textContent.includes("Succeeded")));
  check("manual run appears in history with a Succeeded badge", (await page.locator('tr[data-run="watchdog"]', { hasText: "Succeeded" }).count()) > 0);
  check("history shows local relative times", /ago\)|just now/.test(await page.getByTestId("runs-table").innerText()));

  const form = page.getByTestId("limits-form");
  await form.locator('input[name="maxOrdersPerHour"]').fill("7");
  await form.getByRole("button", { name: "Save limits" }).click();
  await until(page, () => document.body.innerText.includes("Limits saved"));
  check("limits save and report the logged change", (await text(page)).includes("change(s) logged"));
  await page.getByTestId("limits-form").locator('input[name="maxOrdersPerHour"]').fill("5");
  await page.getByTestId("limits-form").getByRole("button", { name: "Save limits" }).click();
  await until(page, () => document.body.innerText.includes("Limits saved"));

  await page.getByRole("button", { name: "Stop everything now" }).click();
  await until(page, () => document.body.innerText.includes("ALL JOBS ARE STOPPED"));
  check("kill switch engages and the top bar shows it", (await text(page)).includes("ALL JOBS ARE STOPPED") && (await page.getByTestId("kill-state").innerText()).includes("STOPPED"));
  await page.getByRole("button", { name: "Resume automation" }).click();
  await until(page, () => document.body.innerText.includes("Automation is running"));
  check("kill switch releases", (await text(page)).includes("Automation is running"));

  await page.goto(`${BASE}/admin/orders`, { waitUntil: "domcontentloaded" });
  check("other admin pages use the same layout", (await page.getByTestId("admin-topbar").count()) === 1 && (await page.locator("#site-search").count()) === 0);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  check("storefront still has its header", (await page.locator("#site-search").count()) === 1);

  // ---------- phone (390px) ----------
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(e.message));
  await m.goto(`${BASE}/admin/automation`, { waitUntil: "networkidle" });
  check("phone: sidebar collapsed into a Menu button", !(await m.getByTestId("admin-sidebar").isVisible()) && (await m.getByTestId("admin-menu").isVisible()));
  await m.getByTestId("admin-menu").locator("summary").click();
  check("phone: Menu opens the owner links", await m.getByTestId("admin-menu").getByRole("link", { name: "Orders" }).isVisible());
  const widths = await m.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
  check("phone: page does not overflow sideways", widths.page <= widths.view + 1, JSON.stringify(widths));
  const jobs = await m.getByTestId("jobs-scroll").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, ox: getComputedStyle(el).overflowX }));
  check("phone: job table scrolls horizontally inside its box", jobs.sw > jobs.cw && jobs.ox === "auto", JSON.stringify(jobs));
  check("phone: top bar visible with mode and alerts", (await m.getByTestId("store-mode").isVisible()) && (await m.getByTestId("alert-count").isVisible()));
  await m.screenshot({ path: "/tmp/e2e-automation-phone.png", fullPage: false });
  await page.screenshot({ path: "/tmp/e2e-automation-desktop.png" }).catch(() => {});
} finally {
  check("no client-side JavaScript errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
