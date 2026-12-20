# T061 Dev verification, feature 001 (2026-12-20, run 17:05-17:10 UTC)

Env: eu-west-1, `TruffePetHealth-Dev-*`, API `https://q45q0d0j7l.execute-api.eu-west-1.amazonaws.com`, web `https://d2u0zjodu9vryo.cloudfront.net`.

## Infra checks
- Pool `eu-west-1_eyRtHfpoO`: tier `ESSENTIALS`, email `COGNITO_DEFAULT`, 6 triggers (PreSignUp, CustomMessage, PostConfirmation, PreAuthentication, PostAuthentication, PreTokenGeneration V2_0). PASS.
- SSM `/truffe-pet-health/dev/api/email-hmac-key` present. PASS.
- Smoke suite (`tests/smoke`, 13 tests): 13 passed. PASS.
- Not done: 6th ResendCode block (CL-06) and browser sign-in with CSP (would spend extra Cognito emails / needs a real browser session; blocked in practice by the product bug below, every authenticated call returns 401).

## PRODUCT BUG (blocks every authenticated route on dev)
`GET /v1/me/session` with a valid web-client access token returns `401 {"code":"UNAUTHORIZED"}`.
- Request id `IsarXiE-DoEEMKQ`; Lambda log (`/aws/lambda/truffe-pet-health-dev-api-identity`): `"message":"Request rejected","errorCode":"UNAUTHORIZED","statusCode":401`.
- Token claims are fine (token_use=access, client_id, sub=`4225a474-1091-7070-d53c-2952ad3366ca`, no scope claim after scope-down).
- Cause: `services/api/src/platform/middleware/auth-context.ts:17` `const SubSchema = z.uuid()`; zod 4 `z.uuid()` enforces the RFC variant nibble ([89ab]); Cognito subs have variant `d` here (`...-d53c-...`). Verified: `z.uuid().safeParse(sub).success === false`, `z.guid()` is true. Same pattern in `packages/shared/src/api/me.ts:13` and `packages/shared/src/api/whoami.ts:16`. Unit tests use RFC-valid UUIDs, so they pass. Fix: `z.guid()` (or regex) in the three places.

## Sign-up latency (POST /v1/auth/sign-up)
Target of >=20 warm + 1 cold per path was NOT reachable: ADR-0012 limits (10 sign-ups per IP per hour, 3 per email per hour) returned 429 after 10 calls from this IP (about 63 calls need 7+ h from one IP). Only 3 calls per path were possible, so p50/p99 are not meaningful. Raw samples (ms, HTTP 202):

| Path | n | samples ms | p50 | max |
|---|---|---|---|---|
| new email | 3 | 1215 (first of run), 1108, 1052 | 1108 | 1215 |
| existing UNCONFIRMED (delete + replay) | 2 (3rd was 429 at 53 ms) | 1257, 1265 | ~1261 | 1265 |
| existing CONFIRMED (informational send) | 0 (all 3 were 429, 56-112 ms) | n/a | n/a | n/a |

Flags: every measured 202 is above 1,000 ms and the unconfirmed-replay path (1257/1265 ms) exceeds the 1,200 ms flag even at n=2; new email max 1215 ms. Per CL-04 this goes back to se-architect. The confirmed path is unmeasured. To finish: rerun from several hours with spread-out windows, or raise the per-IP limit temporarily on dev (infra change, not done).

Metrics/logs: no `SignUpAttemptEmailDeferred` or `SecurityEmailFailed` events in the identity Lambda logs for the run and no such metric in CloudWatch (0 deferred / 0 failed). Informational email arrival not checked (no QA mailbox, OQ-2).

## Cleanup
3 latency users (`qa+lat231e06n{1,2,3}@example.com`) deleted with their 4 DynamoDB items each (PROFILE, 3 CONSENT#). Pool has 0 users. Hashed `SIGNUP#` and rate-limit counter items expire by TTL (keys need the HMAC key).

---

## Re-run 2026-12-20 after PR #19 (z.guid())

The 401 bug is fixed on dev: `/v1/me/session`, password change, MFA setup/enable/disable and sign-out-all now answer as specified (scope-down 6/6, identity 18/18 non-latency in the successful run, consent-recovery 2/2). The only new finding is a test-harness one: `AdminConfirmSignUp` does not set `email_verified`, so `POST /v1/me/consents` correctly answers 401; the harness now sets it. Note for the 429 on sign-up: the per-IP window is a fixed hour window (resets on the hour UTC). Details in acceptance-dev.md.
