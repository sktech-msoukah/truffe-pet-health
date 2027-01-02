# Bounded dev load test (011 T044, LA-08, CL-22, CD-5, NFR-008, NFR-001)

Dev only. Run once, pre-launch, when no prod traffic exists, after owner approval (CD-5). Report: `docs/quality/011-launch-readiness/load-test.md`.

## What it does

1. Guards (nothing is requested before they pass): `--env dev`, region `eu-west-1`, the API URL is an `execute-api` host and is exactly the `apiBaseUrl` of `<SMOKE_WEB_URL>/config.json` whose `env` is `dev`, the resolved table is `truffe-pet-health-dev-main`, no `prod` in any name.
2. Token: `startMain` of the acceptance harness (`tests/acceptance/reminders/helpers.ts`): the run's shared main user from `.tmp/acceptance-004-main-user.json`, signed in with SRP. **0 sign-ups**: without that file the tool refuses (`--allow-signup` permits 1).
3. Setup (excluded from figures): the pet "Rex" (reused, created only if absent, never deleted) and one trip to read back.
4. Mix at `--rate` requests/s (default 4), open loop, at most 4 requests in flight (semaphore; a tick with all 4 units busy is skipped and counted): 70 % reads (dashboard, calendar 60 days, records list, rabies `health-status`, travel plan view) and 30 % writes (weight add + delete, reminder create + done + delete, trip create + delete). Warm-up 120 s (excluded), then 600 s measured.
5. At the start of the measured window: 3 concurrent fake-extractor imports of 3 pages (`tests/fixtures/imports/*.png`, ClamAV scan included, no Bedrock), waited to a terminal status (at most 5 min each), then discarded; and 20 document uploads (FU6-11: `POST /v1/documents/uploads` p95), one at a time, each waited to `available` (at most 3 min) then deleted.
6. Cleanup sweep: every weight, reminder series, trip, import and document it created and could not delete inline. Leftovers are listed and make the exit code 1.

Never: Bedrock calls, SSM changes (the dev extractor must already be `fake`; the 007 acceptance helper `readExtractorMode` checks it), e-mail (no reminder reaches its send slot, the due date is 30 days ahead), prod resources.

## Hard caps (constants in `guards.ts`; flags can only lower them)

Concurrency 4. Rate 5/s. Warm-up + measure at most 900 s. Request timeout at most 30 s (default 15 s). Imports at most 3, uploads at most 20. Every wait is bounded (imports 5 min, documents 3 min); a watchdog exits the process at total + 25 min.

## Run

```bash
export AWS_PROFILE=AdministratorAccess-704031302855     # or pass --profile
export RUN_ACCEPTANCE=1                                  # optional: the tool sets it itself
export SMOKE_API_URL=<ApiUrl output>  SMOKE_WEB_URL=<WebUrl output>  AWS_REGION=eu-west-1
export ACCEPTANCE_EMAIL_BASE=<qa mailbox, local@domain>
npx tsx tools/load/run.ts --env dev --dry-run    # prints the plan, requests nothing
npx tsx tools/load/run.ts --env dev
```

Options: `--rate 4 --duration 600 --warmup 120 --concurrency 4 --timeout-ms 15000 --write-share 0.3 --imports 3 --uploads 20 --out .tmp/load --profile <aws-profile> --allow-signup --dry-run`.
Exit code 0 = run and cleanup complete, 1 = aborted or leftovers, 2 = guard refusal.

Expected: about 13 to 16 minutes, about 2,900 mix requests + about 60 import and 120 upload-flow requests. Raw results: `.tmp/load/load-<timestamp>.json` (options, every sample, the computed report, leftovers). No token, e-mail, body or presigned URL is written or printed.

## Method (profile.ts, pure, tested by `profile.test.ts`)

- Percentiles: nearest rank, over 2xx answers of the measured phase. 429 and 5xx are counted, not timed. Other 4xx are counted as `clientErrors`. Timeouts/network errors are `failures` (status 0).
- Budgets (LA-08): reads p95 <= 400 ms, writes p95 <= 800 ms, cold starts excluded. Upload-flow routes are reported per route, outside the budgets (FU6-11 compares `POST /v1/documents/uploads` p95 to the 905 ms of 006).
- Cold starts: there is no client-visible marker. A sample is a candidate when it is the first 2xx of its route or follows a gap of 5 min or more on that route; it is cold if slower than max(3 x warm median, warm median + 400 ms). An `x-cold-start` response header, if one is added, overrides this. Cold starts of the warm-up are reported separately.
- Capacity (by analysis, nothing is run at 10x): Little's law (in-flight = rate x latency, mean and p95) scaled by 10 against the account Lambda concurrency 10 minus 1 held by the aggregator poller; scaled write rate against the dev table's 8 WCU; 50 concurrent imports as waves of (50 x 3 parallel page invocations) over the available slots x the measured mean submit-to-terminal time. Assumptions are written in the report (`capacity.assumptions`).
- Expect 429s: route and account rate limits (for example the travel write scope and 120 weight writes per hour) will throttle part of the 30 % writes. They are recorded as throttles and do not enter the latency figures.

## Layout

`run.ts` runner, `profile.ts` maths, `guards.ts` caps and dev guard, `*.test.ts` unit tests, `tsconfig.json`. No package.json and no new dependency (native `fetch`; the CL-22 mention of `autocannon` is replaced by the bounded runner above because the run needs authenticated multi-step flows). Tests: `npx vitest run --root . tools/load` (also part of `npm run test:tools`).
