# Research: 011-launch-readiness

Decisions taken while writing the spec and plan, with the alternatives and the reason. Library facts marked "verify" must be checked in Context7 by the executor before coding.

## R-01 PDF delivery: synchronous versus async job

- **Decision**: synchronous generation in `api-reports` (1,024 MB, 15 s), binary response, nothing stored (spec CL-01, plan D1).
- **Alternatives**: (a) architecture §12: `POST` creates a `SummaryJob`, SQS `summary-pdf` → worker writes `summaries/<sub>/<id>.pdf` (1 day), the client polls then downloads with a presigned URL; (b) async Lambda invoke (no SQS) with the same job item and S3 object.
- **Why**: a summary is a few pages, rendered in well under 3 s; (a) adds an SQS poller (≈ USD 0.20-0.30/month per env, 010 CD-2 measurement) and (a)/(b) add a job item, an S3 object under the CMK (KMS requests), polling UI, a purge-registry entry and a second copy of health data at rest. HTTP API returns binary bodies from Lambda proxy v2 with `isBase64Encoded: true`; the Lambda synchronous response limit is 6 MB, so the raw PDF is guarded at 4 MB.
- **Consequence**: ADR-0003 amendment; `SummaryJob` and AP-40 stay reserved and unused.

## R-02 PDF library and accessibility

- **Decision**: PDFKit (MIT, foliojs) with `pdfVersion '1.7'`, `subset: 'PDF/UA'`, `tagged: true`, `lang`, `displayTitle: true`, `info.Title`, structure elements via `doc.struct()` / `doc.addStructure()`, `Artifact` marked content for footers, tables (`doc.table`, since 0.17; TH scope fix in 0.19) and embedded TTF fonts.
- **Facts checked** (pdfkit.org accessibility page, 2027-01-01): PDF/UA needs `pdfVersion ≥ 1.5`, `subset: 'PDF/UA'`, `tagged: true`, a title with `displayTitle`, a language; the 14 built-in fonts cannot be embedded, so they are non-compliant; `Figure` needs `bbox`; table tags `Table`, `TR`, `TH`, `TD`, `THead`, `TBody`, `TFoot`. Latest versions seen: 0.19.x (2026-06), 0.20.x, 0.21.0 (verify the current release and its table-tagging API in Context7).
- **Bundling**: PDFKit reads font data through `fs` and pulls `fontkit`; bundling it with esbuild is fragile. Use CDK `NodejsFunction` `bundling.nodeModules: ['pdfkit']` (installed into the asset) and load only our TTF files (never the standard AFM fonts). Verify with a local render from the synthesized asset (T014).
- **Fonts**: Noto Sans Regular and Bold (SIL Open Font License 1.1), TTF, committed under `services/api/assets/fonts/` with `OFL.txt`; coverage Latin, Latin Extended, Greek, Cyrillic.
- **Alternatives rejected**: `pdf-lib` (no tagged structure API), `@react-pdf/renderer` (tagging not supported), headless Chromium (Lambda layer ≈ 60 MB, cold start, cost), `pdfmake` (built on PDFKit, no PDF/UA controls exposed).
- **Tests**: `pdfjs-dist` (already in `services/api` for doc-processor) extracts text (`getTextContent`) and the structure tree (`page.getStructTree()`), and lists fonts; the owner's PAC 2024 or veraPDF pass is a manual check (OA-14).

## R-03 Web Share API for files

- `navigator.canShare({ files: [file] })` then `navigator.share({ files, title })`. Supported on Safari iOS/iPadOS ≥ 15 (NFR-024 floor 16.4), Chrome Android, Samsung Internet; not on desktop Firefox. `AbortError` (user cancelled) is not an error. Must be called in a user gesture: generate first, then the "Share" button shares the already fetched blob (a share after an `await fetch` inside the same click can lose the activation on Safari). Verify current support in MDN before T027.

## R-04 Metrics: stream aggregation versus alternatives

- **Decision**: second stream consumer with counters in `METRICS#` items (spec CL-11, data-model §3).
- **Alternatives**: (a) daily rollup job scanning the table (Scan forbidden by the project rules; cost grows with data); (b) counters written by every handler (spreads grants and code across 12 handlers, couples features to metrics); (c) CloudWatch EMF metrics + dashboard (custom metrics cost USD 0.30 each, owner forbids new custom metrics; not in the back office); (d) Logs Insights queries from the API (slow, per-query cost, logs kept only 30 days, no 13-month history).
- **Why**: stream reads by Lambda event sources are free; filtered records are not invoked; ADR-0003 already planned `metrics-aggregator` (data model §14).
- **Limits**: 2 consumers per stream recommended (ADR-0003); 5 filter patterns per mapping (we use 2); batching window up to 300 s for streams (we use 60 s).

## R-05 Percentiles and distinct users

- Fixed 10-bucket histogram for import duration (D7): a percentile's bucket is found by cumulative counts; the display is "≤ X s". Good enough against NFR-003 (120 s / 300 s).
- Distinct users (G1, G2, G5, G6) with conditional markers on `UserCounters` (D6) instead of HyperLogLog or per-month marker items (no new entity, exact, purged with the account).

## R-06 Rate-limit failure mode

- The limiter already accepts `failOpen` per route (`services/api/src/platform/middleware/rate-limit.ts:122`, default open). Fail closed on cost-bearing and abuse-prone scopes (ASVS 11.1.4 anti-automation, NFR-011) with 503 + `Retry-After`; keep open elsewhere (stage throttle is the backstop). The same DynamoDB outage would fail the guarded write anyway, so fail closed costs little availability.

## R-07 Per-route i18n (FU9-06)

- 009 measured the entry `index.js` at 890 KB (898 KB in the current `dist`) with all FR/EN catalogues (≈ 330 KB raw). 010 proved the pattern: lazy namespaces registered with `i18n.addResourceBundle` from the route chunk, typed centrally with type-only JSON imports.
- **Options**: (a) extend the 010 pattern to every feature namespace; (b) `i18next-resources-to-backend` with `import(\`…/${lng}/${ns}.json\`)` so `useTranslation(ns)` with Suspense loads on demand (verify in Context7). T021 picks (b) if it removes per-route boilerplate without breaking tests, else (a).
- Shell namespaces stay eager (`common`, `errors`, `auth`, `pwa`, parts of `legal`) so the first paint never waits.
- Target: entry chunk ≤ 450 KB, `/rules` LCP ≤ 2.5 s (median of 3, simulated mobile), `/app` TBT median ≤ 150 ms.

## R-08 Lambda bundle sizes (FU9-07)

- `AppFunction` already minifies (`infra/lib/constructs/app-function.ts:246`) with source maps. So the 1.0-1.2 MB bundles are real code: the rules engine and its data pulled by `records/view.ts` into `api-documents`, the 004 reminders module in `api-travel`, Zod locale data, Luxon. Fixes: esbuild metafile (`metafile: true`) report per function, move the classification helper to a leaf module, break the `materialise.ts` ↔ `doses.ts` cycle (FU5-02), avoid barrel re-exports. Cold-start deltas measured on dev.

## R-09 Restore drill design (NFR-007)

- Dev PITR is off (dev config), so the drill uses an on-demand backup: `CreateBackup` → `RestoreTableFromBackup` with `BillingModeOverride: PAY_PER_REQUEST` (avoids provisioned capacity outside the free-tier shape) → sample comparison → delete. Prod uses PITR (35 days): `RestoreTableToPointInTime` to a new table; the runbook covers the swap (table name config + redeploy) and the S3 noncurrent-version restore. Prices (verify): on-demand backup ≈ USD 0.10/GB-month, restore ≈ USD 0.15/GB; dev table ≪ 1 GB.

## R-10 Load test tool

- `autocannon` (MIT, Node, programmatic API, per-request setup for tokens and bodies) fits a 10-minute bounded profile with a small script; k6 needs a separate binary and a JS runtime that is not Node; Artillery is heavy. Verify autocannon's current API (`requests` array, `connections`, `overallRate`) in Context7.
- The dev DynamoDB is fixed-provisioned (free-tier shape): a 4 req/s mix sits within capacity plus burst; higher rates would measure dev throttling, not the prod design (on-demand). 10x is shown by analysis.

## R-11 Benchmark set (NFR-026)

- PRD open question 3 is unanswered: default to a synthetic set generated reproducibly (committed generator, images in `.tmp/`, git-ignored), extending `tools/imports/make-fixtures.ts`: rendered passport pages of both models, booklets, prescriptions, in fr/de/it/es(/nl), handwriting-style fonts (OFL script fonts), stamp overlays with rotation and blur, fictitious owner sections (the harness checks 0 owner leaks). The harness (`tools/ai-benchmark`) already enforces the gates and the cost guards (`--confirm-cost`, `--max-usd`, dev window).
- Worst-case cost per page (harness estimate 3,000 in / 1,500 out tokens): Nova Lite ≈ USD 0.00062, Nova 2 Lite ≈ 0.0059, Haiku 4.5 ≈ 0.0116 (prices from `infra/config/shared.ts`).

## R-12 Email go-live (NFR-030)

- Requires a domain (ADR-0014): Easy DKIM, custom MAIL FROM for SPF alignment, DMARC; SES production access request (use case, bounce and complaint handling already built in 004, opt-in, unsubscribe); Cognito switches to SES email (lifts the default Cognito email limit). All owner actions (CD-7, OA-6); 011 writes the runbook only.

## R-13 Items considered and left out

- End-user help pages: no FR; the FAQ-style support content is covered by the support playbook in `docs/runbooks/` (not a product screen).
- Backfill of metrics: needs a Scan; not built (OQ-9).
- AWS WAF: rejected by the owner (ADR-0012).
- Cognito Plus breached-password check: CD-10 OFF.
