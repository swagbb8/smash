// Browser test: create an account, sign out, reject a wrong password, sign back in.
import { chromium } from "playwright-core";
const BASE = process.env.BASE ?? "http://localhost:3100";
const email = `shopper${Date.now()}@example.com`;
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
const results = [];
const out = (ok, n) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}`); };
const signUpForm = () => p.locator("form", { has: p.getByRole("button", { name: "Create account" }) });
const signInForm = () => p.locator("form", { has: p.getByRole("button", { name: "Sign in", exact: true }) });
const submit = async (form, label) => { await Promise.all([p.waitForLoadState("networkidle"), form.getByRole("button", { name: label, exact: true }).click()]); await p.waitForTimeout(1500); };

await p.goto(`${BASE}/account`, { waitUntil: "networkidle" });
await signUpForm().locator('input[name="name"]').fill("Test Shopper");
await signUpForm().locator('input[name="email"]').fill(email);
await signUpForm().locator('input[name="password"]').fill("a fine long passphrase");
await submit(signUpForm(), "Create account");
out((await p.locator("body").innerText()).includes("Hello, Test Shopper"), "sign-up signs the shopper in");

await submit(p.locator("form", { has: p.getByRole("button", { name: "Sign out" }) }), "Sign out");
out((await signInForm().count()) > 0, "sign-out returns to the sign-in form");

await signInForm().locator('input[name="email"]').fill(email);
await signInForm().locator('input[name="password"]').fill("wrong wrong wrong");
await submit(signInForm(), "Sign in");
out((await p.locator("body").innerText()).includes("Email or password is incorrect"), "wrong password is refused with a generic message");

await signInForm().locator('input[name="email"]').fill(email);
await signInForm().locator('input[name="password"]').fill("a fine long passphrase");
await submit(signInForm(), "Sign in");
out((await p.locator("body").innerText()).includes("Your orders"), "correct password signs back in");
out(errs.length === 0, `no page errors ${errs.join(" | ")}`);
await b.close();
process.exit(results.every(Boolean) ? 0 : 1);
