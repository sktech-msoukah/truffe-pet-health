# Implementation Plan: Identity, access, bilingual UI and installable PWA

**Branch**: `001-identity-access-i18n-pwa` | **Date**: 2026-12-19 (updated 2026-12-20: D1 reversed to Essentials, D5 rewritten, owner decision F-2) | **Spec**: [spec.md](./spec.md)
**Input**: `specs/001-identity-access-i18n-pwa/spec.md`, architecture v1.1, data-model v1.1, ADR-0008, ADR-0010 (amended 2026-12-19 and 2026-12-20), ADR-0012, ADR-0014, slice 000 as delivered (`infra/lib/stacks/*`, `services/api/src/platform/*`, `apps/web/src/*`, `packages/shared/src/*`), `iam/README.md`.

## Summary

Turn the 000 Cognito skeleton into the real identity system: server-gated sign-up that records consents first, email verification, sign-in with a trigger-based lockout that also covers unknown emails, password reset and change, sign-out of all devices with a server session epoch, optional TOTP MFA with server-verified disable, security and informational emails in FR/EN. Deliver the bilingual framework (catalogues per namespace, ICU, format helpers, reference values, free-text rendering, completeness and lint checks) and the PWA behaviours (320 px layouts, installability, offline banner and safe forms, update prompt, camera/file picker). Everything runs **without a domain** (Cognito default email, CloudFront and `execute-api` URLs) and switches to SES and custom hostnames through the existing 000 domain switch, with no code change.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js 22, ESM (unchanged from 000)
**Primary Dependencies (new)**: `@aws-sdk/client-cognito-identity-provider`, `@aws-sdk/client-sesv2`, `@aws-sdk/client-dynamodb` + `@aws-sdk/lib-dynamodb` (if not yet in `services/api`), `@aws-lambda-powertools/parameters` (SSM SecureString with cache); web: `@tanstack/react-query`, `react-hook-form` + `@hookform/resolvers` (Zod), `qrcode` (local SVG QR, no network), `eslint-plugin-i18next` (literal-string rule); tests: `otplib` (TOTP in acceptance), `aws-sdk-client-mock`, `@lhci/cli` (CI only). Executors check each library's current API in Context7 before use and pin versions in the lockfile (constitution III). Amplify Auth v6 APIs used: `signIn`, `confirmSignIn`, `confirmSignUp`, `resetPassword`, `confirmResetPassword`, `signOut` (never `{ global: true }`), `fetchAuthSession`, `getCurrentUser`, `Hub` (`auth` channel). **Forbidden since 2026-12-20** (the access token has no `aws.cognito.signin.user.admin` scope, CL-20; they fail with `NotAuthorizedException`): `fetchUserAttributes`, `updateUserAttributes`, `setUpTOTP`, `verifyTOTPSetup`, `updateMFAPreference`, `fetchMFAPreference`, `updatePassword`, `deleteUser`, `signOut({ global: true })`. Import from `aws-amplify/auth` only (bundle size).
**Storage**: DynamoDB main + audit (existing tables, new items only), Cognito
**Testing**: Vitest per workspace, CDK assertions, Playwright (network mocked for auth flows), opt-in acceptance against dev (`RUN_ACCEPTANCE=1`), Lighthouse CI
**Target Platform**: AWS eu-west-1; browsers per NFR-024
**Performance Goals**: JWT routes p95 ≤ 400/800 ms warm (NFR-001); Cognito triggers ≤ 1 s p99 (Cognito hard timeout 5 s); auth screens in lazy chunks; main chunk must not grow (000 noted 567 kB, mostly Amplify)
**Constraints**: no domain (dev on `https://d2u0zjodu9vryo.cloudfront.net`); no new recurring cost without a "Cost impact" line; no SMS, no WAF, no Plus tier, no email MFA; dev DynamoDB stays in the 25/25 free tier; boundary size headroom ~117 (dev) / ~152 (prod) characters
**Scale/Scope**: 6 new Lambda functions per env (1 HTTP, 5 triggers), 8 new routes, 1 new app client, ~12 new web screens/components groups

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: FR-001 to FR-013, FR-015, FR-032 to FR-041; US-001 to US-006, US-015 to US-017; NFR-002, NFR-009, NFR-010, NFR-011, NFR-014, NFR-015, NFR-021, NFR-022, NFR-023, NFR-024 (001 parts, spec table).

**Cognito** (pool `truffe-pet-health-<env>-users`, updated in place, no replacement):
- **Feature plan: Essentials** (D1, reversed 2026-12-20: the Lite downgrade of 2026-12-19 is cancelled; the pool stays or goes back to `ESSENTIALS`, in place).
- Lambda triggers: `preSignUp`, `preAuthentication`, `postAuthentication`, `postConfirmation`, `customMessage`, and **`preTokenGeneration` with `LambdaVersion.V2_0`** (`truffe-pet-health-<env>-cognito-pre-token`, CL-20).
- SSM String parameter `/truffe-pet-health/<env>/auth/server-client-id` (written by the Auth stack, read by the pre-token trigger; avoids the pool → Lambda → client cycle of D7).
- New app client `truffe-pet-health-<env>-server`: no secret, auth flow `ALLOW_ADMIN_USER_PASSWORD_AUTH` only (plus refresh, added by Cognito), no OAuth, access/ID 5 min, refresh 60 min, token revocation on, `PreventUserExistenceErrors` on. Used only by `api-identity` to re-authenticate (FR-012, FR-013, FR-015); its tokens keep `aws.cognito.signin.user.admin` (the only client the pre-token trigger leaves untouched) so that `AssociateSoftwareToken`/`VerifySoftwareToken` can run server-side. It is **not** an audience of the JWT authorizer.
- Web client unchanged (SRP + refresh, 60 min / 60 min / 30 days, revocation on, callback/logout URLs from the web origin: the CloudFront URL now, `https://dev.<domain>` later, plus `http://localhost:5173` in dev, 000 logic reused).
- Email unchanged: `COGNITO_DEFAULT` without a domain (50 emails per day per account, shared by dev and prod, reset 09:00 UTC, not adjustable: enough for dev), `withSES` with a domain. The custom-message trigger renders the FR/EN bodies in both modes.
- **Schema unchanged**: `locale` is a standard attribute, usable without being declared (no replacement). Device tracking stays off. MFA stays `OPTIONAL`, TOTP only (`sms: false`, `email: false`).

**API Gateway (HTTP API)** (`truffe-pet-health-<env>-api`, JWT authorizer `cognito-jwt` unchanged):
- `POST /v1/auth/sign-up` → `api-identity`, auth: **public** (added to `PUBLIC_ROUTES`), route throttle rate 2 / burst 5
- `POST /v1/auth/resend-code` → `api-identity`, auth: **public** (added to `PUBLIC_ROUTES`), route throttle rate 2 / burst 5
- `GET /v1/me/session` → `api-identity`, JWT
- `PUT /v1/me/language` → `api-identity`, JWT
- `POST /v1/me/password` → `api-identity`, JWT
- `POST /v1/me/sign-out-all` → `api-identity`, JWT
- ~~`POST /v1/me/mfa/sync`~~ → removed 2026-12-20 (superseded by setup/enable)
- `POST /v1/me/mfa/setup` → `api-identity`, JWT
- `POST /v1/me/mfa/enable` → `api-identity`, JWT
- `POST /v1/me/consents` → `api-identity`, JWT (the only JWT route allowed without a PROFILE, CL-19)
- `POST /v1/me/mfa/disable` → `api-identity`, JWT

**Lambda** (all via `AppFunction`: Node 22, arm64, explicit log group 30 d, tracing, boundary):

| Function | Stack | Memory / timeout | Trigger | Grants (least privilege) |
|---|---|---|---|---|
| `truffe-pet-health-<env>-api-identity` | Api | 512 MB / 10 s | HTTP API | main: Get/Put/Update/Delete/Query on `USER#`, `SIGNUP#`, `RATE#`, `LEGAL#` items (table-level grant, keys by code review); audit: PutItem; Cognito (pool ARN): `SignUp`*, `ResendConfirmationCode`*, `AdminGetUser`, `AdminDeleteUser`, `AdminUserGlobalSignOut`, `AdminInitiateAuth`, `AdminRespondToAuthChallenge`, `AdminSetUserMFAPreference`, `AdminSetUserPassword` (new 2026-12-20), `AdminUpdateUserAttributes`, `RevokeToken`*, `AssociateSoftwareToken`*, `VerifySoftwareToken`* (token-authorised with the server-client access token; `ChangePassword` no longer used); SES `SendEmail` on the env identity + configuration set; SSM `GetParameter` on `/truffe-pet-health/<env>/api/email-hmac-key` (+ KMS via SSM) |
| `truffe-pet-health-<env>-identity-signup-replay` (2026-12-20, CL-03 amendment, D19) | Api | 256 MB / 10 s | async `Invoke` (`Event`) from `api-identity` only; `retryAttempts: 0`, `maxEventAge: 60 s`, no destination, no DLQ | Cognito (pool ARN): `AdminGetUser`, `AdminDeleteUser`, `SignUp`*; main: UpdateItem/PutItem of the email-cap flag item only (table-level grant, key by code review) |
| `truffe-pet-health-<env>-cognito-pre-signup` | Auth | 512 MB / 5 s | Cognito | main: GetItem `SIGNUP#`; SSM email-hmac-key |
| `truffe-pet-health-<env>-cognito-pre-auth` | Auth | 512 MB / 5 s | Cognito | main: Get/Update `LOCKOUT`; audit: PutItem; SSM email-hmac-key |
| `truffe-pet-health-<env>-cognito-post-auth` | Auth | 512 MB / 5 s | Cognito | main: Delete `LOCKOUT`, Update `ACTIVITY`; audit: PutItem |
| `truffe-pet-health-<env>-cognito-post-confirmation` | Auth | 512 MB / 5 s | Cognito | main: Get/Delete `SIGNUP#`, Put `PROFILE`/`CONSENT#`, Update `PROFILE`; audit PutItem; Cognito `AdminUserGlobalSignOut` (own pool, via a separate `iam.Policy`, D7); SES `SendEmail`; SSM email-hmac-key |
| `truffe-pet-health-<env>-cognito-custom-message` | Auth | 512 MB / 5 s | Cognito | main: GetItem `PROFILE`, UpdateItem `RATE#` |
| `truffe-pet-health-<env>-cognito-pre-token` (2026-12-20) | Auth | 256 MB / 5 s | Cognito (V2_0) | SSM `GetParameter` on `/truffe-pet-health/<env>/auth/server-client-id` only; no table, no Cognito action |

\* Unauthenticated or token-authorised Cognito operations: IAM is not evaluated for them; they are listed so that T008 confirms it against the Service Authorization Reference and adds nothing to the boundary if confirmed.

**DynamoDB**: no new table, index or capacity change. New item types `PendingSignUp`, unknown-user `SignInLockout`; new consent doc type `age15`. See [data-model.md](./data-model.md). Dev write load stays far below the provisioned 8 WCU (main) / 3 WCU (audit): about 6 writes per sign-in, 6 per sign-up.

**Other AWS services**: SES v2 `SendEmail` (existing identity/configuration set, no new resource); SSM (existing SecureString `api/email-hmac-key`, no new parameter); CloudWatch: 1 new alarm `truffe-pet-health-<env>-identity-errors` (metric math over the AWS/Lambda `Errors` of the 6 functions, 7 with `identity-signup-replay` since D19, > 0 over 15 min) and dashboard widgets; identity events as structured log lines (`event`, `outcome`, no PII); prod only: EMF metrics `SecurityEmailFailed` and `SignInLocked` in `Truffe/prod/Identity` (D12).

**IAM impact, update 2026-12-20 (D19, task T088/T089)**:
- New role `identity-signup-replay`: `AWSLambdaBasicExecutionRole` + `cognito-idp:AdminGetUser`, `cognito-idp:AdminDeleteUser` on the pool ARN (`SignUp` is unauthenticated, no IAM) + DynamoDB write on the main table limited by code to the email-cap flag item; boundary attached.
- `api-identity` role: add `lambda:InvokeFunction` on the replay function ARN only (`grantInvoke`); remove `cognito-idp:AdminDeleteUser` (no other caller, checked 2026-12-20).
- **Boundary**: no change (dev and prod already allow `lambda:InvokeFunction` on `truffe-pet-health-<env>-*`, and `AdminDeleteUser` stays allowed for the new role). **CFN execution policy**: no change (`AWS::Lambda::EventInvokeConfig` is covered by `lambda:*` on `truffe-pet-health-<env>-*` in part 1).

**IAM impact, update 2026-12-20** (owner decision F-2 / N1, task T076):
- `api-identity` role: add `cognito-idp:AdminSetUserPassword` on the pool ARN. `AssociateSoftwareToken`, `VerifySoftwareToken` and `RevokeToken` are token-authorised (authorised by the server-client access/refresh token, not by IAM; Cognito "Authorization models" table), so **no IAM statement and no boundary change** for them. `ChangePassword` is no longer called. `AdminGetUser` (consent recovery email lookup) is already granted.
- **Boundary** (dev 129 / prod 164 characters left): `AdminSetUserPassword` must be allowed. Prefer a budget-neutral rewrite (e.g. fold `AdminSetUserMFAPreference` + `AdminSetUserPassword` into `cognito-idp:AdminSetUser*`, which also matches `AdminSetUserSettings`, harmless for SMS-less pools) and re-measure; never split the boundary.
- New role `cognito-pre-token`: `AWSLambdaBasicExecutionRole` + `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/auth/server-client-id` only; boundary attached. Check that the boundary already allows `ssm:GetParameter` on `/truffe-pet-health/<env>/*`.
- CFN execution policy: the new `AWS::SSM::Parameter` (`/truffe-pet-health/<env>/auth/*`) and the `UserPoolTier` = `ESSENTIALS` update must be covered (`ssm:PutParameter`/`DeleteParameter`/`AddTagsToResource` on that path; `cognito-idp:*` on the pool already covers the tier and `PreTokenGenerationConfig`); `lambda:AddPermission` for `cognito-idp.amazonaws.com` on `truffe-pet-health-<env>-cognito-*` already covers the new trigger.
- Remove `dynamodb:TransactWriteItems` from `MAIN_TABLE_ACTIONS['post-confirmation']` (not an IAM action, iam-reconciliation.md finding 1; task T071).

**IAM impact** (original, owner: aws-iam-security-engineer, T008 + T055):
- **Boundary** (both envs, ~117/152 characters left): add `cognito-idp:AdminInitiateAuth` and `cognito-idp:AdminRespondToAuthChallenge`. Budget-neutral proposal: replace `"cognito-idp:AdminListUserAuthEvents"` with `"cognito-idp:Admin*Auth*"` (matches `AdminInitiateAuth`, `AdminRespondToAuthChallenge`, `AdminListUserAuthEvents`, `AdminUpdateAuthEventFeedback`; the last one is harmless without the Plus tier). If any unauthenticated operation turns out to need IAM, add only that action. If the budget is exceeded, the fallback is to compact another statement, **never** to drop the boundary scope (the boundary must stay one managed policy).
- **CFN execution policies**: Cognito trigger wiring needs `lambda:AddPermission`/`RemovePermission` for principal `cognito-idp.amazonaws.com` on `truffe-pet-health-<env>-cognito-*` functions, and `cognito-idp:*` on the pool (already in part 3). New user pool client creation is covered by `cognito-idp:*` on `userpool/*`. Expected changes go to **part 2** (part 3 has only 513 characters left in prod). If part 2 cannot hold them, create **part 5** (`cfn-execution-policy-<env>-5-identity.json`) and add it to `apply-iam.sh` and the bootstrap command (`--cloudformation-execution-policies` takes a list).
- **Deploy policies / trust**: unchanged. **Maintainer policies**: read-only may need `cognito-idp:ListUsers`/`AdminGetUser` already there for support diagnostics (check only).
- Changelog line in `iam/README.md`, sizes re-measured, Access Analyzer validation re-run.

**CI/CD impact**: `ci.yml`: Lighthouse CI job (`@lhci/cli`, `filesystem` upload target only, no public storage, NFR-021) with the budgets of SC-007 on `vite preview`; Playwright projects unchanged (they pick up the new specs). `deploy.yml`: acceptance and smoke steps gain env vars (`USER_POOL_ID`, `USER_POOL_CLIENT_ID`) from the stack outputs already exported; no new secret. New repo/environment variables: none.

**Cost impact**: see the section below. Summary: **≈ +USD 0.15/month in dev**, ≈ +USD 0.15/month in prod at month 1; no new fixed-price resource. Essentials adds USD 0 below 10,000 MAU per account (+USD 0.0095/MAU above vs Lite).

**Stack deviations**: none. ADR-0010 amended (nonce gate, explicit security endpoints, unknown-user lockout; amendment 2 of 2026-12-20: Essentials kept with the pre-token scope-down, a cost decision approved by the owner); refinements inside the default stack, not a deviation.

## Cost impact (owner constraint 2)

Prices: eu-west-1 list prices, 2026-12. The 12-month free tier is expired; only always-free offers are counted. dev and prod share one account (ADR-0016), so always-free allowances are shared.

| Item added by 001 | Always-free / pricing | dev estimate (low traffic: ~20 users, ~300 sign-ins/month) | prod month 1 (100 MAU) | Notes |
|---|---|---|---|---|
| Cognito **Essentials** plan (D1, owner decision 2026-12-20) | 10,000 MAU/month free per account (dev + prod), **not tied to the 12-month tier**; above: USD 0.015/MAU (Lite: 0.0055). Access-token customisation included in the MAU price | 0 | 0 | +USD 0 up to 10k total MAU; +USD 95/month at 20k MAU vs Lite (owner-accepted). Prod month 12 (≈ 2,000 MAU): 0 |
| Pre-token trigger Lambda (every sign-in and refresh) | inside the shared always-free 1M requests / 400,000 GB-s | 0 | 0 | ≈ 1 invocation per token issue (~24/day per active user at 60-min tokens); < USD 0.50/month even at 15k MAU |
| SSM String `auth/server-client-id` | standard parameter, free | 0 | 0 | read at cold start, cached 5 min |
| Cognito default email (no domain) | free, 50/day/account | 0 | n/a (prod has a domain) | cap, not a cost |
| TOTP MFA | free on every plan | 0 | 0 | SMS MFA **not used** (SMS is billed per message); email MFA **not used** (needs SES; not enabled although Essentials allows it) |
| SES `SendEmail` (security/informational emails) | USD 0.10 per 1,000 | < 0.01 | < 0.01 | ~1 email per security event |
| 7 Lambda functions (incl. pre-token) | 1M requests + 400,000 GB-s/month always free (shared) | 0 | 0 | ~2,000 invocations/month in dev |
| API Gateway HTTP API | USD 1.11 per million requests (no always-free) | < 0.01 | < 0.01 | |
| DynamoDB items | dev: inside the provisioned 25/25 always-free; prod on-demand | 0 | < 0.01 | |
| CloudWatch alarm `identity-errors` | 10 alarms free per account; the account is already above (7 per env in 000) | 0.10 | 0.10 | standard-resolution alarm |
| CloudWatch Logs (6 log groups, 30 d) | 5 GB ingestion free per account | ≈ 0.00–0.03 | ≈ 0.03 | structured, no event bodies |
| X-Ray traces | 100,000 traces/month free | 0 | 0 | prod 5% sampling |
| SSM SecureString reads (existing parameter) | standard throughput free; KMS `aws/ssm` requests 20,000/month free | 0 | 0 | cached by Powertools Parameters (5 min) |
| Custom metrics (`Truffe/<env>/Identity`) | 10 custom metrics free per account (already consumed by 000); USD 0.30 per metric-month after | 0 | 0.60 | D12: dev publishes **no** new custom metric (identity events are structured log lines, queried with Logs Insights); prod publishes 2 (`SecurityEmailFailed`, `SignInLocked`) |
| **Total added** | | **≈ USD 0.10–0.15/month** | **≈ USD 0.70/month** | well inside NFR-031 (USD 20 per env at month 1) |

The only paid-plan feature is Essentials access-token customisation (security finding F-2, owner-approved 2026-12-20); it costs nothing below 10,000 MAU per account. Future cost triggers to watch: > 10,000 MAU per account (Cognito Essentials USD 0.015/MAU; alert the owner at 8,000 MAU), > 50 Cognito emails/day before the domain exists (switch to SES, not a cost), and SES production access (free).

### Design decisions recorded for 001

| # | Decision | Rationale |
|---|---|---|
| D1 | **Cognito feature plan Essentials (reversed 2026-12-20).** *History*: on 2026-12-19 001 downgraded the pool to Lite because no FR needed an Essentials feature. *Owner decision 2026-12-20* (ASVS F-2, `docs/quality/001-identity-access-i18n-pwa/arbitration-f2-n1.md` option (a), ADR-0010 amendment 2): back to **Essentials** (in-place `UserPoolTier`, no replacement) to use the pre-token-generation **V2_0** event, which removes `aws.cognito.signin.user.admin` from every non-server access token on sign-in and refresh (CL-20). This is the only option that prevents, rather than detects, the self-service bypass of CL-09. Cost: 0 up to 10,000 MAU per account (dev + prod, shared with Lite alike); above it USD 0.015 vs 0.0055 per MAU (+USD 95/month at 20k MAU), accepted by the owner. Rejected: Lite + CloudTrail detect-and-notify (detects after the fact), Lite + 15-min tokens (only narrows the window), managed login (rewrites the 001 UX). | ASVS 2.2.3/2.5.5/3.7.1; owner decision 2026-12-20 |
| D2 | **Custom FR/EN UI with Amplify Auth v6 (SRP)**, no Cognito managed login. Managed login cannot record the consents before sign-up (FR-003), cannot keep the neutral sign-up of FR-005 (its sign-up reveals existing users), and gives limited FR/EN control; it also needs a Cognito domain. | ADR-0010 confirmed |
| D3 | **Nonce-gated sign-up** (CL-01) instead of the HMAC token of ADR-0010: the pending item is the proof, its key is the email HMAC (existing key), the nonce is random 128-bit, freshness ≤ 5 min. Subkeys are derived from `api/email-hmac-key` with HKDF-SHA-256 and distinct `info` labels (`email-lookup`, `rate-subject`), so **no new secret and no new owner action** are needed. | simpler, no new SecureString, same guarantee |
| D4 | **Unknown-user lockout** (CL-07): `PreventUserExistenceErrors = ENABLED` makes Cognito invoke the pre-auth trigger with `userNotFound = true`; the trigger counts those attempts by email HMAC. This removes the residual existence leak noted in ADR-0010 and architecture §6.1. | FR-008, ADR-0010 amended |
| D5 | **Server-authoritative security actions, server re-authentication for every factor change** (CL-09 rewritten 2026-12-20). `api-identity` re-authenticates with `AdminInitiateAuth` `ADMIN_USER_PASSWORD_AUTH` on the server app client for: password change (then `AdminSetUserPassword`), MFA setup (`AssociateSoftwareToken` with the server-client access token), MFA enable (`VerifySoftwareToken` + `AdminSetUserMFAPreference`), MFA disable (challenge answered, `AdminSetUserMFAPreference`). Tokens obtained are revoked before answering. `POST /v1/me/mfa/sync` is removed (superseded: the client can no longer change MFA itself). Every security email and audit entry is therefore produced by the server. `AdminSetUserPassword` instead of `ChangePassword`: an MFA user's re-authentication returns a challenge, not an admin-scoped access token, and FR-012 asks only for the current password. Consent recovery (CL-19) adds `POST /v1/me/consents`. | FR-012, FR-013, FR-015, FR-003, ASVS V2.5/V2.8/V3.7 |
| D6 | **Session epoch middleware** `sessionGuard` in `services/api/src/platform/middleware/session-guard.ts`, inserted in `route()` after `authContext` for every non-public route of every Lambda (000 left it for 001, PFR-015). Reads `PROFILE` with a 30-s in-memory cache (AP-01). `api-platform`'s `whoami` gets it too (it needs a `GetItem` grant on the main table). | FR-010, NFR-015 |
| D7 | **Trigger ↔ pool IAM without a cycle**: the post-confirmation trigger's `AdminUserGlobalSignOut` grant is a separate `iam.Policy` attached to its role and referencing `userPool.userPoolArn`. The Lambda does not depend on that policy, so the pool → Lambda (LambdaConfig) and policy → pool edges do not form a cycle. Triggers read the pool id from the event, never from an env var. | CDK circular-dependency pitfall |
| D8 | **Auth stack depends on Data** (table names/ARNs for the triggers). New order: … `Data` → `Messaging` → `Auth` (Data, Messaging, Web) → `Workflows` → `Api` … No cycle: Data does not reference Auth. | refines 000 plan D7 |
| D9 | **Emails**: one `Mailer` module (`services/api/src/identity/mail/`) with FR/EN templates rendered from `packages/shared/src/i18n/{fr,en}/email.json` (ICU), plain-text + minimal HTML, no images, no tracking, `List-Unsubscribe` not needed (transactional). Sender and configuration set read from the Messaging SSM parameters at cold start. Best effort with a 2-s SES timeout; failures logged and counted. The 004 `email-sender` may later take over behind the same interface. Dev keeps the `emailAllowList` check when the list is non-empty. | CL-10, FR-034 |
| D10 | **Latency floor** of 1,500 ms on sign-up and resend (CL-04, raised from 1,000 ms after the first dev measurement): the handler awaits `max(0, 1500 − elapsed)`; sign-up logs `workMs` and emits `SignUpWorkMs` per `path` before answering. Lambda cost impact negligible (≈ 1 GB-s per 2 sign-ups). Kept at 1,500 ms after the second measurement (2026-12-20): the residual gap was structural and is removed by D19, spikes are judged by the CL-04 robust criterion (p90, spike count, medians), not by the maximum. | FR-005 timing side channel |
| D11 | **Legal version resolution**: `LEGAL#terms` / `LEGAL#privacy`, current = highest `requiredSeq`/seq in the user's language (AP-04, cached 60 s). When absent, baseline seq 1 is recorded and a warning is logged. 002 publishes seq 1 first (cross-slice contract). | FR-003 before 002 |
| D12 | **Metrics budget**: identity events are structured log lines (`event`, `outcome`, never PII); dev publishes no new EMF metric; prod publishes 2 (`SecurityEmailFailed`, `SignInLocked`). The `identity-errors` alarm uses AWS/Lambda `Errors` (free metrics). | custom metrics are not free (Cost impact) |
| D13 | **Web data layer**: TanStack Query for API calls (ADR-0008), `apiClient` adding the bearer from `fetchAuthSession()`, mapping `{ code, message }` to i18n keys, and redirecting to sign-in on `401`. react-hook-form + Zod resolver with the shared schemas. | ADR-0008 |
| D14 | **Auth routes and chunks**: `/sign-up`, `/verify-email`, `/sign-in`, `/sign-in/mfa`, `/forgot-password`, `/reset-password` (public, lazy chunk `auth`); `/app/*` behind `RequireAuth`; `/app/settings/security` (lazy chunk `settings`); `/legal/terms`, `/legal/privacy` placeholders (002 replaces). `/auth/callback` kept (unused by SRP; redirects to `/`). | NFR-002 bundle, FR-037 |
| D15 | **i18n namespaces**: `common` (existing), `auth`, `settings`, `pwa`, `errors`, `reference`, `email`. `NamespaceMessages` extended; the check script covers all namespaces and fails on an ICU argument mismatch between FR and EN; `eslint-plugin-i18next` `no-literal-string` (JSX text and `aria-*`/`title`/`alt`/`placeholder` attributes) on `apps/web/src/**` except tests. | NFR-023, FR-032 |
| D16 | **PWA**: keep `registerType: 'prompt'` (000). Manifest gets `id`, `scope`, `start_url: '/app'`, `display: 'standalone'`, `display_override: ['standalone']`, FR/EN name via a neutral brand name "Truffe". Navigation preload off; the precache already serves the shell offline; `config.json` is network-first with a cached fallback (`NetworkFirst`, 3-s timeout) so the app opens offline (FR-039). API calls are never cached. | FR-038, FR-039 |
| D17 | **Lighthouse CI** in `ci.yml` (mobile preset, simulated throttling, 3 runs, median) against `vite preview` with a fixture `config.json` and mocked API responses for `/app`; assertions of SC-007; reports kept as workflow artifacts only. | NFR-002 (architecture §16: 001 owns the budget) |
| D18 | **Acceptance users**: the acceptance suite signs up through the API with plus-addressed variants of the QA mailbox (`ACCEPTANCE_EMAIL_BASE`, OQ-2; never a non-receiving domain, to avoid bounces on Cognito's sender), then confirms with `AdminConfirmSignUp` (it fires the post-confirmation trigger), so each user costs exactly one Cognito email. **To stay far below the 50/day account cap**, a run creates at most 3 users and deletes them (`AdminDeleteUser` + `USER#`/`SIGNUP#`/`LOCKOUT#` items) in `afterAll`. Needs maintainer credentials (operator policy) and is never run in CI. | Cognito 50/day cap |
| D19 | **Asynchronous replay of the UNCONFIRMED sign-up** (2026-12-20, CL-03 amendment, CL-04 re-amendment 2): `api-identity` hands `AdminDeleteUser` + replayed `SignUp` to the `identity-signup-replay` function through `lambda:InvokeFunction` with `InvocationType: Event` (code in `services/api/src/identity/signup-replay.ts`, payload schema `SignUpReplayEvent` in `packages/shared/src/api/auth.ts`, never logged). SQS rejected: a queue would persist the password (retention, DLQ, console visibility) and adds a queue, a policy and an alarm; the async invoke keeps the payload in the AWS-managed Lambda queue for ≤ 60 s. Synchronous `ResendConfirmationCode` rejected: account pre-hijacking (CL-03). Moves `AdminDeleteUser` off the internet-facing `api-identity` role (least privilege gain). Cost: one extra invocation per re-registration, free tier. | FR-005 timing side channel, pre-hijacking defence |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): tasks.md "Traceability" table maps all 24 FRs, 9 USs and the 10 NFRs to implementation and test tasks.
- [x] Default AWS serverless stack (Principle X): Cognito, HTTP API, Lambda, DynamoDB, SES, CDK. No deviation; ADR-0010 amended (refinement).
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): T008 and T055 update the boundary and CFN policies with the changelog and size table.
- [x] Authorizer + in-handler authorization on every non-public route; Zod at boundaries: 6 JWT routes act only on the token `sub`; the 2 public routes are added to `PUBLIC_ROUTES` (reviewed list) with route throttles and app rate limits; `sessionGuard` on every JWT route; Zod schemas in `packages/shared`.
- [x] No `Scan` on request paths; keys match data-model.md: every access is GetItem/Query/UpdateItem on keyed items (data-model.md access table).
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V).
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): Cost impact ≈ USD 0.15/month dev; no fixed-price resource.
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags: new functions, client, alarm follow the 000 helpers.
- [x] Accessibility (Principle XIV): axe in Vitest and Playwright on every 001 screen, keyboard flows, 44 px targets.
- [x] Prod only by owner dispatch: unchanged.
- [x] Security baseline not weakened: no MFA downgrade (TOTP optional for users as the PRD says; staff gate in 002), no secret in the client, no new public route beyond the two sign-up routes.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/001-identity-access-i18n-pwa/
├── spec.md
├── plan.md                 # this file
├── data-model.md           # deltas only, references docs/architecture/data-model.md
├── contracts/
│   └── openapi.yaml        # new routes + new error codes only
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root; new files marked +, changed files marked ~)

```text
packages/shared/src/
├── ~errors.ts                         # + INVALID_CREDENTIALS, MFA_NOT_ENABLED, EMAIL_DELIVERY_UNAVAILABLE
├── ~model/keys.ts                     # + PendingSignUp, unknown lockout key, ConsentDocType 'age15', registry entries
├── +api/auth.ts                       # SignUpRequest/Response, ResendCodeRequest/Response, PasswordSchema
├── +api/me.ts                         # SessionResponse, LanguageRequest, ChangePasswordRequest, MfaStateResponse, MfaDisableRequest; 2026-12-20: + MfaSetupRequest/Response, MfaEnableRequest, ConsentsRequest
├── +identity/audit-actions.ts         # audit action constants of 001
├── +i18n/format.ts                    # FR-035 helpers (+ format.test.ts)
├── ~i18n/index.ts                     # namespaces auth, settings, pwa, errors, reference, email
├── +i18n/{fr,en}/{auth,settings,pwa,errors,reference,email}.json
└── ~i18n/check.ts                     # all namespaces, ICU argument parity
services/api/src/
├── platform/
│   ├── +audit.ts                      # writeAudit({ action, actor, target, ... }) to the audit table, TTL 1 y
│   ├── +ddb.ts                        # DocumentClient singleton (if not present)
│   ├── +secrets.ts                    # SSM email-hmac-key + HKDF subkeys, emailHmac(), subjectHash()
│   ├── middleware/+session-guard.ts   # D6
│   ├── middleware/+rate-limit.ts      # ADR-0012 fixed windows (key: ip | email | sub)
│   ├── middleware/~index.ts           # route(): authContext → sessionGuard → validate; options.rateLimit
│   └── ~errors.ts                     # new error classes
└── identity/
    ├── +handler.ts                    # http-router of the 8 routes, withPlatform() (2026-12-20: 10 routes: - mfa/sync, + mfa/setup, mfa/enable, consents)
    ├── +consents.ts                   # 2026-12-20, CL-19 consent recovery
    ├── +reauth.ts                     # 2026-12-20, shared server re-authentication helper (AdminInitiateAuth, revoke)
    ├── +sign-up.ts  +resend-code.ts
    ├── +signup-replay.ts  +signup-replay.test.ts   # D19 async worker (CL-03 amendment)
    ├── +session.ts  +language.ts  +password.ts  +sign-out-all.ts  +mfa.ts
    ├── +cognito.ts                    # thin Cognito client wrapper (typed errors)
    ├── +legal-versions.ts             # D11
    ├── +profile.ts                    # PROFILE read/update helpers (shared with triggers)
    ├── mail/+mailer.ts  +templates.ts # D9
    └── triggers/
        ├── +pre-signup.ts  +pre-auth.ts  +post-auth.ts  +post-confirmation.ts  +custom-message.ts  +pre-token.ts (2026-12-20)
        └── +lockout.ts                # CL-07 logic, pure functions
infra/
├── lib/constructs/~api-routes.ts      # PUBLIC_ROUTES += 2 sign-up routes
├── lib/constructs/+identity-triggers.ts
├── lib/stacks/~auth-stack.ts          # Essentials (2026-12-20; was Lite), triggers incl. pre-token V2, server client + SSM id, Data dependency
├── lib/stacks/~api-stack.ts           # api-identity function + routes + throttles + whoami table read
│                                      # + identity-signup-replay function, async config, invoke grant (D19)
├── lib/stacks/~observability-stack.ts # identity-errors alarm + widgets
├── lib/~app-builder.ts                # Auth depends on Data
├── lib/~nag-suppressions.ts           # entries for the new functions (IAM5 on table/pool-scoped grants)
└── test/stacks/~{auth,api,observability}-stack.test.ts, test/~invariants.test.ts
apps/web/src/
├── auth/+session.ts  +AuthProvider.tsx  +RequireAuth.tsx  +errors.ts  ~amplify.ts
├── api/+client.ts  +queries.ts
├── components/ui/+{Button,TextField,PasswordField,PasswordRules,Checkbox,OtpInput,Alert,Banner,FormErrorSummary,AuthCard,FilePicker,UserText}.tsx
├── pages/auth/+{SignUp,VerifyEmail,SignIn,SignInMfa,ForgotPassword,ResetPassword}.tsx
├── pages/settings/+{SecuritySettings,ChangePasswordForm,MfaSetup,MfaDisable,SignOutAll,InstallApp}.tsx  ~totp.ts (server endpoints, 2026-12-20)
├── pages/auth/+ConsentRecovery.tsx     # 2026-12-20, CL-19
├── pages/legal/+LegalPlaceholder.tsx
├── pwa/+{network-status.ts,OfflineBanner.tsx,UpdatePrompt.tsx,install.ts}  ~manifest.ts
├── forms/+{useFormDraft.ts,useOfflineAwareSubmit.ts,dirty-registry.ts}
├── i18n/~index.ts                     # namespaces, account-language override
├── components/~LanguageSwitcher.tsx   # signed-in: PUT /v1/me/language
├── app/~routes.tsx  ~Layout.tsx        # auth routes, banners, nav
└── styles/+components-forms.css
~vite.config.ts                        # config.json NetworkFirst runtime caching (D16)
~eslint.config.mjs                     # i18next/no-literal-string for apps/web; ban raw input[type=file]
tests/
├── contract/+openapi-001.test.ts
├── e2e/+auth.spec.ts  +pwa.spec.ts  +i18n.spec.ts  e2e/fixtures/+mock-cognito.ts
├── acceptance/identity/+identity.acceptance.test.ts  acceptance/identity/+helpers.ts
├── acceptance/cross-account/~registry.ts  # 001 routes marked self-only
└── smoke/~platform.smoke.test.ts      # sign-up validation 400 (no user created)
.github/workflows/~ci.yml               # Lighthouse CI job
lighthouserc.json (+, repo root)
iam/~cdk/app-permissions-boundary-{dev,prod}.json, ~cdk/cfn-execution-policy-*-2-*.json (or +part 5), ~README.md, ~apply-iam.sh (only if part 5)
docs/adr/~0010-authentication-flows-cognito.md   # amendment (done with this spec)
docs/architecture/~architecture.md               # §6.1 rows (done with this spec)
docs/architecture/~data-model.md                 # T002
docs/runbooks/~platform-foundation.md            # §identity: dev email modes, 50/day cap, SES sandbox, test mailbox
docs/quality/001-identity-access-i18n-pwa/       # reviews, ASVS checklist, acceptance reports
docs/quality/~traceability-matrix.md             # 001 section
```

**Structure Decision**: same monorepo as 000; the identity context gets its own folder in `services/api/src/identity/` (architecture §5: one HTTP Lambda per context plus its triggers).

### Configuration (`infra/config`)

No new key is required. Existing keys used: `domainMode`, `webOrigin` (callback URLs and CORS: CloudFront URL now, custom host later), `fallbackFromEmail` (dev app-email sender, open question OQ-1), `emailAllowList`, `extraCorsOrigins`. Constants (not config): lockout 5 attempts / 15 min, resend 5/h, sign-up limits (per IP 10/h, per email 3/h), latency floor 1,000 ms, password change and MFA disable 5 per 15 min per account, sign-out-all 10/h per account; 2026-12-20: MFA setup + enable 5 per 15 min per account (scope `mfa-enable-sub`), consents 5 per 15 min per account (`consents-sub`). They live in `packages/shared/src/identity/limits.ts` so the UI can display them.

### Stack outputs

New: `ServerClientId` (Auth, used only by `api-identity` through a cross-stack reference, not written to `config.json`; 2026-12-20: also written to SSM `/truffe-pet-health/<env>/auth/server-client-id` for the pre-token trigger). Existing `UserPoolId`, `UserPoolClientId`, `ApiUrl`, `WebUrl` are reused by the acceptance suite.

## Changes to slice 000 (all additive, recorded here for the reviewers)

| Area | Change | Why |
|---|---|---|
| ADR-0010, architecture §6.1 | Nonce gate; explicit security endpoints; unknown-user lockout; (2026-12-20) Essentials kept + pre-token scope-down, server re-auth for every factor change | D1, D3, D4, D5 |
| PFR-016 (000 spec) | "Essentials plan" stands (the 2026-12-19 Lite note is withdrawn by the 2026-12-20 owner decision) | D1 |
| PFR-015 | session-guard and rate-limit middleware delivered (as 000 announced) | D6 |
| `infra/lib/constructs/api-routes.ts` | `PUBLIC_ROUTES` gets `POST /v1/auth/sign-up` and `POST /v1/auth/resend-code`; the 000 test "public allow-list has exactly one route" (SC-003 of 000) becomes "exactly the three listed routes" | public sign-up (ADR-0010) |
| `app-builder.ts` stack order | Auth depends on Data | D8 |
| `api-platform` role | GetItem on the main table (session guard on `whoami`) | D6 |
| `ErrorCode` | three new codes (contract); 2026-12-20: + `MFA_ALREADY_ENABLED` (409); `TERMS_ACCEPTANCE_REQUIRED` (000 code, 409) first used for consent recovery | contract |
| Runtime config contract | **unchanged** | no secret, server client id stays server-side |

## Complexity Tracking

No constitution violation. Nothing to justify.

## Open questions for the owner (also in the return message)

- **OQ-1** Dev app-email sender: set `fallbackFromEmail` (an address you control, verified by one click in SES) and verify the recipient addresses used for QA in the SES sandbox. Until then FR-005/FR-009/FR-012/FR-015 emails are skipped in dev (flows still work). Recommended: your own mailbox.
- **OQ-2** QA mailbox for Cognito verification and reset codes (Cognito default email reaches any address, 50/day/account). Recommended: one mailbox you own, ≤ 20 QA emails per day.
- **OQ-3** Support contact shown on "Lost your authenticator?" (FR-015) before the domain exists. Recommended: a mailbox you own now, replaced by `support@<domain>` later (i18n catalogue value, no code change).
- **OQ-4** (carried over from code-review-1/-2, ASVS 3.3.3) Offer a "Sign out of my other devices" checkbox on the password-change form (`POST /v1/me/password`)? FR-012 does not require it and ASVS 3.3.3 is already met by the "Sign out of all devices" action on the same Security page (asvs-l2.md). If wanted, it reuses the sign-out-all logic (global sign-out + epoch bump), but the current device must then re-sign in (epoch bump also ends the current session). Recommended: no change in 001; revisit in 011 (hardening).
