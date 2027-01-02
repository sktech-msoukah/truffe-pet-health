# 011 dev verification (T058)

Date: 2027-01-02, 10:55 to 11:25 UTC. Target: AWS dev (eu-west-1, account 704031302855), main `86545cf` (PR #68; all Lambdas modified 10:02 UTC on 2027-01-02, `appVersion` in the Lambda logs is `86545cf`). Prod untouched. No Bedrock (SSM `/truffe-pet-health/dev/imports/extractor-mode` read before and after: `fake`, LastModified 2027-01-01 16:42 +01:00 both times, never written), no SES, no configuration change, nothing deployed, no IAM change, no new alarm or metric. Only read-only AWS calls apart from what the suites do through the app API. Env: RUN_ACCEPTANCE=1, ACCEPTANCE_STAFF_BOOTSTRAP=1, ACCEPTANCE_EMAIL_BASE=qa@example.com, SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION=eu-west-1 (`.tmp/env011.sh`). Logs: `.tmp/011-t058-*.out`.

**Verdict: PASSED for T058, with one carried finding.** T054 suites 12 of 12 pass (one step needed a second run, rate-limit window). Smoke 72 of 72. Cross-account 2 pass, 122 skipped (no user tokens, ENV-BLOCKED as in 008 to 010). SC-011-002 met (20 measured requests: warm p95 1.15 s, cold 2.9 s). SC-011-006 met, with one remark on Bedrock (below). Finding for the owner: the `POST /v1/pets/{petId}/summary` gateway throttle deployed is rate 0.25 / burst 2, not 2 / 5 (`infra/config/dev.ts:102` and `prod.ts:99`, `reports.routeThrottle`), which is one request per 4 s per route for all callers together.

## Budget
- Sign-ups: **1** (the staff user, created at the start of the first process because the earlier isolated staff user had been deleted by an earlier teardown; the main user of `.tmp/acceptance-004-main-user.json` was reused, 0 sign-ups). Smoke and cross-account: 0. Limit was 2.
- To keep that one main user across several vitest processes, a temporary vitest config without the teardown was used (`tests/vitest.acceptance.noteardown.config.ts`, same as `vitest.acceptance.config.ts` minus `global-teardown-reminders.ts`, deleted afterwards, never committed). A last run with the normal config (`acceptance/cross-account`) ran the teardown: main user and staff user deleted (Cognito now lists only the owner and the old `qa+acceptf6c37fp22` user of 2026-12-27).
- Summary PDF calls of the main user: 5 in the clock hour 10:00 to 11:00 UTC (T054: 4 PDFs and one 400 validation, 10:59:17 to 10:59:44) and 20 in 11:00 to 12:00 UTC (measurement, 11:19 to 11:21). Limit 20 per fixed clock-hour window and account (`RATE#` item `W#<windowStart>`), so each window stayed at or below the limit.
- A temporary measurement test `tests/acceptance/reports/zz-perf011.acceptance.test.ts` was created for SC-011-002 and deleted afterwards (git status shows no test file change). Client timings: `.tmp/011-perf-summary.jsonl`. The vitest reporter swallows console output, so the file is the record.
- Test data: one dog per suite with 4 records, deleted in each afterAll. One fake-extractor import in `ready_for_review` (us-059), discarded by the suite. No real e-mail.

## Results
| Suite | Pass | Fail | Skip |
|---|---|---|---|
| `acceptance/reports/us-059` (first process) | 6 | 1 (429 step, rate-limit window) | 0 |
| `acceptance/reports/us-059 -t "21st request"` (second process) | 1 | 0 | 6 (filtered) |
| `acceptance/metrics/us-070` | 5 | 0 | 0 |
| T054 total | 12 (11 + the re-run of the 429 step) | 0 | 0 |
| `tests/smoke` (9 files, `vitest.smoke.config.ts`) | 72 | 0 | 0 |
| `acceptance/cross-account` (no tokens, run twice) | 2 | 0 | 122 (need user A and B tokens) |
| 010 re-runs (us-052 14, us-054 9, us-056 7, records/us-018 9 + 1 fail): see the 010 doc | 39 | 1 | 0 |

### Failure: us-059 "The 21st request of the hour answers 429 RATE_LIMITED" (first process)
`AssertionError: a 429 within 21 more requests: expected 0 to be greater than 0` (`us-059.acceptance.test.ts:369`). Classification: **rate-limit window** (test artefact of the fixed clock-hour window plus the gateway throttle), not a product bug. Evidence from the API access log: the loop of 22 staff requests ran 10:59:48 to 11:01:09 UTC, and every second request was answered by the gateway (429 with 0 to 1 ms latency, no integration, no app body: the route throttle 0.25 / burst 2), which the test retries after 3 s. The 404s that reached the handler were split by the window boundary at 11:00:00 UTC (about 6 before, about 16 after), so neither window went over 20 and no app-level 429 occurred. Re-run of that one test at 11:03 UTC (staff already at 16 in the 11:00 window): passes, 429 `RATE_LIMITED` with `Retry-After`. Suggested hardening (test, not done): start the 429 step only when at least 2 minutes remain in the clock hour, or read the window from the response headers.

## SC-011-002: summary PDF latency
`POST /v1/pets/{petId}/summary`, all 12 sections, alternating `en` / `fr`, one dog with vaccination, antiparasitic, allergy and a completed visit; PDF 32.7 to 33.1 KB. Main user, paced 4.3 s (route throttle 0.25 rps), no request lost to the gateway, all 20 answered 200. Client-side milliseconds (from this machine, so including the network round trip), 11:19:33 to 11:21:12 UTC.

| Sample | n | p50 | p95 | min | max |
|---|---|---|---|---|---|
| all requests | 20 | 683 ms | 2875 ms | 587 ms | 2882 ms |
| warm (instance already used) | 18 | 680 ms | 1153 ms | 587 ms | 1153 ms |
| warm, steady state (after the 3 first requests of an instance) | 14 | 661 ms | 820 ms | 587 ms | 820 ms |
| cold (first request of an instance, Init Duration 869 and 922 ms) | 2 | 2875 ms | 2882 ms | 2875 ms | 2882 ms |

Budgets: warm p95 <= 3 s (met, 1153 ms) and cold p95 <= 6 s (met, max 2882 ms, and all 20 requests together have p95 2875 ms).

Cold evidence: (1) the reports Lambda had been idle 16 min (last call 11:03 UTC) and the first request was a cold start (REPORT `Init Duration` 868.5 ms, Duration 1721 ms, client 2875 ms); (2) the 12th request, 7 s after the 11th, hit a second new instance (Init Duration 922.1 ms, Duration 1774 ms, client 2882 ms): Lambda started a second environment although the first was idle. Earlier cold starts of the same function on 2027-01-02 in the CloudWatch REPORT lines: Init 853.7 ms (10:07:49, Duration 1491 ms, T054 run 1), 650.6 ms (10:13:48, 1214 ms), 653.7 ms (10:59:19, 1240 ms, access-log latency 2032 ms). So a cold summary request costs 2.0 to 2.9 s end to end.
Server side (API access log `responseLatency`, 17 of the 20 lines returned by the query): warm p50 543 ms, warm max 1034 ms (the 2nd request of a new instance), cold 2748 and 2769 ms. Lambda Duration (REPORT, 20 lines): warm 437 to 1023 ms, falling from about 900 ms on the 2nd request of an instance to 440 to 650 ms from the 4th. Memory used 190 to 251 MB of 1024 MB. The first requests of an instance are slower (PDF library warm-up), so a quiet period costs about 1 s on the next two requests as well.
Limits seen: the 20 per hour limiter never answered (20 in the window); the route throttle is 0.25 rps, burst 2, as deployed (stage `$default`, route `POST /v1/pets/{petId}/summary`).

## SC-011-006: deployed resources, SES, Bedrock
Deployed 011 resources (all read-only calls):
- Lambdas (nodejs22.x, arm64): `truffe-pet-health-dev-api-reports` (1024 MB, 15 s, CodeSize 1,490,730 B) and `truffe-pet-health-dev-metrics-aggregator` (256 MB, 60 s, CodeSize 374,069 B). Exactly 2 new Lambdas. No reserved concurrency on either.
- Routes: `POST /v1/pets/{petId}/summary` (route throttle rate 0.25 / burst 2) and `GET /v1/admin/metrics`; `GET /v1/admin/me` and the other admin routes belong to 008/009.
- Stream consumer: exactly one new event source mapping on the main table stream, `a5c93cd4-...` for `metrics-aggregator` (Enabled, BatchSize 100, MaximumBatchingWindow 60 s, ParallelizationFactor 1, MaximumRetryAttempts 5, BisectBatchOnFunctionError true, OnFailure = `truffe-pet-health-dev-metrics-aggregation-failed`, 4 filters). The whole account now has 3 mappings: `trip-reevaluator` and `metrics-aggregator` on the stream, `av-scanner` on SQS.
- Queue: exactly one new SQS queue, `truffe-pet-health-dev-metrics-aggregation-failed`, no consumer (8 dev queues in total, the others from earlier slices).
- Unchanged counts against the 010 run: CloudWatch alarms 12 (no new alarm, no metric filter added by this check), scheduler group `truffe-pet-health-dev-jobs` 4 schedules (notification-sweep, account-jobs-daily, av-definitions-update, rules-staleness), no state machine. The synth assertion is not re-run here (T032 and CI).
- SES: CloudWatch `AWS/SES` `Send`, 2026-12-26 to 2027-01-02: no datapoint. `aws ses get-send-statistics`: no data points. SESv2 account: `SentLast24Hours` 0 (SendingEnabled true at account level, quota 200 per day, rate 1 per s; the factory did not change it). So 0 SES sends.
- Bedrock: `AWS/Bedrock` `Invocations` (ModelId `eu.amazon.nova-lite-v1:0`), 2026-12-26 to 2027-01-02, daily sums: **2026-12-27: 11** (one 5-minute datapoint, 22:35 to 22:40 UTC) and **2027-01-01: 73** (hourly datapoint 15:00 UTC, i.e. the CD-3 benchmark 15:31 to 15:42 UTC, `docs/quality/011-launch-readiness/benchmark-nova-lite.md`). **2027-01-02: none.** No invocation during this T058 run (no datapoint after 2027-01-01). The 11 on 2026-12-27 are the 007 owner-approved real-Bedrock run (CD-2 of 007, `docs/quality/007-ai-import-review/bedrock-run.md`: 22:35:45 to 22:36:30 UTC, 1 import, 11 pages), which falls inside the 7-day look-back but is not 011 traffic. 011 itself: Bedrock only in the CD-3 window (73 calls, 2027-01-01), none since.
- Standing cost added by 011 on dev: 2 Lambdas, 1 mapping, 1 SQS queue, 1 route, 1 web bundle; nothing that bills when idle.

## Bundle sizes and cold starts before and after T023
Local esbuild bundle report (from `bundles.md`, minified `index.mjs`, budget 1.0 MB, reports 1.5 MB): doc-processor 3.114 to 2.817, account 1.492 to 1.210, imports 1.471 to 1.242, travel 1.235 to 0.937, rules 1.221 to 0.924, reminders 1.221 to 0.923, records 1.219 to 0.955, contacts 1.110 to 0.813, admin 1.068 to 0.786, reports 1.054 to 1.055, identity 1.040 to 0.758, pets 1.033 to 0.736, documents 1.017 to 0.753, feedback 1.007 to 0.710, platform 0.650 to 0.650 (MB).
Deployed Lambda CodeSize (zip, bytes), 010 run 2027-01-01 to now: `api-travel` 626,123 to 527,382 (-16 %), `api-records` 617,892 to 532,280 (-14 %), `api-reminders` 621,883 to 523,129 (-16 %), `api-rules` 579,034 to 480,368 (-17 %), `pet-purge-worker` 432,617 to 334,615 (-23 %); `trip-reevaluator` 538,477 to 439,628 (-18 %). Others now: account 732,894, imports 688,328, admin 418,091, contacts 407,482, documents 391,217, identity 397,656, pets 387,069, feedback 370,915, platform 326,060, reports 1,490,730, doc-processor 37,276,680 (native image function).
Web (deployed `index.html` assets): `index-*.js` 898,382 B raw (275,634 gzip) in 010, now `assets/index-C8f4IL2G.js` 695,101 raw (216,508 gzip), -22.6 % raw and -21.5 % gzip; CSS 49,791 to 50,145 raw (8,770 gzip).

Cold starts (CloudWatch Logs Insights over the REPORT lines that carry an `Init Duration`, per function). "Before" = 2026-12-26 to 2027-01-02 10:00 UTC (code from before T023, deployed 10:02 UTC); "after" = 10:03 UTC to 11:22 UTC of this run. Init Duration ms, n / mean / median / max (memory used MB, after):

| function | before n / mean / p50 / max | after n / mean / p50 / max | mem MB |
|---|---|---|---|
| api-account | 19 / 1003 / 904 / 1282 | 4 / 963 / 869 / 1191 | 160 |
| api-admin | 6 / 798 / 755 / 928 | 3 / 905 / 956 / 1030 | 142 |
| api-contacts | 7 / 698 / 650 / 892 | none | |
| api-documents | 15 / 800 / 746 / 1018 | 2 / 728 / 720 / 737 | 151 |
| api-feedback | 1 / 684 / 684 / 684 | none | |
| api-identity | 32 / 878 / 939 / 1054 | 4 / 788 / 732 / 953 | 149 |
| api-imports | 7 / 1011 / 1102 / 1153 | 5 / 840 / 832 / 900 | 175 |
| api-pets | 19 / 847 / 788 / 1117 | 5 / 893 / 799 / 1084 | 158 |
| api-platform | 22 / 555 / 582 / 667 | 2 / 486 / 484 / 487 | 120 |
| api-records | 13 / 669 / 653 / 894 | 7 / 650 / 653 / 684 | 151 |
| api-reminders | 40 / 759 / 696 / 956 | 8 / 768 / 719 / 958 | 154 |
| api-reports (new) | none | 5 / 790 / 854 / 922 | 189 |
| api-rules | 7 / 790 / 843 / 915 | 3 / 734 / 684 / 875 | 145 |
| api-travel | 4 / 840 / 765 / 1040 | 4 / 963 / 998 / 1062 | 168 |
| metrics-aggregator (new) | none | 4 / 508 / 482 / 585 | 119 |
| trip-reevaluator | 2 / 826 / 826 / 827 | 5 / 593 / 586 / 624 | 128 |

Reading: the zips are 14 to 23 % smaller and the web bundle 22 % smaller, but the Init Duration is not measurably better on the API functions: medians move between -270 ms (imports; identity -207, trip-reevaluator -240) and +233 ms (travel; admin +201), and the "after" samples hold 1 to 8 cold starts each, so the differences are inside the noise (about 150 to 200 ms between instances of the same code). No function has a median above 1.1 s before or after. Cold starts of 0.5 to 1.1 s on the API Lambdas are stable. The `api-platform` (smallest bundle, 0.65 MB) is the quickest at 0.49 to 0.58 s; `metrics-aggregator` 0.5 s. The cold start cost of the PDF route is in SC-011-002 above. A cleaner comparison needs a forced cold start per function before and after (not done: it needs a configuration change or 15 idle minutes per function and a load of calls).

## Findings
1. **Gateway throttle of the summary route is rate 0.25 / burst 2** (deployed value equals `reports.routeThrottle` in both `dev.ts` and `prod.ts`). This is intended: review finding S-1 accepted it for the MVP so the PDF route cannot starve the account concurrency of 10 (`code-review.md`, schema bound in `infra/config/schema.ts`). All callers share it: two users calling the PDF in the same 4 s window get a gateway 429 without an app body; the v1.1 trade-off is noted in `code-review.md`.
2. us-059 429 step: see "Failure" above (rate-limit window).
3. Dashboard p95 (005) fails on single outliers: see `docs/quality/010-travel-readiness/dev-verification.md`, section "Dev re-run 2027-01-02".
4. Bedrock look-back shows 11 calls on 2026-12-27 (007 approved run), outside the 011 CD-3 window but not 011 traffic.
