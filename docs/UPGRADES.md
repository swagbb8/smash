# Daily upgrades (before launch)

One item per daily run, top to bottom. Each run also tops up the catalogue (a targeted CJ import for thin departments
and unfilled kit slots, within CJ's daily allowance), then tests, deploys the private preview and tells Ash what changed.

Ground rules for every run: preview only (never remove the password or go public), no live payments, no spending, no
new paid services, SMASH Drink Lab stays deferred, foods/drinks/supplements stay held until labels are reviewed.

## Hosting credits (read before deploying)
- Netlify Free = 300 credits a month; every production deploy costs 15 (so 20 a month). Draft deploys (`netlify deploy --build`, no `--prod`) cost 0.
- 2026-12-09: the month's 20 production deploys are used up. Netlify refuses new production deploys until the cycle resets on 2026-12-27, unless Ash upgrades (his decision, it costs money). Do not try to publish a draft to get around it.
- Until then: build and check with draft deploys and share the draft link. After the reset: batch the day's work into one production deploy at most.
- If the team goes over on traffic too, Netlify pauses the whole site on the Free plan. A live store needs a paid plan or another host; raise this with Ash before launch.

## Done
- 2026-12-09: Product page: swipe gallery (8 photos), option chips, sticky phone buy bar, Added-to-cart toast, delivery estimate from the supplier's quoted time (+3 handling days), real free-shipping threshold and return window, Goes with this from kits, restyled reviews. Netlify badge turned off (it covered the buy bar).
- 2026-12-09: Save hearts on every product card (synced, count in the header), restyled Saved page; split dimensions in titles rejoined.
- 2026-12-09: Daily spin — one free spin a day, real single-use codes (5/10/15%, $20 min, 48h), profit guard caps the discount at the minimum-profit floor; /spin page, home banner, header chip, cart prefill.
- [x] 2026-12-07 Storefront redesign (cobalt/volt theme, wide display type, hero photo pile, department photo tiles)
- [x] 2026-12-09 Kits: auto-built sets of products that go together, /kits pages, add a whole kit in one tap, owner hide/show
- [x] 2026-12-09 Home feed with tabs (For you, Popular, New, Under $25, Deals), keeps loading as you scroll, department photo strip
- [x] 2026-12-09 Readable product descriptions (About this item + Details), "Rate it" prompts after delivery and on the product page
- [x] 2026-12-09 Free-shipping progress bar in the cart; supplier title cleanup (95 titles fixed); CJ category imports

## Next
- [ ] More CJ category sweeps (pages 2-5 of each kit category in /tmp/cjcat-kw.txt style lists) so every kit fills; rebuild kits
- [ ] Needs Ash's OK first (they change prices): kit bundle savings, buy-2-save offers. Real discounts only, each one kept above the minimum profit. (Daily spin approved and done.)
- [ ] Instant search suggestions while typing (top matches with photos)
- [ ] Kit savings: a small bundle discount at checkout when a whole kit is in the cart, only where every item keeps the minimum profit
- [ ] Category pages: department photo banner and sub-category chips
- [ ] "Complete the kit" suggestions in the cart
- [ ] Seasonal and gift kits (holiday gifts, gifts under $25, Valentine's)
- [ ] Faster images on phones (sizes, lazy loading, image optimisation) and a mobile performance pass
- [ ] SEO: sitemap, product structured data, share previews per product
- [ ] Accessibility and mobile polish pass
- [ ] Owner dashboard: "what changed today" summary

## Supplier growth (ongoing, every run)
- Targeted CJ imports for departments and kit slots with few products.
- Build adapters as soon as Ash's accounts give access: AliExpress (built, waiting on the developer app), Eprolo, Banggood, HyperSKU, Kole Imports, Essential Pet Products. Sign-ups need Ash at his laptop.
