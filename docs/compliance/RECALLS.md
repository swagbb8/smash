# Recall monitoring

Job `recalls` (worker every 6 hours via `JOB_POLICIES.recalls`; `POST /api/cron?mode=recalls`; "Run recall check now"
on /admin/compliance/recalls).

## Feeds (checked against official docs on 2026-12-06)

| Source | Endpoint | Query used |
| --- | --- | --- |
| openFDA food enforcement | `https://api.fda.gov/food/enforcement.json` | `search=report_date:[YYYYMMDD+TO+YYYYMMDD]&limit=100&skip=N` |
| openFDA drug enforcement | `https://api.fda.gov/drug/enforcement.json` | same |
| openFDA device enforcement | `https://api.fda.gov/device/enforcement.json` | same |
| CPSC recalls | `https://www.saferproducts.gov/RestWebServices/Recall` | `format=json&RecallDateStart=YYYY-MM-DD` |

Sources: open.fda.gov example-query and searchable-field pages for each endpoint; open.fda.gov/apis/authentication
(240 requests/minute; 1,000/day per IP without a key, 120,000/day with a free key); CPSC "Recalls Retrieval Web
Services Programmer's Guide" v1.3 (2017-10-31) linked from cpsc.gov.

Set `OPENFDA_API_KEY` (free) to get the higher daily limit. The key is sent as the HTTP basic-auth username, which the
openFDA docs allow, so it never appears in URLs or logs.

### What was tested live, and what was not

- One read-only GET per endpoint was made on 2026-12-06 to record the fixtures in
  src/lib/compliance/__fixtures__ (trimmed). All four returned HTTP 200 with the documented shapes.
- openFDA's "no matches" answer was observed live: HTTP 404 with `{"error":{"code":"NOT_FOUND"}}`. The code treats
  it as an empty result.
- The automated tests use only the recorded fixtures. The full job (all feeds + matching against a real catalogue)
  has **not** been run against live feeds.
- Not verified: openFDA's maximum `limit`/`skip`; the code uses 100 per page and at most 20 pages per feed per run.

## Matching

| Evidence | Confidence | Action |
| --- | --- | --- |
| UPC/GTIN equal (or a 10+ digit partial UPC from FDA text contained in ours) | HIGH | quarantine |
| brand (normalised `brandKey`) + 2 or more shared product-name words | HIGH | quarantine |
| brand + 1 shared word | MEDIUM | quarantine |
| strong title-only match (3+ shared words, Jaccard >= 0.6 / 0.4) | HIGH / MEDIUM | quarantine |
| brand only | LOW | flagged as POSSIBLE, owner notified, not quarantined |

FDA records with status `Terminated` are stored but never quarantine. Quarantine sets the product `QUARANTINED`,
unpublishes it, opens a RECALL case, puts PAID orders containing it ON_HOLD, writes an audit entry and a
`ComplianceNotice`. A failed feed is isolated, raises a `RECALL_FEED_ERROR` notice, and does not advance the read
window, so the next run re-reads it. If every feed fails, the job counts as failed and the runtime retries with backoff.

Owner decisions on /admin/compliance/recalls: **Not our product** (dismiss; releases the product if nothing else holds
it; never re-opened for that notice) or **Confirmed recall** (stays quarantined; listings unpublished). Both need a note
and are audited.

Known limits: matching is heuristic. Products with no brand and no UPC can only match on the title. Partial-UPC
lookups use `contains` and do not use an index; fine for the share of products that have a UPC, revisit at 1M rows.
