# Security review: 004-reminders-calendar-email (T040)

Date: 2026-12-24 · Requirements: NFR-009, NFR-011, NFR-013, NFR-014 (and FR-103, FR-105, CL-19, CL-20, CL-24, D21) · Executor: aws-iam-security-engineer · Mode: read-only (no code, IAM or AWS change)

**Verdict: CHANGES_REQUESTED.** Three small fixes are required in this slice: S-1 (R-13, with a **corrected** `aws:SourceArn` value), S-2 (R-14, a synth-time guard) and S-3 (R-15, a dead operator permission). Nothing else blocks. The public route, the clock override, the SES event trust and the PII handling all pass.

## Method

1. Read the code: `services/api/src/notifications/{unsubscribe,unsubscribe-token,ses-events,sender,sweep,sweep-handler,templates,materialise}.ts`, `platform/{secrets,rate-limit-deps}.ts`, `platform/middleware/{index,rate-limit}.ts`, `identity/mail/mailer.ts`, `reminders/handler.ts`, `apps/web/src/{pages/UnsubscribePage.tsx,api/notifications.ts}`.
2. Read the infrastructure: `infra/lib/constructs/{reminders,api-routes,env-scoped-rule}.ts`, `infra/lib/stacks/api-stack.ts`, `infra/config/{schema,dev,prod}.ts`, `iam/maintainers/maintainer-operator-policy.json`, and `iam-precheck.md` (T007).
3. Inspected the synthesized templates in `infra/cdk.out` (dev and prod, written 15:05 and 15:22, after the last edit of every source file involved): roles, inline policies, boundaries, Lambda permissions, the queue policy, the rule pattern, the schedule, the stage route settings and the route list.
4. Ran **Access Analyzer `validate-policy`** (profile `AdministratorAccess-704031302855`, eu-west-1) on the 4 synthesized prod inline policies (api-reminders, notification-sweep, ses-events, schedule role) and the 4 trust policies, with tokens resolved to literal ARNs: **0 findings**. Also validated the S-1 trust policy below: **0 findings**.
5. Checked the EventBridge Scheduler confused-deputy guidance (AWS Scheduler User Guide, "Confused deputy prevention"), which changes the R-13 value.

## Findings

| ID | Severity | Area | Finding | Owner | Blocking |
|---|---|---|---|---|---|
| S-1 | Low | Schedule role trust (R-13) | Trust has `aws:SourceAccount` only. Add `aws:SourceArn`, but **as the schedule-group ARN**, not the `schedule/...` pattern of the orchestrator notes (see below) | aws-infrastructure-engineer | yes (small) |
| S-2 | Medium | Dev allow-list (R-14) | Empty `emailAllowList` = send to everyone. One shared account (ADR-0016): SES production access and sender reputation are per account and region, so once prod leaves the sandbox, dev would mail any address that signs up on dev | aws-infrastructure-engineer | yes (small) |
| S-3 | Low | Operator policy (R-15) | `sqs:StartMessageMoveTask` on `*-notifications-failed` (and, pre-existing from 003, `*-pets-failed`) cannot work: both queues are Lambda/EventBridge failure destinations, not the redrive DLQ of an SQS source queue | aws-iam-security-engineer (+ technical-writer, runbook §6.5) | yes (IAM-only edit) |
| S-4 | Low | ses-events least privilege | `dynamodb:UpdateItem` on the whole main table. The code only touches `USER#*`/`PROFILE` | aws-infrastructure-engineer | no |
| S-5 | Low | Unsubscribe rate limit | `unsubscribe-ip` keys on the /24 (IPv4) or /64 (IPv6) prefix. RFC 8058 one-click POSTs come from the mailbox provider's servers, so many users share a few prefixes: 30/h per prefix may refuse real unsubscribes at volume | backend-developer | no (ENV-BLOCKED until SES, OQ-1) |
| S-6 | Low | Route throttle | Throttle rate 1 / burst 5 is one bucket for the route across all callers, so one client can keep legitimate unsubscribes at 429. Users can still unsubscribe in settings | accepted | no |
| S-7 | Info | Token lifetime | No expiry (OQ-7, by spec). In practice the token cannot be revoked either: rotating `api/email-hmac-key` also re-keys `email-lookup` (GSI2 `EMAIL#`, `SIGNUP#`) and `rate-subject` | accepted; future: per-user epoch or own key | no |
| S-8 | Low | PII at rest | `notifications-failed` keeps failed SES events (recipient addresses, mail headers) for 14 days. SSE-SQS, TLS-only, and only maintainer operators can read | technical-writer (privacy register, runbook) | no |
| S-9 | Low | Web unsubscribe page | The page POSTs on load, so link scanners that run JavaScript can unsubscribe the user (reversible, by spec CL-20). The `#t=` fragment stays in the address bar and history | frontend-developer | no |
| S-10 | Info | Dev-only invoke paths | The dev deploy role and the operators can invoke `ses-events` (a forged bounce) and the sweep `test` mode (`capture` returns rendered emails with pet names and item titles) in dev. Prod has neither: no deploy-role invoke, and no `ALLOW_CLOCK_OVERRIDE` | accepted (already noted in T007) | no |

### S-1 detail (R-13): use the schedule-group ARN

AWS states that Scheduler sets `aws:SourceArn` to the **schedule group** ARN, and warns: "Do not scope the `aws:SourceArn` statement to a specific schedule or a schedule name prefix." The value proposed in the orchestrator notes, `arn:aws:scheduler:eu-west-1:<acct>:schedule/truffe-pet-health-<env>-jobs/*`, would never match. AssumeRole would then fail and the sweep would stop running, failing closed and silently until the CD-2 lag alarm fires.

Required change in `infra/lib/constructs/reminders.ts` (`SweepScheduleRole`):

```ts
conditions: {
  StringEquals: {
    'aws:SourceAccount': config.account,
    'aws:SourceArn': stack.formatArn({
      service: 'scheduler', resource: 'schedule-group',
      resourceName: resourceName(config, JOBS_SCHEDULE_GROUP_NAME), // truffe-pet-health-<env>-jobs
    }),
  },
},
```

Rendered: `arn:aws:scheduler:eu-west-1:<acct>:schedule-group/truffe-pet-health-<env>-jobs`. Add an assertion to `infra/test/constructs/reminders.test.ts`. The trust validated with 0 Access Analyzer findings. No IAM JSON change is needed: CFN part 4 already allows `iam:UpdateAssumeRolePolicy` on `role/truffe-pet-health-<env>-*`. Separately (Info, not in scope): the 002 `account-jobs` schedule uses the CDK default target role; apply the same pattern when it is next touched.

### S-2 detail (R-14): decision

**Decision: keep the mailer semantics ("empty = everyone") and require a non-empty allow-list for any non-prod env that has an SES identity, checked at synth.** Do not switch dev to "empty = nobody" at runtime. The reasons:

- The mailer is shared with the 001/002 security and account emails. An env-dependent meaning of the same variable would silently drop those emails in dev and is harder to reason about than one rule.
- A synth-time failure is deterministic, cannot be forgotten, and costs nothing while dev has no identity (today: no domain, `fallbackFromEmail` unset, so no `ses:SendEmail` grant is synthesized and no mail can leave).
- It converts the runbook checklist item "set the allow-list" (T041, SES enablement for OQ-1) into an enforced guard.

Required change: a refinement where the domain mode is known (the resolved config or `app-builder.ts`). If `envName !== 'prod'` and an SES identity will be created (domain mode, or `fallbackFromEmail` set), then `emailAllowList` must be non-empty, otherwise throw with the message `[NFR-014] emailAllowList must be set for <env> when an SES identity exists (shared account, ADR-0016)`. Add a test for the domain-mode dev synth (`synth:domain` context) both with and without an allow-list. The runbook SES checklist then refers to the guard.

### S-3 detail (R-15)

`StartMessageMoveTask` only supports sources that are the DLQ of another SQS queue. Failure destinations of Lambda (on-failure) and EventBridge (target DLQ) are not supported. The permission is dead, and least privilege says remove it.

Required change in `iam/maintainers/maintainer-operator-policy.json`: keep `DeadLetterQueueRedriveBothEnvs` (move-task actions) on `truffe-pet-health-*-dlq` only. Add `FailureQueueTriageBothEnvs` with `sqs:ReceiveMessage` and `sqs:DeleteMessage` on `*-pets-failed` and `*-notifications-failed`. The operator policy has 511 bytes left, and this split adds about 150 to 200 bytes. Re-run the size check (`apply-iam.sh --dry-run`) and Access Analyzer, and add a README changelog line.

Replay of a failed `ses-events` record: the message body is the Lambda invocation record, and `requestPayload` is the original event. The runbook (§6.5) should say that replay means invoking `ses-events` with that payload. In prod nobody holds that invoke today. Two options:
- (a) add `function:truffe-pet-health-*-ses-events` to `InvokeMaintenanceFunctions`. Operators are MFA-gated and the writes are idempotent, but this lets an operator forge a bounce.
- (b) accept that a missed suppression is caught by the next bounce or complaint, and by SES's own handling.

**Recommended: (b) for now**, documented in the runbook, and revisited at SES enablement.

## Area results

### 1. Public unsubscribe route: PASS

| Check | Evidence | Result |
|---|---|---|
| Token construction | `base64url(JSON {v:1, sub, p:'reminders', iat}) . base64url(HMAC-SHA-256)`. The key is the HKDF-SHA-256 subkey `unsubscribe` of `api/email-hmac-key` (`secrets.ts derive`), separate from `email-lookup`, `rate-subject` and `deletion-evidence`. Verification: length ≤ 1024, exactly 2 parts, strict base64url alphabet, constant-time `timingSafeEqual` after a length check, then `v`, `p`, non-empty `sub` and finite `iat`. It never throws on input | pass |
| Binding to sub | `sub` sits inside the signed payload, and the effect is keyed only by `keys.userProfile(claims.sub)`. A token cannot be re-pointed to another account | pass |
| Expiry | None, by spec (OQ-7, CL-20). See S-7 | accepted |
| Oracle | Unknown, deleted and already-unsubscribed accounts all return the same `200 {status:'unsubscribed'}`: both conditional updates fail on `attribute_exists(PK)` or the flag, and `false` is returned. Bad format or bad signature returns 400 `invalid_token`, by spec. It reveals only that the signature is wrong, which an attacker already knows. The audit write runs only on a real change, a small timing difference that only the token holder can observe | pass |
| Rate limit | `unsubscribe-ip` 30/h (HMAC `rate-subject` hash of the IP prefix, nothing raw stored). It runs after `validate`, so malformed tokens are refused before any DynamoDB or SSM call, and well-formed tokens are counted before the HMAC check. It fails open on a DynamoDB error, backed by the route throttle `POST /v1/email/unsubscribe` rate 1 / burst 5, confirmed in the synthesized prod stage. `initRateLimitDeps()` is called at load in `reminders/handler.ts`. See S-5, S-6 | pass |
| GET not routed | The synthesized prod API has 72 routes. Only `POST /v1/email/unsubscribe` (`AuthorizationType: NONE`) matches, with no `ANY` or `$default`. `PUBLIC_ROUTES` holds only the POST key (the test asserts `GET` is not public). The in-Lambda router returns 405 for GET (`handler.test.ts`) | pass |
| Body | Only an empty body, `{}`, or `List-Unsubscribe=One-Click` (strict schemas). Anything else returns 400 | pass |
| Token in logs | The access log format has `routeKey` and no path or query. No `rawQueryString`/`rawPath` logging in `platform/`. Powertools `logEvent` off. `EmailRemindersUnsubscribed` carries no sub or token. The web link uses the fragment (`#t=`), never sent to CloudFront. Referrer-Policy is `strict-origin-when-cross-origin` | pass |

### 2. Dev clock override: PASS

- Config: `prod.ts allowClockOverride: false`, and `schema.ts` `superRefine` rejects `true` for prod (synth fails).
- Infrastructure: `reminders.ts` and `account.ts` add `ALLOW_CLOCK_OVERRIDE: 'true'` only when the flag is set (absent otherwise, never `"false"`).
- Synthesized templates: **0** occurrences of `ALLOW_CLOCK_OVERRIDE` in all 8 prod templates. 2 in dev (`notification-sweep`, `account-jobs`). The prod sweep env was checked key by key.
- Code: `testSweep` throws `Sweep test mode is disabled in this environment` unless `process.env.ALLOW_CLOCK_OVERRIDE === 'true'` (strict equality). `run` and `probe` never read `asOf`.
- Tests: `infra/test/constructs/reminders.test.ts` asserts the variable is absent from the whole prod template, and `workflows-stack.test.ts` does the same for `account-jobs`.

### 3. SES event trust: PASS

- Rule `truffe-pet-health-<env>-ses-events` (built only through `EnvScopedRule`, which fails synth without an env matcher): `source: aws.ses`, the 2 detail-types, `detail.mail.tags.ses:configuration-set: [truffe-pet-health-<env>-default]`. The dev and prod patterns are disjoint on the shared default bus. Sources starting with `aws.` cannot be sent through `PutEvents`, so the rule only receives real SES events.
- Handler: strict Zod parse, then `SES_CONFIGURATION_SET` (set by CDK to the env set) must be in the tags, otherwise the event is ignored. A missing env variable also means ignored (fail closed). Transient bounces are ignored. The GSI2 lookup takes only `USER#…/PROFILE` items, and the update is conditional on `attribute_exists(PK) AND GSI2PK = :g` (no stale-index write).
- Invoke surface: the Lambda permission allows `events.amazonaws.com` with `SourceArn` = the rule ARN only. The queue policy allows `SendMessage` from `events.amazonaws.com` with `aws:SourceArn` = the rule ARN, plus a TLS deny. In dev the deploy role and the operators can also invoke (S-10).

### 4. PII in logs and emails: PASS

- Addresses: `ses-events` logs counts and reasons only, and hashes addresses with `email-lookup` before the query. The mailer never logs the recipient (`SecurityEmailSkipped`/`Failed` carry the template and reason). The sender, sweep and materialise logs carry counts, status, error names and opaque ids (`petId`, `seriesId`, `seq`), never the sub, an address, a title or a pet name. The rate-limit table holds HMAC subjects only, and the audit row stores `sourceIpHash` only.
- Email body (CL-19): greeting, pet name, item title, due date, time and state, links to `/app/calendar?occurrence=<id>`, settings and unsubscribe. No notes, owner address, phone, vet contact or document content. The subject comes from the catalogue (no user text, no header injection). Every user value is HTML-escaped (`escapeHtml`) and URL parts are `encodeURIComponent`-ed. `List-Unsubscribe` is emitted only when the API base is set (R-12). Tags `kind` and `env` hold no personal data.
- Residual: S-8 (DLQ retention) and S-10 (dev capture).

### 5. Least privilege of the new roles: PASS (with S-1, S-4)

Synthesized prod, with Access Analyzer 0 findings on each.

| Role | Statements (beyond `AWSLambdaBasicExecutionRole`, X-Ray `Put*` on `*`) | Boundary | Assessment |
|---|---|---|---|
| api-reminders | main table + `index/GSI1` only (literal ARNs, no `index/*`, no GSI2 or LSI1): Get, BatchGet, Query, Put, Update, Delete, BatchWrite, ConditionCheck. Audit: `PutItem` on the table ARN. SSM `GetParameter` on `api/cursor-hmac-key` and `api/email-hmac-key` | env boundary | tight. No Scan or PartiQL (also denied by the boundary) |
| notification-sweep | main + GSI1 + GSI2: Get, BatchGet, Query, Put, Update, Delete, BatchWrite (no ConditionCheck, and none is used). `cognito-idp:AdminGetUser` on the env pool ARN. SSM `GetParameter(s)` on `messaging/from-email`, `messaging/configuration-set-name`, `api/email-hmac-key`. `ses:SendEmail` on identity + configuration-set ARN **only when an identity exists** (absent from both synths today) | env boundary | tight for its job (the sender writes markers, entries and notifications) |
| ses-events | `Query` on `index/GSI2` only. `UpdateItem` on the main table. SSM `GetParameter` on `api/email-hmac-key`. SQS Send, GetAttributes, GetUrl on `notifications-failed` (on-failure destination) | env boundary | tight. S-4: optional `ForAllValues:StringLike dynamodb:LeadingKeys ["USER#*"]` on the UpdateItem (same pattern as `api-admin`) |
| sweep schedule role | `lambda:InvokeFunction` on the sweep function ARN and `:*`. Trust `scheduler.amazonaws.com` with `aws:SourceAccount` | env boundary | S-1 |

All 4 roles carry the env permissions boundary. There is no `iam.User`, no access key and no `*` action. The boundary headroom (60/95) and the CFN execution policies are unchanged.

## Hand-offs

- **aws-infrastructure-engineer**: S-1 (trust `aws:SourceArn` = schedule-group ARN, plus a test), S-2 (synth guard plus tests). Optional: S-4.
- **aws-iam-security-engineer**: S-3 (operator policy split, size check, Access Analyzer, README changelog).
- **technical-writer**: runbook §6.5 (no move task; replay option (b)), SES checklist refers to the S-2 guard, S-8 in the privacy register.
- **backend-developer** (follow-up, after OQ-1): S-5, e.g. watch 429s on the route, and consider keying the limit on the token `sub` after the signature check.
- **frontend-developer** (follow-up): S-9, `history.replaceState` to strip the fragment after reading it.

---

## Round 2 (fixes 6150881..774e17f)

**Verdict: CHANGES_REQUESTED (one small, blocking fix: S-11).** S-1, S-3, S-4 and S-9 are fixed and verified. The S-2 guard is correct, but it now fails the CI synth `npm run synth:all` (S-11). The fix is a few lines in the infra config or the npm script. No IAM JSON change is needed.

### Results

| ID | Result | Evidence |
|---|---|---|
| S-1 | **Fixed** | `reminders.ts`: the trust has `StringEquals` with `aws:SourceAccount` and `aws:SourceArn` = `stack.formatArn({service:'scheduler', resource:'schedule-group', resourceName: <prefix>-jobs})`. Fresh dev synth (`TruffePetHealth-Dev-Workflows`, `RemindersSweepScheduleRoleE28DC48A`): `arn:aws:scheduler:eu-west-1:<acct>:schedule-group/truffe-pet-health-dev-jobs`, which matches the `GroupName` of `RemindersSweepScheduleB7315F10` and the `JobsScheduleGroup` in Foundation. The env boundary is still attached. Test `[S-1]` runs in the 3 synth modes and asserts both keys, the group ARN, and that no `schedule/<prefix>` ARN is used |
| S-2 | **Fixed, with a regression (S-11)** | `resolveConfig` throws `ConfigError` when `envName !== 'prod'`, an identity exists (resolved `domain`, from context or `shared.ts`, or `fallbackFromEmail` from context or the env file) and `emailAllowList` is empty. It runs before any construct is built, so it is deterministic. 5 tests: domain plus empty list throws, fallback sender plus empty list throws, domain plus list passes, no identity passes, prod is exempt. The message does not carry the `[NFR-014]` / ADR-0016 reference I suggested (cosmetic, optional). Runbook `notifications.md` §SES step 5 still describes the allow-list as a manual step. Add "enforced at synth (S-2)" when S-11 is fixed (technical-writer, optional) |
| S-3 | **Fixed** | `DeadLetterQueueRedriveBothEnvs` (receive, delete, move tasks) now covers only `truffe-pet-health-*-dlq`. New `FailureQueueTriageBothEnvs` (`ReceiveMessage`, `DeleteMessage`, `GetQueueAttributes`) covers `*-pets-failed` and `*-notifications-failed`. No `ses-events` invoke was added (option (b)). Checked locally: valid JSON, `Version` 2012-10-17, 20 unique Sids, 5,775 characters rendered without whitespace (369 left of 6,144), which matches the README. Access Analyzer: the IAM engineer reports **0 findings** (README changelog, 2026-12-24). My re-run in this round was **not possible**: the SSO token of `AdministratorAccess-704031302855` has expired. Re-run it before `apply-iam.sh --with-maintainer-roles` (MANUAL). Follow-up R-17 (`export-failed` triage) is recorded |
| S-4 | **Fixed** | Synthesized `RemindersSesEventsFunctionServiceRoleDefaultPolicy`: `dynamodb:UpdateItem` on the main table with `ForAllValues:StringLike dynamodb:LeadingKeys ["USER#*"]` and `Null dynamodb:LeadingKeys false`. This is the only UpdateItem statement (test `[S-4]`). The handler `suppress()` updates `Key {PK: <USER#sub from the GSI2 match>, SK: 'PROFILE'}`, and `findProfileKey` keeps only items where `PK` starts with `USER#` and `SK = PROFILE`. The PROFILE update is still allowed, and no other partition can be written. The `Query` on `index/GSI2` is unchanged and needs no LeadingKeys condition (the key is `EMAIL#<hmac>`) |
| S-9 | **Fixed (frontend), with the residual risk accepted as a product choice** | `UnsubscribePage.tsx`: the token is read once into state, then `history.replaceState` drops the fragment and keeps the path and query. The POST runs only after `UNSUBSCRIBE_DELAY_MS` = 1,000 ms in a **visible** tab. The timer is cancelled when the tab is hidden and re-armed when it is visible again, `started` makes it run once, and the cleanup clears the timer and the listener. Tests: `[S-9]` fragment removal with the path kept, and no POST while hidden then one POST when visible. Residual risk: a scanner that runs JS in a visible tab can still unsubscribe. It is recorded as **R-18** in `orchestrator-notes.md` (owner decision: keep one-click, FR-103/US-037, or switch to a confirm button). The impact is low: it only switches reminder emails off, the user can switch them back on, and the account is not affected |
| Sender/sweep fixes | **No new IAM impact** | `parkFailedGroup` (sender.ts) runs only `UpdateCommand` on `USER#<sub>` / entry SK, conditioned on status, the GSI2 read partition, the window and `groupFailures`, with `ReturnValuesOnConditionCheckFailure: ALL_OLD` (no extra permission). The fallback `finaliseSenderError` is also an UpdateItem. Across sender.ts and sweep.ts, the commands are Get (incl. ConsistentRead), BatchGet, Put, Update, Query on GSI2, and `AdminGetUser`. All of them are already in the sweep grant (Get, BatchGet, Query, Put, Update, Delete, BatchWrite on main, GSI1 and GSI2). There is no Scan, no TransactWrite and no ConditionCheck. The sweep role and the boundary need no change. Logs: `parkGroup` results are counts only |

### New finding

| ID | Severity | Area | Finding | Owner | Blocking |
|---|---|---|---|---|---|
| S-11 | Medium (CI break) | S-2 guard vs `synth:domain` | `infra/config/dev.ts` ships `emailAllowList: []`. `npm run synth:domain -w infra` (`-c env=dev -c domainName=example.org ...`), which is part of `synth:all` and run by `ci.yml` "CDK synth (dev, prod, domain) with cdk-nag", now throws `TruffePetHealth-Dev has an SES identity ... but an empty emailAllowList`. This was reproduced by calling `resolveConfig` with that exact context. The unit tests pass only because `test/helpers/synth.ts` injects `qa@allowlist.test`. The guard works as designed, but the shipped tooling does not satisfy it | aws-infrastructure-engineer | **yes** |

Required fix for S-11 (either option keeps the guard intact):
- (a) **Preferred:** add an optional context override `emailAllowList` (a comma-separated list, each entry validated with the schema's string rule) in `resolveConfig`, read before the guard. Append `-c emailAllowList=qa@example.org` to the `synth:domain` script. `deploy.yml` passes only `env`, `qualifier`, `appVersion` and `dockerCache`, so CI deploys cannot use it, and a local override can only make the list non-empty, which is the purpose of the guard.
- (b) Alternatively, set `emailAllowList` in `infra/config/dev.ts` to the owner's test address now. This fails closed and is inert until SES is enabled, but it puts an address in a public repo. Not recommended (public repo).

Then run `npm run synth:all` and `node scripts/check-bundles.mjs` on a clean `cdk.out`. Add a config test for the override (a valid list passes the guard, an empty value is rejected or ignored).

### Validation in this round

- Fresh dev `cdk.out` (8 templates) read directly for S-1 and S-4.
- Operator policy: JSON, Version, Sids, size checked locally.
- Access Analyzer `validate-policy`: **skipped (SSO token expired)**. I ran it on the operator policy, the new trust (`AWS::IAM::AssumeRolePolicyDocument`) and the ses-events statement, and all 3 calls failed with `Token has expired and refresh failed`. I made no AWS changes.

### Hand-offs (round 2)

- **aws-infrastructure-engineer:** S-11 (context override plus `synth:domain` script plus test). Optional: add the `[NFR-014]`/ADR-0016 reference to the S-2 message.
- **Owner (MANUAL):** `aws sso login --profile AdministratorAccess-704031302855`, then re-run Access Analyzer on the rendered operator policy and apply it with `iam/apply-iam.sh --with-maintainer-roles`. Decide R-18 at the end of the project.
- **technical-writer (optional):** in the runbook `notifications.md` SES checklist step 5, say that the allow-list is enforced at synth (S-2).

Round 3 can be limited to S-11: re-check the config diff, the npm script and a green `synth:all`.

---

## Round 3 (S-11 fix, commit 5beea24)

**Verdict: APPROVED.** S-11 is resolved. All findings that had to be fixed in this slice (S-1, S-2, S-3, S-4, S-11) are closed. S-9 is closed on the frontend, and its residual risk is the owner's product decision R-18. The non-blocking follow-ups from rounds 1 and 2 still apply (S-5, S-8, R-17, and the S-3 Access Analyzer re-run before applying the policy).

| Check | Result | Evidence |
|---|---|---|
| Override is local-only | pass | `emailAllowList` is a new key in `CONTEXT_KEYS`, read only through `contextString`. It does not appear in `infra/cdk.json`, `cdk.context.json` or any workflow. `deploy.yml` passes only `-c env`, `-c qualifier`, `-c appVersion` and `-c dockerCache` (lines 272-275). The only user is the `synth:domain` npm script (`-c emailAllowList=qa@allowlist.test`, a reserved `.test` domain, CI synth only, never deployed) |
| Entries validated | pass | `contextEmailAllowList` splits on commas, trims, and drops blank entries. Each entry is parsed with the email schema of `fallbackFromEmail` (`unwrap()`), so one bad entry throws `ConfigError` naming `context "emailAllowList"` (tested with `ok@…,not-an-email`). The resolved list replaces the config list and is returned in `ResolvedConfig.emailAllowList`, so the Lambdas get the same value the guard checked |
| Guard still fails without a list | pass | Checked again with `resolveConfig` on the shipped `dev.ts` (`[]`). Domain mode with no override: throws. Domain mode with a blank override `' , '`: throws (a blank override falls back to the empty config list). `fallbackFromEmail` with no override: throws. Domain mode with `qa@allowlist.test`: passes. The message now cites `[NFR-014]`, ADR-0016 and the override (tested) |
| Fail direction | pass | The override can only supply a non-empty list, so recipients can only be narrowed. It also works for prod, where a local override would only restrict prod recipients (fail closed). This is acceptable |
| Runbook | pass | Step 5 of the SES checklist in `notifications.md` says the guard is enforced at synth and that the override is local-only and never used by `deploy.yml` |
| CI | pass (orchestrator) | On a clean `cdk.out`: `npm run synth:all` exits 0, check-bundles imports 23 bundles cleanly, and the full suite, lint and typecheck pass (reported by the orchestrator, not re-run here) |

**Access Analyzer:** I still could not re-run it. The SSO session of `AdministratorAccess-704031302855` has expired. For S-3, this review relies on the IAM engineer's recorded run (`iam/README.md` changelog, 2026-12-24: `validate-policy` IDENTITY_POLICY on the rendered operator policy, **no findings**) and on my local checks (JSON, Version, 20 unique Sids, 5,775 / 6,144 characters). The S-1 trust and the S-4 statement are small CDK-synthesized documents, matching the round-1 patterns, which validated with 0 findings. **Owner, before applying:** run `aws sso login`, re-run `validate-policy` on the rendered operator policy, then run `iam/apply-iam.sh --with-maintainer-roles`.
