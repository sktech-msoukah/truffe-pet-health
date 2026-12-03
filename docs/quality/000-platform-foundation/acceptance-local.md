# Local acceptance: 000-platform-foundation (T080)

**Date**: 2026-12-02. **Branch**: `000-platform-foundation`. **Executor**: qa-acceptance-tester.
**Target**: local. **Not verified against AWS.** No deployed environment exists yet, so SC-006, SC-007 and SC-009 are pending (T082/T083).
**Scope**: PLT-01, PLT-03, PLT-08, PLT-10, SC-001 to SC-005 and SC-008, plus the runbook review against PFR-025 and the requirements checklist.

The commands were run by the orchestrator. T080 did not re-run them. This report records their results and reviews the evidence.

## 1. Environment

| Item | Value |
|---|---|
| Install | clean `rm -rf node_modules`, then `npm ci` |
| AWS credentials | none (`AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` pointed at nonexistent files, empty `AWS_*` keys) |
| Docker | not installed (`docker: command not found`), `CDK_DOCKER=false` |
| Node | 22 or later |
| Browsers | Playwright Chromium, Firefox, WebKit, plus the `mobile-320` project, against a local `vite preview` |

## 2. Commands, results and timing

Timings are cumulative from the start of `npm ci`.

| Command | Result | Cumulative time |
|---|---|---|
| `npm ci` | exit 0 | 65 s |
| `npm run lint` | exit 0 | 143 s |
| `npm run typecheck` | exit 0 | 175 s |
| `npm test` | exit 0, 1273 tests passed, 0 failed | 402 s |
| `npm run synth` (dev) | exit 0 | 442 s (7 min 22 s) in total |
| `npm run synth:all` (dev, prod with `allowNoDomain`, dev with domain) | exit 0, 0 AwsSolutions (cdk-nag) findings | not timed separately |
| `npm run test:e2e -w tests -- --project=chromium --project=firefox --project=mobile-320` | 60 passed, 0 axe violations | 1.6 min |
| `npm run test:e2e -w tests -- --project=webkit` | 15 passed, 5 skipped, 0 axe violations | 39.6 s |

`npm test` per workspace:

| Workspace | Tests |
|---|---|
| `apps/web` | 105 |
| `services/api` | 124 |
| `services/av-scanner` | 180 |
| `packages/shared` | 171 |
| `infra` | 594 |
| `tests` | 99 |
| **Total** | **1273 passed, 0 failed** |

The 5 skipped WebKit tests are the keyboard Tab-order tests. They are skipped on purpose in `tests/e2e/shell.a11y.spec.ts:86` (`WebKit Tab skips links by default`). Safari does not Tab to links by default. The same tests run on Chromium, Firefox and mobile-320.

## 3. Success criteria

| SC | Criterion | Status | Evidence |
|---|---|---|---|
| SC-001 | Local gates in under 10 min without credentials or Docker | **met** | `npm ci` + lint + typecheck + test + synth = 442 s (7 min 22 s), no credentials, no Docker |
| SC-002 | 100% of roles carry the boundary, 0 Scan/PartiQL statements | **met** | `infra/test/invariants.test.ts`: `[NFR-013] [PFR-002] every AWS::IAM::Role (incl. CDK custom-resource provider roles) has the env permissions boundary` and `[PFR-012] no IAM or resource-policy statement allows dynamodb:Scan, PartiQL, dynamodb:* or Action "*"`. Both run through `describe.each(MODES)` (line 130), so they cover every synthesised mode |
| SC-003 | 100% of non-public routes use JWT, exactly 1 public route | **met** | `infra/test/stacks/api-stack.test.ts`: `[PFR-013] [NFR-009] GET /v1/health is public, whoami and every other route use the JWT authorizer` and `[PFR-013] [NFR-009] every JWT route references the single authorizer by logical id`. `infra/test/constructs/api-routes.test.ts`: `[PLT-04] [PFR-013] PUBLIC_ROUTES lists only GET /v1/health`, `[PLT-04] [PFR-013] [NFR-009] every route not in PUBLIC_ROUTES gets the authorizer`, `... public: true is requested for a non-listed route` (throws) |
| SC-004 | 100% of log groups at 30 days, 0 `Custom::LogRetention` | **met** | `infra/test/invariants.test.ts`: `[NFR-031] every AWS::Logs::LogGroup keeps 30 days and no Custom::LogRetention exists` |
| SC-005 | Dev DynamoDB at most 25 RCU and 25 WCU, 0 auto-scaling | **met** | `infra/test/invariants.test.ts`: `[NFR-020] DynamoDB: no auto scaling anywhere; dev stays within the 25 RCU / 25 WCU free tier` |
| SC-006 | EICAR self-test PASS within 5 min of a dev deploy | **pending deploy** (T082/T083) | needs AWS, the owner's bootstrap and published virus definitions |
| SC-007 | Smoke suite green on dev | **pending deploy** (T082/T083) | the suite exists (`tests/smoke/platform.smoke.test.ts`) and its contract test passes. It has not run against a deployed URL |
| SC-008 | 0 axe violations in 3 browsers at 320 px and 1280 px | **met locally** | `tests/e2e/shell.a11y.spec.ts` (`PFR-020 NFR-024 SC-008 axe: ...`): Chromium, Firefox and mobile-320 60 passed, WebKit 15 passed, 0 violations. This ran against a local preview. CI runs the four projects again (`e2e (webkit)` etc.) |
| SC-009 | Dev cost at most USD 3/month | **pending deploy** (T083) | needs a deployed dev and 7 days of Cost Explorer data |

## 4. Scenario status for the stories in scope

| Story | Status | Notes |
|---|---|---|
| PLT-01 (4 scenarios) | met | Scenario 1 by the six-workspace gates. Scenario 2 by `npm run synth` exit 0 plus the cdk-nag invariant test. Scenario 3 by `synth:prod` (override) exit 0 and the infra config tests for the error. Scenario 4 by the infra config qualifier tests |
| PLT-03 (5 scenarios) | met locally, headers and `config.json` pending deploy | deep links, language switch, keyboard and axe by Playwright and `apps/web` tests. The security headers are asserted in `tests/contract/smoke-http.test.ts` against the response-headers policy and will be re-checked live by the smoke suite |
| PLT-08 (3 scenarios) | met | `tests/contract/workflows.test.ts`: `[PLT-08] push deploys main only and never tags`, `[PLT-08] guard-prod has no permissions and no AWS credential step`, `[PLT-08] the three owner/dispatch checks are built from expressions`, `[PLT-08] the script fails on each check and on a ref outside main or v* tags`, `[PLT-08] the owner literal matches the workflow PROD_OWNER`, `[PLT-08] test, oidc-claims and deploy all depend on guard-prod`, `[PLT-08] only the deploy job requests AWS credentials`. The prod trust policy was not simulated (no AWS) |
| PLT-10 (2 scenarios) | met, with the gaps in section 5 | review below |

## 5. Runbook review (PFR-025)

File: `docs/runbooks/platform-foundation.md` (18 sections).

### 5.1 PFR-025 coverage

| PFR-025 topic | Section | Result |
|---|---|---|
| Prerequisites | 2 | present |
| `apply-iam.sh` with and without `--hosted-zone-id` | 4 | present. Flags match `iam/apply-iam.sh` (`--profile`, `--hosted-zone-id`, `--with-maintainer-roles`, `--with-secrets`, `--dry-run`) |
| Bootstrap per qualifier in eu-west-1 and us-east-1 | 5 | present, `tphdev`/`tphprod`, 4 toolkit stacks |
| GitHub environments and variables | 6.1 (and 6.2 branch protection) | present. The three variable names match the guard step in `deploy.yml` (`AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`, `CDK_QUALIFIER`) |
| First dev deploy | 8 | present. Job order and `cdk deploy` arguments match `deploy.yml` (`-c env -c qualifier -c appVersion -c dockerCache=gha`, 90 min timeout) |
| OIDC `sub` verification | 9 | present, matches the `oidc-claims` job and `iam/github-actions/trust-policy-<env>.json` |
| First-deploy AccessDenied procedure (CF-2) | 18 | present: 18.1 find the action, 18.2 map to a statement, 18.3 relax one Sid, 18.4 re-apply and redeploy, 18.5 changelog. Sid names and part numbers were checked against `iam/cdk/cfn-execution-policy-dev-*.json` and are correct (`KmsCreateEnvKey` in part 1, `HttpApiManageEnvApi`, `CognitoCreateEnvPool`, `AcmRequestEnvCertificate`, `BudgetsOfEnv` in part 3, `ResolveEnvStackOutputs` in part 4) |
| Lambda concurrency quota check | 3.1 | present |
| Domain name and zone id | 12 (and 7) | present |
| SES production access and dev recipient allow-list | 11.2 and 7 (`emailAllowList`) | present |
| DMARC report mailbox | 11.2 step 3 | present |
| Bedrock model access in eu-west-1 | 11.1 | present |
| Cost-allocation tags | 11.3 | present |
| Alarm email subscription and SES fallback identity | 10.2 | present |
| Prod dispatch procedure | 14 | present, consistent with the `guard-prod` job and the prod trust policy |
| Monthly `cdk gc` | 16 | present |
| AV definitions troubleshooting | 17 (and 10.3, 10.4) | present |

Also present and consistent: the 10.4 alarm count (6 AV alarms in `malware-scan-alarms.ts` plus `api-5xx-rate`), the six status check names of 6.2 (`quality`, `av-scanner-image`, `e2e (chromium|firefox|webkit|mobile-320)`, from `ci.yml`), and the `test:smoke`, `test:acceptance` and `test:image` scripts and the `SMOKE_API_URL` / `SMOKE_WEB_URL` variables.

### 5.2 Gaps

| ID | Where | Problem | Impact | Owner |
|---|---|---|---|---|
| G1 | sections 7 (Verify) and 12 step 3 | `npm run synth:prod` and `npm run synth:domain` are run from the repository root, but the root `package.json` defines only `synth` and `synth:all`. The two scripts live in `infra/package.json`. The commands fail with "Missing script". Fix: use `npm run synth:all`, or `npm run synth:prod -w infra` and `npm run synth:domain -w infra` | copy-paste commands fail. Section 7 says "Each exits 0" | technical-writer (alternatively backend-developer or cicd-github-actions-engineer if the preferred fix is to add the two root scripts) |
| G2 | section 15 (last paragraph) | refers to `iam/README.md`, "What each level can not do". No such heading exists. The Denies are summarised in the "Files" table row of the admin policy (`iam/README.md:32`) and under "Maintainer access to the AWS Console" | dead reference | technical-writer |
| G3 | section 18 intro and 18.3 last row | calls "Still unverifiable without a deploy" a table, but it is a bullet in "Security notes and decisions" (`iam/README.md:167`). The 18.3 last row cites "`iam/README.md` item 13.6", and that file has no item 13.6 (it is runbook 13.6) | misleading pointers on the failure path | technical-writer |
| G4 | section 16 (`cdk gc`) and 4 | the `cdk gc` flags (`--action`, `--rollback-buffer-days`, `--created-buffer-days`) could not be checked offline. The runbook already tells the owner to run `npx cdk gc --help` first. Section 4 does not mention the `--envs` option of `apply-iam.sh` | low. Flag names to confirm on first use | technical-writer to confirm during T082 |

No gap changes the required content of PFR-025. G1 is the only one that breaks a command.

## 6. Checklist

`specs/000-platform-foundation/checklists/requirements.md` was ticked with evidence pointers: 57 items ticked, 10 left open.

Open items:

- CHK040 (PLT-02 scenario 2), CHK043 (PLT-05 runtime), CHK044 (PLT-06 KMS/bucket runtime), CHK045 (PLT-07 subscription), CHK054 (SC-006), CHK055 (SC-007), CHK057 (SC-009): pending T082/T083 (needs AWS).
- CHK062 (`keys.ts`/`DATA_REGISTRY` unchanged) and CHK064 (`iam/` JSON and changelog in the same PR): the project directory is not a git repository here, so there is no diff to check. For spec-compliance-reviewer.
- CHK067 (traceability matrix): pending T081.

Several ticked items (CHK002, CHK009, CHK020, CHK036) rest on the passing infra test suite and their own task's report. The pointer says so, and T080 did not re-read those tests one by one.

## 7. Known limitations

1. **The ClamAV image has never been built locally.** There is no Docker on this machine. The `av-scanner-image` CI job (arm64 under QEMU, then `npm run test:image -w services/av-scanner`) is the first build. Until it runs, the scanner container's base image, glibc and runtime interface client are unverified (runbook 13.2).
2. **Nothing was verified against AWS.** SC-006, SC-007 and SC-009 stay pending. The prod trust policy conditions (`actor`, `actor_id`, `ref`) were reviewed against `deploy.yml` and its contract test, not against a real token.
3. **The e2e runs use a local `vite preview`** with a runtime `config.json` served locally. CloudFront headers and OAC behaviour are checked only in the contract tests and, later, by the deployed smoke suite.
4. **WebKit keyboard tests are skipped by design** (5 tests). Tab-order coverage comes from Chromium, Firefox and mobile-320.
5. **First-deploy items that cannot be verified before a deploy** (runbook section 13, each fails closed):
   - 13.1 buildx `type=gha` cache under the CDK CLI (`-c dockerCache=gha`).
   - 13.2 arm64 ClamAV image under QEMU.
   - 13.3 `Fn::GetStackOutput` across regions (Web reads the EdgeCert certificate from us-east-1, domain mode).
   - 13.4 Cognito with a not-yet-verified SES identity (asynchronous DKIM, domain mode).
   - 13.5 `budgets.amazonaws.com` publishing to the alarm topic.
   - 13.6 EventBridge to CloudWatch Logs with `aws:SourceArn`.
   - The IAM-side items in `iam/README.md` "Still unverifiable without a deploy" (API Gateway child resources, CloudFront `CreateConnectionGroup`/`GetVpcOrigin`, legacy Budgets `aws-portal:*`).
6. **The CloudWatch Logs resource-policy quota** (10 per region and account, shared by dev and prod) and the Lambda concurrency quota of a new account (10) are account facts to check at deploy time (runbook 3.1, 3.2).

## 8. Failures routed

No test failed. The only findings are the runbook gaps G1 to G4 (owner: technical-writer).
