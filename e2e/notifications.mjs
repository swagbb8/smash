// Browser test: sign-up queues emails, password reset via the dev outbox link, admin outbox/preview/test send.
// Uses the DATABASE_URL env (same DB the server uses) to read the reset link out of the dev outbox.
import { chromium } from "playwright-core";
import { PrismaClient } from "@prisma/client";
const BASE = process.env.BASE ?? "http://localhost:3100";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "test-admin-pass-123";
const email = `mail${Date.now()}@example.com`;
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext();
const p = await ctx.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
const results = [];
const out = (ok, n) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}`); };
const client = new PrismaClient();
const msgs = (template) => client.$queryRawUnsafe(`SELECT * FROM "EmailMessage" WHERE "toEmail"=$1 AND template=$2 ORDER BY "createdAt"`, email, template);
const tick = async () => { await p.goto(`${BASE}/admin/email?tab=outbox`); await p.getByRole("button", { name: "Run delivery now" }).click(); await p.waitForLoadState("networkidle"); };

await p.goto(`${BASE}/admin/login`);
await p.locator('input[name="password"]').fill(ADMIN_PASSWORD);
await Promise.all([p.waitForURL((u) => !u.pathname.endsWith("/admin/login"), { timeout: 20000 }), p.getByRole("button", { name: "Sign in" }).click()]);

// customer in a second context
const cp = await (await b.newContext()).newPage();
cp.on("pageerror", (e) => errs.push(e.message));
await cp.goto(`${BASE}/account`, { waitUntil: "networkidle" });
const su = cp.locator("form", { has: cp.getByRole("button", { name: "Create account" }) });
await su.locator('input[name="email"]').fill(email);
await su.locator('input[name="password"]').fill("original long passphrase");
await su.getByRole("button", { name: "Create account" }).click();
await cp.waitForTimeout(2000);
out((await msgs("welcome")).length === 1 && (await msgs("email_verification")).length === 1, "sign-up queued welcome + verification (no inline send)");
out((await cp.locator("body").innerText()).includes("not confirmed yet"), "account shows unverified banner");

await tick();
const ver = (await msgs("email_verification"))[0];
out(ver?.status === "SENT" && ver.provider === "dev-outbox", "delivery job stored verification in the dev outbox");
const verLink = /href="([^"]*\/account\/verify\?token=[^"]+)"/.exec(ver.html)?.[1]?.replace(/&amp;/g, "&");
await cp.goto(verLink.replace(/^https?:\/\/[^/]+/, BASE));
await cp.getByRole("button", { name: "Confirm my email address" }).click();
await cp.waitForTimeout(1500);
out((await cp.locator("body").innerText()).includes("Email confirmed"), "verification link confirms the email");
await cp.goto(verLink.replace(/^https?:\/\/[^/]+/, BASE));
await cp.getByRole("button", { name: "Confirm my email address" }).click();
await cp.waitForTimeout(1500);
out((await cp.locator("body").innerText()).includes("invalid or has expired"), "verification link cannot be reused");

// reset
await cp.context().clearCookies();
await cp.goto(`${BASE}/account/forgot`);
await cp.locator('input[name="email"]').fill("unknown-person@example.com");
await cp.getByRole("button", { name: "Send reset link" }).click();
await cp.waitForTimeout(1500);
const unknownMsg = await cp.locator('[role="status"]').innerText();
await cp.goto(`${BASE}/account/forgot`);
await cp.locator('input[name="email"]').fill(email);
await cp.getByRole("button", { name: "Send reset link" }).click();
await cp.waitForTimeout(1500);
out((await cp.locator('[role="status"]').innerText()) === unknownMsg, "reset answer identical for known and unknown address");
out((await client.$queryRawUnsafe(`SELECT 1 FROM "EmailMessage" WHERE "toEmail"='unknown-person@example.com'`)).length === 0, "no email queued for the unknown address");
await tick();
const rs = (await msgs("password_reset"))[0];
const link = /href="([^"]*\/account\/reset\?token=[^"]+)"/.exec(rs.html)?.[1]?.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, BASE);
await cp.goto(link);
await cp.locator('input[name="password"]').fill("a brand new passphrase");
await cp.getByRole("button", { name: "Set password" }).click();
await cp.waitForTimeout(1500);
out((await cp.locator("body").innerText()).includes("Password changed"), "reset link sets a new password");
await cp.goto(link);
await cp.locator('input[name="password"]').fill("yet another passphrase");
await cp.getByRole("button", { name: "Set password" }).click();
await cp.waitForTimeout(1500);
out((await cp.locator("body").innerText()).includes("invalid or has expired"), "reset link cannot be reused");
const si = cp.locator("form", { has: cp.getByRole("button", { name: "Sign in", exact: true }) });
await cp.goto(`${BASE}/account`);
await si.locator('input[name="email"]').fill(email);
await si.locator('input[name="password"]').fill("a brand new passphrase");
await si.getByRole("button", { name: "Sign in", exact: true }).click();
await cp.waitForTimeout(1500);
out((await cp.locator("body").innerText()).includes("Your orders"), "sign-in works with the new password");

// admin
await p.goto(`${BASE}/admin/email?tab=outbox`);
out((await p.locator("body").innerText()).includes(email), "admin outbox lists the messages");
await p.goto(`${BASE}/admin/email?tab=preview&t=order_confirmation`);
out((await p.locator("iframe[title='Template preview']").getAttribute("sandbox")) === "", "template preview renders in a sandboxed frame");
await p.goto(`${BASE}/admin/email?tab=preview&t=admin_recall`);
await p.locator('input[name="to"]').fill("owner@example.com");
await p.getByRole("button", { name: "Store test message" }).click();
await p.waitForLoadState("networkidle");
out((await p.locator("body").innerText()).includes("nothing was sent"), "send-test stores a message in the dev outbox only");
await p.goto(`${BASE}/admin/email?tab=settings`);
out((await p.locator('select[name="provider"]').inputValue()) === "dev-outbox", "provider settings default to the dev outbox");
await p.goto(`${BASE}/unsubscribe?e=x%40example.com&t=bad`);
out((await p.locator("body").innerText()).includes("not valid"), "unsubscribe rejects a forged link");
out(errs.length === 0, `no page errors ${errs.join(" | ")}`);
await client.$disconnect();
await b.close();
process.exit(results.every(Boolean) ? 0 : 1);
