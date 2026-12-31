# Research: 010-travel-readiness

Short notes behind the plan decisions. Prices are eu-west-1 list prices and should be checked before go-live (011). The executors check every library API in Context7 before coding.

## R-1 Re-evaluation trigger: stream consumer versus alternatives (plan D5, CD-1)

| Option | Cost | Latency | Verdict |
|---|---|---|---|
| Lambda event source mapping on the existing main table stream, with event filters | Lambda bills only invocations. Stream `GetRecords` calls made by a Lambda trigger are not billed. Records dropped by a filter are not invoked or billed | seconds (5 s batching window) | **chosen** (CD-1 ON) |
| Write-time hooks in each writer (records, pets, identification, passport, rules) | 0 | immediate | rejected: 5 slices' write paths change, and imports and staff writes are easily missed |
| Daily scan of upcoming trips | 1 schedule plus reads of every upcoming trip | up to 24 h | rejected for data changes (FR-164 says "whenever"); kept as the optional CD-4 for time-driven changes |
| Re-evaluate on view only | 0 | on next view | rejected as the only path, because FR-164 requires a notification. It is kept as a complement (CL-15) |

Facts to verify (T030): a DynamoDB stream event source mapping allows up to 5 filters, has no `maxConcurrency` setting (that is SQS only), and runs one concurrent batch per shard with `parallelizationFactor` 1. A table of this size has 1-2 open shards (shards roll over about every 4 h, and parent and child are processed in order). So the steady-state concurrency is about 1, within the account limit of 10 (risk table in plan.md).

Filter caveat: `userIdentity` (TTL deletions) is present only on records that TTL removed. T002 and T030 confirm that the `exists: false` matcher works with the filter syntax. Otherwise the check moves to code.

## R-2 Publication fan-out: SQS versus self-invoked chain (plan D6, CD-2)

- An SQS event source mapping long-polls continuously: about 0.5-0.7 M `ReceiveMessage` calls per month per queue, measured in 004 (ADR-0003 004 amendment). With dev and prod, plus the `av-scan` pollers already using the 1 M free requests, this costs about USD 0.40-0.60 per month for the account. CD-2 stays OFF.
- An asynchronous `Invoke` (`InvocationType: 'Event'`) of the function itself, with a cursor, has these properties:
  - It is billed per invocation only.
  - Async retries (2) and an on-failure destination (SQS, no consumer) are configured with `EventInvokeConfig`.
  - It runs one execution at a time.
  - It follows the precedent of the 007 `import-worker` self-invoke (ARN built from the function name to avoid a CDK dependency cycle).
- Scale: 5,000 upcoming trips at 10x, at about 100 ms each (facts, then evaluate, then a conditional store), is about 500 s, so roughly 3 runs of 240 s. There is no need for parallelism.

## R-3 Time zones and DST (FR-167, NFR-023; plan D8, CL-06)

- Luxon `DateTime.fromObject({ … }, { zone })`:
  - For a nonexistent local time, Luxon shifts it forward. 010 detects this by comparing the round-tripped hour and minute, and refuses it with `nonexistent_local_time`.
  - For an ambiguous time (fall-back), Luxon picks the earlier offset by default, which matches OQ-12. T011 confirms both behaviours in Context7 and with tests.
- Windows are computed on epoch milliseconds (real elapsed hours), as 009 `echinococcusItem` already does. They are displayed in the destination zone.
- `parseInstant` accepts only `Z` or `±hh:mm` (CR-10). The pattern is shared in `packages/shared/src/time/instant.ts`. Tests run under `TZ=UTC` and `TZ=Pacific/Kiritimati` so that host-zone parsing is caught.
- Literal check (US-052 "DST"): entry 2027-03-29 08:00 Europe/Dublin is 07:00 UTC (IST, UTC+1, from 2027-03-28 01:00 UTC).
  - The 120 h window start is 2027-03-24 07:00 UTC, which is 07:00 GMT local.
  - The 24 h window end is 2027-03-28 07:00 UTC, which is 08:00 IST local.
  - T011 recomputes these values with Luxon before writing the case.

## R-4 Idempotency and dedupe (plan D3, D4, NFR-034)

The result hash is SHA-256 over canonical JSON. The 009 `canonicalJson` in `packages/shared/src/rules/version.ts` is reused. Each path then dedupes as follows:

- Notification id: `notificationIdAt(evaluatedAt, 'trip#<tripId>#<hash>')`, with a put condition on `attribute_not_exists`.
- Two paths seeing the same change at different times: the second finds `latest.resultHash` equal and stops before writing.
- Trip reminders: `idFromKey(sub, 'reminder', key)` plus the 004 conditional put.

## R-5 i18n weight (plan D13, FU9-06)

i18next `addResourceBundle(lng, ns, resources, deep, overwrite)` registers a namespace after init. The lazy chunk loads the FR and EN travel JSON (about 6-10 KB gzip). `useTranslation('travel')` with `react-i18next` must not suspend before the bundle is added: the route loader awaits the registration before rendering. T010 checks the API in Context7.

## R-6 Echinococcus treatment instant (FR-167, OQ-2)

005 stores `date` and `time` without a zone, so "12:00 Irish time" cannot be represented. Two readings were considered for older records:

- The destination zone: wrong for treatments given at home before travelling.
- The profile zone: chosen, because the owner records treatments where they live. The trade-off: it moves if the profile zone changes later.

New records store `timeZone` (additive, optional).

## R-7 Rabies at return (FR-160, OQ-4)

The pack holds entry rules for the destination. "Rabies at return" checks that the validity still covers the return date (009 `trv-rabies-expires-during-stay` gives `pass` with a note). 010 presents it as a separate item:

- `pass` when the return date is covered;
- `pass` plus the warning `rabies_expires_during_stay` otherwise;
- `not_required` when there is no return date.

The overall is not changed: re-entry to the origin follows the origin's rules, which are outside the pack (OQ-4).
