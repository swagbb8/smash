// Browser test: supplier connection center shows honest statuses, docs links, owner steps, and the mapping screen renders.
// Run: BASE=http://localhost:3100 ADMIN_PASSWORD=... node e2e/suppliers.mjs
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3100";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(`${BASE}/admin/login`, { waitUntil: "domcontentloaded" });
  await page.locator('input[name="password"]').fill(process.env.ADMIN_PASSWORD ?? "test-admin-pass-123");
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }).catch(() => {}), page.getByRole("button", { name: "Sign in" }).click()]);
  await page.goto(`${BASE}/admin/connections`, { waitUntil: "domcontentloaded" });
  const text = await page.locator("body").innerText();
  for (const n of ["Printful", "Printify", "BigBuy", "Supliful", "Eprolo", "Spocket"]) check(`lists ${n}`, text.includes(n));
  for (const c of ["printful", "printify", "bigbuy", "supliful"]) {
    const st = await page.locator(`[data-testid="status-${c}"]`).innerText();
    check(`${c} is not claimed as Verified without a live test`, /Not connected|Connected-untested|Test failed/.test(st) && !/Verified/.test(st), st);
  }
  check("fixtures-only caveat shown", text.includes("recorded fixtures only"));
  check("official docs link shown", (await page.locator('a[href="https://developers.printful.com/docs/"]').count()) > 0);
  check("owner steps shown", text.includes("What you need to do"));
  check("planned suppliers say they cannot be connected", text.includes("No adapter exists for this supplier yet"));
  await page.goto(`${BASE}/admin/connections/mapping/feed`, { waitUntil: "domcontentloaded" });
  const m = await page.locator("body").innerText();
  check("mapping screen renders with fields", m.includes("Field mapping") && m.includes("Cost price") && m.includes("Save mapping"));
  const bad = await page.goto(`${BASE}/admin/connections/mapping/printful`, { waitUntil: "domcontentloaded" });
  check("mapping screen is feed-only (404 for API suppliers)", bad.status() === 404);
} catch (e) {
  check("completed without exception", false, e.message);
} finally {
  check("no client-side JavaScript errors", errors.length === 0, errors.slice(0, 2).join("|"));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
