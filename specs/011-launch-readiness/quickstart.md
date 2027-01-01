# Quickstart: 011-launch-readiness (reviewer and verifier run book)

Use this to check the slice locally and on dev. Never point any of it at `*-prod-*`. Every prod step is in plan.md "Owner actions (end of project)".

## 1. Local checks

```bash
# from PROJECT_DIR
npm run lint && npm run typecheck && npm run format:check && npm test
npm test -w @truffe-pet-health/api -- reports metrics admin/metrics   # renderer (PDF parsed with pdfjs-dist), aggregator fixtures, metrics route
npm run i18n:check -w @truffe-pet-health/shared                       # includes the lazy reports namespace
(cd infra && npx cdk synth -c env=dev) && node infra/scripts/check-bundles.mjs   # markers + size budgets
npx playwright test                                                   # full suite, 4 projects (required before the PR)
npx lhci autorun                                                      # no /rules exception any more
npx tsx tools/ai-benchmark/run.ts --docs .tmp/benchmark-set --dry-run # set + ground truth, cost 0
```

Expected:
- renderer tests: every US-059 scenario, tags present (`Document`, `H1`, `H2`, `Table`, `TH`), language and title set, fonts embedded, DISC-6 on every page, no proposal value;
- `infra/test/metrics.test.ts`: 2 filters, `ParallelizationFactor 1`, batch 100, window 60 s, failure queue without consumer; `infra/test/launch-alarms.test.ts`: 0 alarms with the committed config and the right alarms when a flag is true in a test config; no `ReservedConcurrentExecutions`;
- `check-bundles`: every API `index.mjs` ≤ 1.0 MB (`api-reports` ≤ 1.5 MB);
- Lighthouse: LCP ≤ 2,500 ms on every URL, `/app` TBT median ≤ 150 ms.

## 2. Dev walkthrough (after merge, auto-deploy dev)

Prerequisites: the 005/007 main dev user and "Rex", the 002/008 staff user with TOTP, tokens from the acceptance helpers, the base URL from the stack outputs. Sign-ups: 0.

1. `POST /v1/pets/{rexId}/summary` with `{ "language": "en", "sections": ["vaccinations", "conditions", "contacts"] }` → 200 `application/pdf`; open it: three sections, English, DISC-6 footer, generation date with zone, no owner block.
2. Same with `owner` → the name and phone appear; `GET /v1/me` and the stored items do not contain them.
3. `POST` for a pet of another user (cross-account registry, second user if present) → 404.
4. 21 requests within an hour → the 21st answers 429 with `Retry-After`.
5. Web: pet profile → "Health summary (PDF)" → Generate → Download; on a phone (owner, OA-14) → Share opens the sheet.
6. As staff (admin): `GET /v1/admin/metrics` → 200, `collectedFrom` set, the current month counts move after creating and deleting one pet (poll ≤ 2 min); as support → 200; `PUT /v1/admin/ai-config` as support → 403.
7. Send a `text/plain` body to any POST route → 415.

## 3. Launch activities on dev (only after the owner's CD approval)

| Activity | Command / task | CD |
|---|---|---|
| Benchmark | open the dev window (runbook script), `npx tsx tools/ai-benchmark/run.ts --docs .tmp/benchmark-set --models eu.amazon.nova-lite-v1:0 --confirm-cost --max-usd 0.50 --out .tmp/benchmark-report.json`, close the window | CD-3 |
| Restore drill | `npx tsx tools/drill/restore-drill.ts --env dev --confirm` (refuses non-dev names; deletes what it creates) | CD-4 |
| Load test | `npx tsx tools/load/run.ts --base <dev api> --minutes 10 --rate 4 --max-connections 4` | CD-5 |
| Regression run | the deferred suites listed in tasks T047, ≤ 2 sign-ups per run | CD-8 |

## 4. Operator checks

- Logs Insights widgets: `SummaryGenerated`, `SummaryFailed`, `MetricsBatchAggregated`, `MetricsAggregationFailed`, `RateLimitStoreUnavailable`.
- Failure queue `truffe-pet-health-dev-metrics-aggregation-failed`: empty.
- `aws lambda get-event-source-mapping` for the aggregator (read-only): state `Enabled`, filters 2.
