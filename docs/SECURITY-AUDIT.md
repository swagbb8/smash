# Security audit

Branch `feat/security`. Scope: authentication, credential encryption, payments, database, customer privacy, HTTP hardening, cron, dependencies.
Severity: critical / high / medium / low. Status: **Fixed** (code and, where testable, a regression test in `src/lib/__tests__/security.test.ts`), **Open** (owner named), **Pass** (checked, no issue).
Line numbers refer to the code as audited (baseline commit d171f78).

## Findings

| # | Area | Sev | Finding (file:line) | Status |
|---|------|-----|---------------------|--------|
| A1 | Auth | high | Admin cookie was `sha256("smash-admin:"+ADMIN_PASSWORD)` (`admin/auth.ts:7-10`): deterministic, no random entropy, no server record. A copied cookie stayed valid after logout and past the 8 h browser expiry until the password changed (reproduced in a browser before the fix). | Fixed: random 256-bit token, only its SHA-256 stored in new `AdminSession`, 8 h server-side expiry, logout revokes. Tests: owner sessions |
| A2 | Auth | high | No brute-force protection on owner login (`admin/actions.ts` loginAction). | Fixed: per-IP counter, 5 failures, 15 min lock (one shared bucket when no trusted IP header). Verified in browser |
| A3 | Auth | high | No brute-force protection on customer sign-in (`accounts/service.ts:25-33`); 12 wrong attempts all accepted before the fix. | Fixed: per-email (counted for unknown emails too, so lockouts reveal nothing) and per-IP counters in new `AuthThrottle` (atomic single-statement upsert). Tests: login throttling |
| A4 | Auth | medium (latent) | `signUp` set a password on any existing password-less customer (`service.ts:18-20`): takeover by anyone who knows the email. Not reachable today because only `signUp` creates customers, always with a hash. The old test encoded this behaviour. | Fixed: existing records are never modified; test rewritten |
| A5 | Auth | medium | Sign-up said "An account already exists" (`service.ts:15`) and returned early (timing). | Fixed: one wording, password hashed before branching, failed sign-ups counted per IP. **Residual (open, owner: product):** a successful sign-up still confirms a new email; closing that needs email verification |
| A6 | Auth | low | Expired customer sessions never purged. | Fixed (purged on sign-in) |
| A7 | Auth | low | `checkPassword` length-branch before `timingSafeEqual`. | Fixed (`safeEqual` on digests) |
| A8 | Auth | low | `/api/checkout` POST had no Origin check. Cross-site risk was already low (SameSite=Lax visitor cookie). | Fixed: mismatched Origin gets 403. Test |
| A9 | Auth | info | No password-reset flow: no reset-token attack surface, but users cannot recover accounts. A future flow must use single-use hashed tokens, short expiry, and revoke sessions. | Open, owner: product |
| A10 | Auth | pass | Customer token: 32 random bytes, stored as SHA-256, cookie httpOnly, `secure` in production, SameSite=Lax, 30 day expiry enforced on read, logout deletes the row. Server actions: Next compares Origin to Host (`next/dist/server/app-render/action-handler.js`). Admin cookie: httpOnly, SameSite=Strict, path `/admin`, `secure` in production. | Pass |
| S1 | Secrets | medium | `connectionViews` returned the non-secret `feedUrl` in clear (`connections.ts:173`); private feed URLs often carry a token in the query string. | Fixed: query string replaced by `?••••`. **Residual (low, owner: owner):** a token placed in the URL path is still shown |
| S2 | Secrets | medium | GCM tag and IV lengths not enforced, key parsing lenient (`secrets.ts:9,24-27`). | Fixed: 16-byte tag, 12-byte IV, strict base64, exactly 32 bytes. Tests |
| S3 | Secrets | low | Preview showed last 4 characters of any secret, including short ones. | Fixed (needs 16+ characters) |
| S4 | Secrets | low | Envelope has no AAD, so ciphertext could be swapped between supplier rows by someone with database write access. | Open, owner: backend, decide before the first production credential is saved (changing the envelope means re-encrypting) |
| S5 | Secrets | pass | IV is `randomBytes(12)` per call; tag verified by `final()`; key never logged or in error text; no server action returns decrypted values (actions return redirects with fixed text); AuditLog stores field names only. | Pass |
| P1 | Payments | high | `getStripe()` accepted live keys, and the refund action (`admin/actions.ts:106`) called it with no owner gate, bypassing `liveCheckoutEnabled`. | Fixed: live keys refused unless `allowLive` (set from `liveCheckoutEnabled`) in checkout and refunds. Test |
| P2 | Payments | medium | Refund check-then-act race and NaN amount accepted (`admin/actions.ts:101-108`). | Fixed: amount validated, then reserved in one conditional UPDATE before the Stripe call, released on failure. Concurrency test |
| P3 | Payments | medium | First-order coupons usable by every guest (guest prior orders always 0, `api/checkout/route.ts:23`). | Fixed: guests cannot use first-order codes. **Residual (low, owner: product):** extra accounts can still be created without email verification |
| P4 | Payments | low | Paid amount not compared with the stored total. | Fixed: mismatch writes a NOTE for review (payment never blocked). Test |
| P5 | Payments | low | Stripe webhook echoed library error text. | Fixed (generic) |
| P6 | Payments | low | A Stripe coupon object is created per discounted checkout and never deleted. | Open, owner: backend |
| P7 | Payments | low | CJ webhook verifies with env `CJ_OPEN_ID`, while the Connection Center stores `openId` encrypted; verification fails closed until the env var is set. | Open, owner: backend |
| P8 | Payments | pass | Prices only from the database in `prepareCheckout`, quantity 1-20; webhook uses `constructEvent` (signed, 5 min tolerance); `markOrderPaid` idempotent via status-guarded update; redemption is one atomic UPDATE; hosted Stripe Checkout, so no card data reaches our servers. | Pass |
| D1 | Database | pass | Only one non-test raw query (`promotions/service.ts:40`) and it is a tagged template (parameterised). Tests use `$executeRawUnsafe` on constant TRUNCATE strings. | Pass |
| D2 | Database | low | `updateControlsAction` wrote the whole raw form into AuditLog (`admin/actions.ts:37`). No server action spreads formData into Prisma data. | Fixed: applied values only |
| D3 | Database | medium | `/api/checkout` returned raw exception text (`route.ts:45`): "Stripe is not configured" and gate reasons, or Prisma messages, reached customers (observed before the fix). | Fixed: only `CustomerFacingError` text is shown; anything else is a generic 500 and only the error class name is logged |
| D4 | Database | low | `/track` loaded the whole `Supplier` row (including `encryptedCredentials`) into server memory. | Fixed (explicit `select`) |
| D5 | Database | low | Unvalidated numeric input in cart quantity and shop price filters can reach Prisma as NaN (error page, no injection). | Open, owner: storefront |
| C1 | Privacy | medium | Review byline was the buyer's email local part, shown publicly (`app/actions.ts`). | Fixed ("Verified buyer") |
| C2 | Privacy | medium | `/track` showed raw order events to anyone with number and email, including internal notes, supplier names and failure reasons (`track/page.tsx:37`). | Fixed: allow-list of event types with fixed customer wording. Test |
| C3 | Privacy | medium | `/track` was a GET form: order number and email landed in URLs and logs; no limit on guessing numbers (24 random bits per day). | Fixed: POST server action, per-IP failure limit, case-insensitive email match. Test |
| C4 | Privacy | pass | Lookup requires number AND email; no shipping address, payment ids or email returned; AuditLog holds codes and ids only; `pending@checkout` placeholder used until Stripe returns the email. | Pass |
| H1 | HTTP | medium | No Content-Security-Policy. | Fixed: default-src self, form-action self + checkout.stripe.com, frame-ancestors none, object-src none. **Residual (medium, owner: web):** scripts need `'unsafe-inline'` because Next emits inline bootstrap scripts; a nonce policy via a proxy file would remove it. `img-src` allows `https:` because supplier image hosts vary |
| H2 | HTTP | medium | No HSTS. | Fixed (production only). Test |
| H3 | HTTP | low | No explicit Cache-Control on owner/API/per-visitor pages. | Fixed (`no-store` on `/admin`, `/api`, `/account`, `/track`) |
| H4 | HTTP | medium | `images.remotePatterns` allows any HTTPS host, so the image optimiser can fetch arbitrary URLs. | Open, owner: web, restrict to supplier CDNs once known |
| H5 | HTTP | pass | `X-Powered-By` disabled; X-Frame-Options, nosniff, Referrer-Policy present; Permissions-Policy added. | Pass |
| R1 | Cron | medium | `CRON_SECRET` compared with `!==` (`api/cron/route.ts:14`). | Fixed: constant-time compare; secrets under 32 characters are refused (**deploy note:** CRON_SECRET must be 32+ characters). Test |
| R2 | Cron | pass | POST only; 401 without the secret; no stack traces returned (job errors are short strings, visible only to the authorised caller). | Pass |
| F1 | Feeds | low | Feed `Authorization` header was re-sent after a redirect to another origin (`safe-fetch.ts`). | Fixed. Test. SSRF controls (HTTPS only, public addresses at connect time, size and time limits) reviewed: pass |
| X1 | Deps | pass | `npm audit --omit=dev`: found 0 vulnerabilities. The 7 reported by `npm install` (1 moderate, 4 high, 2 critical) are dev-only packages; `npm audit fix --force` was not run. | Pass |

Counts (excluding pass rows): critical 0, high 4 (A1, A2, A3, P1), medium 14, low 14, info 1. All high findings are fixed; open items are S4, P6, P7, D5, H4, A9 and the residuals noted in A5, S1, P3, H1.

## Operating notes

- New env/behaviour: `CRON_SECRET` must be 32+ characters. Behind Netlify the client IP comes from `x-nf-client-connection-ip`; with no trusted IP header, per-IP limits are skipped (per-email and the shared owner bucket still apply).
- Schema change is additive: migration `20261207140000_security_hardening` (tables `AuthThrottle`, `AdminSession`). Throttle keys are SHA-256 digests, never raw emails or IPs.
- Guest accounts: sign-up no longer claims an existing record. If guest history is wanted, it needs verified email first.
- Browser check on port 3106: owner cookie replay after logout is rejected; `/admin/connections` redirects anonymous visitors to login; unknown and wrong-password sign-ins return the same message; `e2e/account.mjs` passes. `e2e/journey.mjs` is 14/15 both before and after: the one failure is a hydration warning caused by the script's own `page.screenshot` running before hydration (15/15 with screenshots removed, before and after).
