# Code review: 000-platform-foundation, iteration 3 (final)

- Branch: `000-platform-foundation`, scope `git diff 8901297..HEAD` (16 files, commits `47f908a`, `a17f5b1`)
- Date: 2026-12-02
- Reviewer: code-reviewer (Opus)
- Previous report: `code-review-iter-2.md` (CHANGES_REQUESTED: N-01 major [CR-05], N-02, N-03, N-04 nits)
- Standards: `aws-stack-standards`, plan.md amendments, ADR-0001 to ADR-0017

## Verdict: APPROVED

| Severity | Count (new or still open) |
|---|---|
| blocker | 0 |
| major | 0 |
| minor | 0 |
| nit | 1 (N-05, accepted follow-up) |

All four iteration-2 findings are resolved, and CR-05 is now closed. No regression found in the changed code.

## Verification run

| Check | Result |
|---|---|
| infra `vitest run test/stacks/workflows-stack.test.ts test/constructs/app-function.test.ts test/constructs/malware-scan.test.ts` | 53/53 pass |
| av-scanner `vitest run src/scan-handler.test.ts` | 25/25 pass |
| `npm run typecheck` (all workspaces) | pass (exit 0) |
| `eslint` on the 7 touched TS files | pass (exit 0, no output) |
| `CDK_DOCKER=false npx cdk synth -c env=dev --quiet` (scratch outdir) | success; `TruffePetHealth-Dev-Workflows` target read below |

Rendered target of `ScanCompletedLogRule` (`truffe-pet-health-dev-scan-completed-log`) in the dev Workflows template:

```json
"InputPathsMap": {
  "time": "$.time", "id": "$.id",
  "detail-env": "$.detail.env", "detail-bucket": "$.detail.bucket",
  "detail-status": "$.detail.status", "detail-signature": "$.detail.signature",
  "detail-engine": "$.detail.engine", "detail-dbVersion": "$.detail.dbVersion",
  "detail-scannedAt": "$.detail.scannedAt"
},
"InputTemplate": "{\"timestamp\":<time>,\"message\":\"id=<id> env=<detail-env> bucket=<detail-bucket> status=<detail-status> signature=<detail-signature> engine=<detail-engine> dbVersion=<detail-dbVersion> scannedAt=<detail-scannedAt>\"}"
```

## Status of the iteration-2 findings

| ID | Sev | Status | Evidence |
|---|---|---|---|
| N-01 (CR-05) | major | **Resolved** | See the analysis below. |
| N-02 | nit | **Resolved** | `deploy.yml:308-323`: the two `aws s3 sync` commands and the `list-objects-v2` call use `\` continuations again, one option group per line. Runbook `platform-foundation.md:590-594`: `ecr put-lifecycle-policy` is split one option per line. |
| N-03 | nit | **Resolved** | `scan-handler.ts:158-173`: the poll counts its attempts, logs `logger.warn('AV scan: clamd still reports another database after RELOAD', { expectedDbVersion, clamdDbVersion, attempts })` when it runs out, and `dbVersion = version.dbVersion ?? expectedDb` tags what clamd actually loaded. The warning holds no key or owner `sub` (the test asserts `OWNER_SUB` is absent). The test checks exactly `RELOAD_POLL_ATTEMPTS` sleeps, the `daily-27001` tag and the warning payload. The non-reload path is unchanged in behaviour. |
| N-04 | nit | **Resolved** | `malware-scan.ts:45,80-81` re-exports `SELFTEST_PREFIX` from `@truffe-pet-health/shared/events/av-metrics` (`'uploads/selftest/'`), and the now-unused `DOCUMENT_PREFIXES` import is gone. `app-function.test.ts:218-228` asserts `POWERTOOLS_METRICS_NAMESPACE === avNamespace(env)` for dev and prod. |

### N-01 analysis

1. **Shape**: the template has exactly two keys, `timestamp` and `message`, which is the format the aws-cdk-lib `aws-events-targets` README requires for a CloudWatch Logs target ("CloudWatchLogs requires a specific input template format"). `LogGroupTargetInput.fromObjectV2` in aws-cdk-lib 2.278.0 (`aws-events-targets/lib/log-group.js`) builds its input with the same `FieldAwareEventInput(obj, InputType.Object)` as `RuleTargetInput.fromObject`, so the project's custom target renders exactly what the CDK helper would. CDK's own `validateInputTemplate` rule (quote every `<...>`, `JSON.parse`, exactly the keys `timestamp` and `message`) accepts this template too.
2. **`timestamp`**: `<time>` is unquoted. EventBridge adds quotes to string variables placed outside quotes, so this renders as `"timestamp":"2026-...Z"`. The AWS input-transformation guide uses the same `"timestamp" : <timestamp>` form in its CloudWatch log group example.
3. **Placeholders inside the `message` string**: these are inserted as raw text inside the quoted string, the documented "JSON with strings and variables" case. `message` is therefore always a JSON string.
4. **Missing `detail.signature` (clean scans)**: the guide says a variable whose JSON path is not in the event "isn't created and won't appear in the output". Inside a quoted string the placeholder becomes empty text, so a clean scan logs `... status=clean signature= engine=...`. The JSON stays valid and delivery is not affected. The field is still present as an empty value, which is acceptable for an audit line. No code change is needed.
5. **No key or versionId**: neither `InputPathsMap` (keys or values) nor `InputTemplate` contains `key` or `versionId`, and the test now asserts this on both, plus on the variable names (`workflows-stack.test.ts:97-101`).
6. **Test**: `workflows-stack.test.ts:102-119` quotes the placeholders, parses the template, and asserts the keys are exactly `['message','timestamp']`, `message` is a string, and all eight `field=<...>` pairs are present. The test does what the iteration-2 fix asked for, for both dev and prod.

The optional post-deploy `filter-log-events` check (N-01 item 3) was not adopted. It stays an optional follow-up and does not block approval.

## New findings

### N-05 [nit, accepted follow-up] Unescaped `signature` inside the log message

- **Where**: `infra/lib/stacks/workflows-stack.ts:63-75`, `packages/shared/src/events/scan-completed.ts:59`.
- **Problem**: EventBridge "doesn't escape values extracted by Input Path". If `detail.signature` (taken from the clamd `FOUND` reply, validated only by length, max 256) ever contained a `"` or a `\`, the rendered `message` would be invalid JSON and that one event would fail delivery (a `FailedInvocations` with no DLQ). ClamAV signature names do not contain quotes in practice (`[A-Za-z0-9._-]`, sometimes `{}` or `()`), and the other fields are enums or schema-constrained, so the risk is very low.
- **Fix (optional)**: constrain `signature` in `ScanCompletedDetailSchema` to a safe charset such as `/^[\w.\-:{}()\/+]+$/` (or strip `"` and `\` in the scanner before publishing), and optionally add a DLQ on the log rule target.
- **Owner**: backend-developer (schema/scanner), aws-infrastructure-engineer (optional DLQ)

## Other changes reviewed (no finding)

- `docker-free.test.ts:64`: a `300_000` ms `beforeAll` timeout for the two bundled synths, documented inline. This only changes the test harness.
- `scan-handler.test.ts:550-556`: the oversize test now parses the published detail with `ScanCompletedDetailSchema` and checks the synthetic signature, which is stronger than before.
- `spec.md` PFR-007, `data-model.md` §2.2 and `plan.md`: these are documentation updates for the iteration-2 fixes (CR-04, CR-11). They match the code. Spec compliance is for spec-compliance-reviewer to confirm.
- `.factory/state.json` and the traceability matrix: these are bookkeeping changes and have no impact on the code.

## Findings by owner

| Owner | Findings |
|---|---|
| backend-developer | N-05 (nit, optional) |
| aws-infrastructure-engineer | N-05 optional DLQ |
| cicd-github-actions-engineer, technical-writer, aws-iam-security-engineer, frontend-developer, test-writer | none |

## Sources

- aws-cdk-lib 2.278.0 `node_modules/aws-cdk-lib/aws-events-targets/README.md` ("Log an event into a LogGroup") and `aws-events-targets/lib/log-group.js` (`LogGroupTargetInput.fromObjectV2`, `validateInputTemplate`)
- [Amazon EventBridge input transformation](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-transform-target-input.html): the CloudWatch log group template, the missing-path rule, the automatic quoting of string variables, and "EventBridge doesn't escape values extracted by Input Path"
