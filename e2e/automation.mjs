// Browser test: admin Automation page (job table, pause/resume, run now, kill switch).
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3100";
const results = [];
const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 15000 }).catch(() => {});
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

try {
  await page.goto(`${BASE}/admin/automation`, { waitUntil: "domcontentloaded" });
  check("anonymous visitor is sent to login", page.url().includes("/admin/login"), page.url());
  await page.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" });
  await page.locator('input[name="password"]').fill(process.env.ADMIN_PASSWORD ?? "test-admin-pass-123");
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }).catch(() => {}), page.getByRole("button", { name: "Sign in" }).click()]);
  await page.goto(`${BASE}/admin/automation`, { waitUntil: "networkidle" });
  let text = await page.locator("body").innerText();
  check("page lists every job", ["fulfil", "sync", "discover", "watchdog", "reprice", "tracking", "retry"].every((j) => text.includes(j)));
  check("shows kill switch and alerts sections", text.includes("Kill switch") && text.includes("Open alerts"));

  const row = page.locator("tr", { has: page.locator("td", { hasText: /^reprice$/ }) });
  await row.getByRole("button", { name: "Pause" }).click();
  await until(() => document.body.innerText.includes("PAUSED"));
  text = await page.locator("body").innerText();
  check("pause marks the job paused", /reprice\s+PAUSED/.test(text.replace(/\n/g, " ").replace(/\s+/g, " ")) || text.includes("PAUSED"));
  await page.locator("tr", { has: page.locator("td", { hasText: /^reprice$/ }) }).getByRole("button", { name: "Resume" }).click();
  await until(() => !document.body.innerText.includes("PAUSED"));
  check("resume clears the pause", !(await page.locator("body").innerText()).includes("PAUSED"));

  await page.locator("tr", { has: page.locator("td", { hasText: /^watchdog$/ }) }).getByRole("button", { name: "Run now" }).click();
  await until(() => /watchdog\s+SUCCEEDED/.test(document.body.innerText.replace(/\s+/g, " ")));
  text = await page.locator("body").innerText();
  check("manual run appears in history", /watchdog\s+SUCCEEDED/.test(text.replace(/\s+/g, " ")), "");

  await page.getByRole("button", { name: "Stop everything now" }).click();
  await until(() => document.body.innerText.includes("ALL JOBS ARE STOPPED"));
  check("kill switch engages", (await page.locator("body").innerText()).includes("ALL JOBS ARE STOPPED"));
  await page.getByRole("button", { name: "Resume automation" }).click();
  await until(() => document.body.innerText.includes("Automation is running"));
  check("kill switch releases", (await page.locator("body").innerText()).includes("Automation is running"));
} finally {
  check("no client-side JavaScript errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
