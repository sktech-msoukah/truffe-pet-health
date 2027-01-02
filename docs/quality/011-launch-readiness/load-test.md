# 011 LA-08 load test (T044, CD-5) [NFR-008] [NFR-001]

Date: 2027-01-02. Target: dev API (`TruffePetHealth-Dev-Api`, build `86545cf`). Tool: `tools/load` (this feature). Owner approval: CD-5 (one run).

## Verdict

**LA-08 met.** Reads p95 169 ms (budget 400 ms) and writes p95 238 ms (budget 800 ms), excluding cold starts, over the CL-22 month-12 peak profile. Throttles and 5xx are recorded below. Capacity at 10x and 50 concurrent imports is shown by analysis (section 5).

Two findings come with it:

1. **Dev table read capacity (dev only).** The 41 errors (40 × 500, 1 × 503) all fall in the last ~80 s of the 12-minute run. DynamoDB `ReadThrottleEvents` were 55 and 131 in those two minutes. The dev table is **provisioned** at 11 RCU (free-tier sizing, `infra/config/dev.ts`). The profile consumed about 1,000 to 1,170 RCU per minute (17 to 19.5 RCU/s), so the burst bucket ran dry after ~10 minutes. Prod uses **on-demand** (`infra/config/prod.ts`), so this limit does not exist there. No change is made to dev: raising the provisioned capacity or adding auto scaling costs money, and the profile is only a 10-minute peak.
2. **Throttles answer 500 instead of 503 (follow-up FU11-06).** `ProvisionedThroughputExceededException` and `ThrottlingException` reach the generic error handler and answer `500 INTERNAL`. They should answer `503` with `Retry-After`, in the error model. On prod (on-demand) throttling is rare, but the status code is wrong anywhere it happens. Filed as FU11-06 (backend-developer, v1.1).

## 1. Profile (CL-22)

| Item | Value |
|---|---|
| Rate | 4 requests/s open loop (month-12 peak, about 1 M requests a month, peak factor 10) |
| Duration | 120 s warm-up (excluded) + 600 s measured |
| Mix | 70 % reads (dashboard, calendar 60 days, records list, rabies health status, travel plan view), 30 % writes (weight add + delete, reminder create + done + delete, trip create + delete) |
| Imports | 3 concurrent fake-extractor imports of 3 pages each (ClamAV scan included, no Bedrock) |
| Uploads | 20 document uploads, one at a time, each waited to `available` and deleted (FU6-11) |
| Client concurrency | ≤ 4 (hard cap; account Lambda concurrency 10, shared with prod) |
| Sign-ups | 1 (the main acceptance user had been removed by the previous suite's teardown; `--allow-signup`) |
| Extractor | `fake` (SSM unchanged; no Bedrock call) |

## 2. Results, main run (`.tmp/load/load-2027-01-02T10-32-54-348Z.json`)

Warm latency over 2xx answers of the measured phase (nearest rank). 429 and 5xx are counted, not timed.

| Route | n | 2xx | 429 | 5xx | p50 | p95 | p99 (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|
| GET /v1/dashboard | 336 | 328 | 0 | 8 | 92 | 165 | 1271 |
| GET /v1/calendar | 336 | 334 | 0 | 2 | 67 | 114 | 212 |
| GET /v1/pets/{id}/records | 336 | 332 | 0 | 4 | 56 | 98 | 1302 |
| GET /v1/pets/{id}/health-status | 336 | 325 | 0 | 11 | 79 | 139 | 937 |
| GET /v1/travel-plans/{id} | 336 | 324 | 0 | 12 | 126 | 260 | 1221 |
| POST /v1/pets/{id}/weights | 103 | 24 | 79 | 0 | 87 | 119 | 142 |
| DELETE /v1/pets/{id}/weights/{id} | 24 | 24 | 0 | 0 | 78 | 111 | 128 |
| POST /v1/reminders | 103 | 64 | 39 | 0 | 84 | 149 | 252 |
| POST /v1/occurrences/{id}/done | 64 | 64 | 0 | 0 | 138 | 209 | 256 |
| DELETE /v1/reminders/{id} | 64 | 64 | 0 | 0 | 103 | 164 | 190 |
| POST /v1/travel-plans | 103 | 0 | 99 | 4 | n/a | n/a | n/a |
| POST /v1/documents/uploads (FU6-11) | 20 | 20 | 0 | 0 | 114 | 168 | 168 |
| S3 POST document | 20 | 20 | 0 | 0 | 154 | 174 | 178 |
| Document upload to `available` | 20 | 20 | 0 | 0 | 3217 | 12388 | 12388 |
| GET /v1/documents/{id} | 20 | 20 | 0 | 0 | 63 | 108 | 137 |
| DELETE /v1/documents/{id} | 20 | 20 | 0 | 0 | 238 | 313 | 394 |

- **Budgets:** reads p95 169 ms (n = 1,663) PASS; writes p95 238 ms (n = 260) PASS.
- **Totals:** 2,181 requests; 217 × 429; 41 × 5xx; 2 ticks skipped by back-pressure; 0 cold starts detected in the measured phase.
- **429s are the per-account write limits, as designed (NFR-011):** 120 weight writes/h, the reminder create limit and the travel write scope (about 40/h). One test account at 1.2 writes/s exceeds them within minutes. Real users spread over many accounts do not share these buckets.
- **p99 around 1 s on reads** coincides with the throttling window (finding 1): DynamoDB SDK retries add latency before the final 500.
- **FU6-11 closed:** `POST /v1/documents/uploads` p95 168 ms (was 905 ms on dev in 006, measured cold). The 12.4 s upload-to-available maximum is the one cold ClamAV scan.
- The 3 imports of the main run answered `409 ACKNOWLEDGEMENT_REQUIRED` (the fresh user had not acknowledged DISC-2). The tool now acknowledges it in setup, and the imports were re-measured in section 3.

## 3. Imports re-measure (`.tmp/load/load-2027-01-02T10-47-47-882Z.json`)

3 concurrent imports of 3 pages with a 1 request/s read-only background (same user, 0 sign-ups).

| Step | n | p50 | p95 (ms) |
|---|---:|---:|---:|
| POST /v1/imports | 3 | 144 | 168 |
| S3 POST import page | 9 | 55 | 203 |
| POST /v1/imports/{id}/submit | 3 | 168 | 307 |
| Submit to terminal status | 3 | 21,709 | 21,723 |

All three reached their terminal status; background reads p95 161 ms; 0 errors; cleanup complete.

## 4. Cold starts

No cold start was detected in the measured phase of the main run (candidates: first 2xx per route, or after a 5-minute idle gap, slower than max(3 × warm median, warm median + 400 ms)). One cold `POST /v1/documents/uploads` and one cold `POST /v1/imports` were seen at the start of their units. Measured cold starts per function are in `bundles.md` and the T058 dev verification.

## 5. Capacity analysis

| Question | Inputs | Result |
|---|---|---|
| **10x (10,000 MAU, 40 requests/s)** on Lambda | Little's law: measured mean concurrency 0.40 (p95 0.68) at 4 requests/s → 3.97 (p95 6.76) at 40 requests/s; available 9 (account limit 10, 1 held by the aggregator poller) | **Tight.** Fits at p95 with little headroom, and the pool is shared with dev in the one account (ADR-0016). The FU6-05 quota increase (OA-5, free) gives the margin; it costs nothing. |
| 10x on DynamoDB | ~8 writes/s and ~190 RCU/s at 10x | **Prod (on-demand): fits**, billed per request (on-demand adapts without action; ~190 RCU/s is far below the default table quota of 40,000 RCU). **Dev (provisioned 11 RCU / 8 WCU): exceeds**, as seen in finding 1; dev is not meant to carry prod load. |
| **50 concurrent imports** | 3 page invocations per import → 150 slots demanded; 9 available; mean submit-to-terminal 19.6 s | **Queues.** About 17 waves, last import terminal after ~5.6 minutes. Nothing is lost: the import worker retry model (007) keeps pages queued and the owner sees "processing". The FU6-05 quota increase shortens this in proportion. |

## 6. Cleanup

- Main run: every weight, reminder, import and document was deleted. One trip (the setup read-back trip) was left because its delete met the travel write limit (429, `retryAfter` 755 s). It was deleted by hand after the window (GET now answers 404).
- Imports re-measure: cleanup complete.
- The pet "Rex" is reused and kept. The main acceptance user is reused by later suites and removed by their teardown.

## 7. Tool changes made during the run

- `POST /v1/travel-plans` answered `400 entry_time_required`: Ireland needs `entryTime` (tapeworm window in hours). Added to both trip bodies.
- First 4xx per route is now logged with the error code and the issue paths only (no values, no personal data).
- The process now exits explicitly (SDK keep-alive sockets kept it open after cleanup).
- DISC-2 is acknowledged in setup when imports are requested.
- `autocannon` (named in CL-22) is not used: the profile needs authenticated multi-step flows (create then delete, S3 POST, polling), which native `fetch` with a semaphore covers without a new dependency.
