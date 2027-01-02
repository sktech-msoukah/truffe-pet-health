# Runbook: first prod deployment and launch (LA-12, OA-13)

Requirements: NFR-005, NFR-030, ADR-0015, ADR-0016. Executor: technical-writer (011 T053).

**Every step in this runbook is owner-only.** The orchestrator and agents never deploy prod. Prod deploys only by a manual `workflow_dispatch` of `deploy.yml` with `environment=prod`, started by `sktech-msoukah`, on `main` or a `v*` tag. A tag push deploys nothing.

Region `eu-west-1` (`us-east-1` for the EdgeCert stack only). Profiles: `<admin-profile>` (bootstrap, IAM), `<operator-profile>` (maintainer operator). Repository: `sktech-msoukah/truffe-pet-health`. Prod names use `truffe-pet-health-prod-...` and stacks `TruffePetHealth-Prod-<Stack>`.

This runbook orders the owner actions OA-1 to OA-20 of `specs/011-launch-readiness/plan.md`. Detail lives in [`platform-foundation.md`](./platform-foundation.md) (sections 4 to 6, 12, 14, 15), linked per step.

## Contents

1. Order of work
2. Pre-flight checks
3. Deploy prod
4. Post-deploy: smoke, staff admin, first rules publication
5. Rollback
6. Launch sign-off list

## 1. Order of work

| Order | OA | What | Where |
|---|---|---|---|
| 1 | OA-1 | Renew SSO, apply prod IAM, re-run Access Analyzer | section 2.1 |
| 2 | OA-2, OA-11 | Legal inputs and signed RoPA and DPIA screening | `docs/legal/`, T051, T052 |
| 3 | OA-6 | Domain, then SES ([`email-go-live.md`](./email-go-live.md)); the prod deploy needs the domain | section 2.3 |
| 4 | OA-5 | Lambda concurrency quota request | section 2.4 |
| 5 | OA-7, OA-9, OA-10 | AI limits, benchmark record, isolation risk acceptance | section 2.5 |
| 6 | OA-13 | Checks, dispatch, smoke, staff admin | sections 2 to 4 |
| 7 | OA-4 | First rules publication | section 4.3 |
| 8 | OA-12, OA-8, OA-3, OA-14 | Prod restore drill, alarms, usability, manual tests | [`restore.md`](./restore.md), section 6 |

## 2. Pre-flight checks

### 2.1 IAM for prod (OA-1)

```bash
aws sso login --profile <admin-profile>
aws sts get-caller-identity --profile <admin-profile>
bash iam/apply-iam.sh --profile <admin-profile> --envs prod --dry-run
bash iam/apply-iam.sh --profile <admin-profile> --envs prod --with-maintainer-roles [--hosted-zone-id <HOSTED_ZONE_ID>]
```

`--with-maintainer-roles` is required (011 T061, `iam-final-pass.md` D-1 and D-2): the shared operator policy and the prod boundary deployed on 2026-12-24 are older than the repo. The prod re-apply brings the boundary up to date (SEC-007-01 EEA-only Bedrock, 009 `ListUsersInGroup`; without it the prod `rules-job` fails with AccessDenied), and the flag updates the shared operator policy (007 Bedrock window switch, 011 triage steps, L-5). Then bootstrap prod (both regions) and set the prod GitHub variables as printed by the script and in `platform-foundation.md` sections 5 and 6.

**Expected**: the script prints `truffe-pet-health-prod-*` policies and the role `truffe-pet-health-github-deploy-prod`. Re-run `aws accessanalyzer validate-policy` / `aws iam simulate-custom-policy` for the policies changed since the last run (features 007 to 011).

**Rollback**: `apply-iam.sh` is idempotent; restore the previous JSON from git and re-run it.

### 2.2 Repository state

```bash
git switch main && git pull --ff-only
gh run list --repo sktech-msoukah/truffe-pet-health --workflow ci.yml --branch main --limit 1
gh run list --repo sktech-msoukah/truffe-pet-health --workflow deploy.yml --limit 3
```

**Expected**: the last CI on `main` is green; the last dev deploy is green and the AV self-test passed. Check that `infra/config/prod.ts` has `allowClockOverride: false` and that no `ALLOW_CLOCK_OVERRIDE` is set anywhere for prod:

```bash
grep -n "allowClockOverride" infra/config/prod.ts
grep -rn "ALLOW_CLOCK_OVERRIDE" infra/lib infra/config .github/workflows
```

**Expected**: `allowClockOverride: false`; no workflow or prod config sets `ALLOW_CLOCK_OVERRIDE` to true (it may appear only behind the flag in code).

### 2.3 Domain and config values

Prod synth fails without a domain (the workflow does not pass `allowNoDomain`). Check:

```bash
npm run synth:prod -w infra
```

Confirm in `infra/config/prod.ts` and `infra/config/shared.ts`: `alarmEmail` set (a mailbox you read), `domain` set, the AI limits below, `metrics.aggregator.enabled: true` (CD-1), `reports.enabled: true` (CD-2), every `alarms.*.enabled: false` unless you decided otherwise (OA-8). Email stays off until [`email-go-live.md`](./email-go-live.md) is done; the app works without it (Cognito default sender, 50 emails a day).

### 2.4 Lambda concurrency quota (OA-5)

Service Quotas is free. Request more concurrent executions (Service Quotas, AWS Lambda, "Concurrent executions", region `eu-west-1`), then check:

```bash
aws lambda get-account-settings --region eu-west-1 --profile <admin-profile> \
  --query 'AccountLimit.[ConcurrentExecutions,UnreservedConcurrentExecutions]'
```

Only after the quota is raised, approve a config pull request reserving the doc-processor concurrency (dev 5, prod 20). Never reserve below the account minimum of 10 unreserved.

### 2.5 AI settings (OA-7, OA-9, OA-10)

- Prod limits in `infra/config/prod.ts`: monthly import quota 20, cap default USD 10, cap maximum USD 20, engineering guard USD 25. Confirm with `grep -n "spend\|monthlyImportQuota" infra/config/prod.ts`.
- Bedrock model access in `eu-west-1` for `eu.amazon.nova-lite-v1:0` only ([`platform-foundation.md`](./platform-foundation.md) section 11.1).
- Bedrock **invocation logging must be off**:

  ```bash
  aws bedrock get-model-invocation-logging-configuration --region eu-west-1 --profile <admin-profile>
  ```

  **Expected**: no `loggingConfig` (empty response). If one exists, delete it: `aws bedrock delete-model-invocation-logging-configuration --region eu-west-1 --profile <admin-profile>`.
- The benchmark record exists: `docs/quality/011-launch-readiness/ai-benchmark.md` (CD-3, T041) shows Nova Lite passed. If it failed, launch with imports disabled in prod or retest (owner decision).
- The doc-processor isolation risk acceptance (ADR-0020) is signed or option A is scheduled (OA-10).

### 2.6 No rules publication or fan-out in progress

The trip re-evaluation fan-out (010) must not be mid-run when you deploy. Prod is new, so check there is nothing:

```bash
aws sqs get-queue-attributes --queue-url $(aws sqs get-queue-url --queue-name truffe-pet-health-prod-trip-reevaluation-failed --region eu-west-1 --profile <operator-profile> --query QueueUrl --output text) \
  --attribute-names ApproximateNumberOfMessages --region eu-west-1 --profile <operator-profile>
```

On a redeploy (not the first), read the [`rules.md`](./rules.md) publication status first and do not deploy while a publication or its fan-out is running.

### 2.7 Cost tags and budgets

Activate the `Project` and `Environment` cost-allocation tags ([`platform-foundation.md`](./platform-foundation.md) section 11.3). The prod budget is USD 60 a month.

## 3. Deploy prod

1. Tag the commit (marks a release, deploys nothing):

   ```bash
   git tag v<X.Y.Z> && git push origin v<X.Y.Z>
   ```

2. Dispatch (owner, signed in with `gh` as `sktech-msoukah`; nobody else re-runs it):

   ```bash
   gh workflow run deploy.yml --repo sktech-msoukah/truffe-pet-health --ref v<X.Y.Z> -f environment=prod
   gh run watch --repo sktech-msoukah/truffe-pet-health
   ```

3. Read the `oidc-claims` job: `sub` must be `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:prod`, `actor = sktech-msoukah`, `ref = refs/tags/v<X.Y.Z>`.

4. Approve the prod environment gate if GitHub asks.

**Verify**

```bash
for S in EdgeCert Foundation Web Data Messaging Auth Workflows Api Observability; do
  R=eu-west-1; [ "$S" = EdgeCert ] && R=us-east-1
  printf '%s ' $S
  aws cloudformation describe-stacks --stack-name TruffePetHealth-Prod-$S --region $R \
    --profile <operator-profile> --query 'Stacks[0].StackStatus' --output text
done
aws dynamodb describe-continuous-backups --table-name truffe-pet-health-prod-main --region eu-west-1 \
  --profile <operator-profile> --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus'
```

**Expected**: every stack `CREATE_COMPLETE` or `UPDATE_COMPLETE`. The PITR line shows `ENABLED` per the prod config (see [`restore.md`](./restore.md) section 2; CD-9 changes nothing there).

## 4. Post-deploy

### 4.1 Smoke

```bash
SMOKE_API_URL=https://api.<DOMAIN> SMOKE_WEB_URL=https://app.<DOMAIN> AWS_REGION=eu-west-1 npm run test:smoke -w tests
curl -sI https://app.<DOMAIN>/ | head -n 1
```

**Expected**: smoke passes, `HTTP/2 200`.

### 4.2 Create the staff admin with MFA

1. Sign up in the web app at `https://app.<DOMAIN>` with the owner's own account and enable the authenticator app (Settings, Security).
2. Add the group (operator profile; see [`platform-foundation.md`](./platform-foundation.md) section 20.1):

   ```bash
   POOL=$(aws cloudformation describe-stacks --stack-name TruffePetHealth-Prod-Auth --region eu-west-1 \
     --profile <operator-profile> --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text)
   aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username <username-or-sub> \
     --group-name admin --region eu-west-1 --profile <operator-profile>
   ```

3. Sign out and in. **Expected**: `/admin` opens; `GET /v1/admin/me` returns role `admin`. A 404 means TOTP is not enabled.

Also add the `rules-editor` group for whoever publishes rules.

### 4.3 First rules publication (OA-4)

Only after the EUR-Lex verification of version 2026.1 is complete (`docs/rules/2026.1-verification-worksheet.md`, T049). In prod, an MFA-enabled rules editor publishes the **verified** version. Never publish the dev synthetic content. Steps and the reference cases are in [`rules.md`](./rules.md). **Expected**: a travel check in prod returns a result for each reference case.

### 4.4 Metrics

Open the admin metrics page; goals show `not_enough_data` at first. Collection starts at the first stream batch (see [`metrics.md`](./metrics.md)).

## 5. Rollback

Follow [`platform-foundation.md`](./platform-foundation.md) section 15:

- **Code or infra**: dispatch the previous tag: `gh workflow run deploy.yml --repo sktech-msoukah/truffe-pet-health --ref v<PREVIOUS_TAG> -f environment=prod`.
- **Failed stack update**: CloudFormation rolls back by itself; read `describe-stack-events` for `TruffePetHealth-Prod-<Stack>`.
- **Bad data**: restore to a new table, never over the live one ([`restore.md`](./restore.md)).
- **Stop email**: [`email-go-live.md`](./email-go-live.md) section 8.
- **Stop imports**: set the monthly quota to 0 through the admin AI configuration ([`imports.md`](./imports.md)).
- Prod data stores use `RETAIN`: a re-create under the same names after deleting a stack needs a manual clean-up first. Ask before deleting any prod stack.

## 6. Launch sign-off list

- [ ] OA-1 IAM applied, Access Analyzer clean
- [ ] OA-2 legal texts signed, published (T051)
- [ ] OA-3 usability test done (5 users, phones)
- [ ] OA-4 rules 2026.1 verified and published
- [ ] OA-5 concurrency quota raised
- [ ] OA-6 domain and SES (email-go-live), or launch knowingly without email
- [ ] OA-7, OA-9 AI limits confirmed, benchmark record present
- [ ] OA-8 alarms decided
- [ ] OA-10, OA-11 risk acceptance, RoPA and DPIA signed
- [ ] OA-12 prod restore drill done (recommended)
- [ ] OA-13 deployed, smoke green, staff admin with MFA
- [ ] OA-14 manual tests done
- [ ] OA-15 CD-8 end-of-project dev regression run approved and recorded (T047)
- [x] OA-16 CD-4 dev restore drill and CD-5 dev load test approved and run (2027-01-01 and 2027-01-02)
- [ ] OA-17 product decisions with defaults in place reviewed (plan.md OA-17)
- [ ] OA-18 performance exceptions accepted (`/rules` LCP 4,000 ms until FU11-05; `/app` TBT margin, FU11-01), or the fix is scheduled first
- [ ] OA-19 identity for document-version restores decided (the documents KMS key denies the admin SSO role), before the prod drill
- [ ] OA-20 global summary-PDF throttle acknowledged (0.25/s, burst 2, shared by all callers; informational)
