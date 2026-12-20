# Data access review: 001-identity-access-i18n-pwa (T058)

> Reviewer: dynamodb-data-modeler · 2026-12-19 · Branch `001-identity-access-i18n-pwa`
> Baseline: `specs/001-identity-access-i18n-pwa/data-model.md` §2-§3, `docs/architecture/data-model.md` v1.2 (§4.1, §4.4, §5, §6 AP-01/04/05/05b, §8, §9, §11), `packages/shared/src/model/keys.ts`.
> Scope: every DynamoDB call of 001 in `services/api/src/identity/**` and `services/api/src/platform/{ddb,audit,secrets,rate-limit-deps}.ts`, `platform/middleware/{rate-limit,session-guard}.ts`. Read-only review, no code changed.

## Verdict

**CHANGES REQUESTED** (3 code changes, 3 documentation alignments). Nothing blocks the table design: keys, GSI keys, the 5-item transaction, TTL values, registry entries and the "no Scan" rule all conform. The code changes fix TTL-lag correctness (items past `expiresAt` but not yet deleted) and one missing `entityType`.

## 1. Conformance matrix

| AP | Call site | Expected (spec §3 / global §6) | Found | Result |
|---|---|---|---|---|
| AP-01 | `platform/middleware/session-guard.ts:56-76` | `GetItem USER#<sub>/PROFILE`, EC, 30-s cache | `GetCommand keys.userProfile(sub)`, projection `status, tokensValidAfter`, EC, 30-s cache, fail-closed 503 | OK |
| AP-01 | `identity/session.ts:27` → `profile.ts:64-69` | `GetItem PROFILE` | same key, `ConsistentRead: true` (stricter, 1 RCU) | OK |
| AP-04 | `identity/legal-versions.ts:30-48` | `Query PK=LEGAL#<type>, begins_with(SK, <lang>#), ScanIndexForward=false, Limit=1`, 60-s cache | identical; baseline seq 1 fallback per §4 contract | OK (see D3 on RCU estimate) |
| AP-05 rate | `platform/middleware/rate-limit.ts:59-89` | `UpdateItem RATE#<scope>#<hash>/W#<start10> ADD count :1`, TTL window end + 1 h | identical, `UPDATED_NEW`, `entityType` set, TTL `windowEnd + 3600` | OK |
| AP-05 scopes | `sign-up.ts:82-85`, `resend-code.ts:25-28`, `password.ts:24-28`, `mfa.ts:39-43`, `sign-out-all.ts:16-20`, `custom-message.ts:18` + `shared/identity/limits.ts` | 8 scopes of §2.6 | all 8 scopes, limits and windows match §2.6 exactly; subjects HMAC-hashed (`rate-subject`), IP reduced to /24 or /64 | OK |
| AP-05 lockout | `triggers/lockout.ts:63-119`, `triggers/pre-auth.ts:39-65` | §2.2 three-step conditional `UpdateItem`, keys `USER#<sub>/LOCKOUT` or `LOCKOUT#<emailHmac>/LOCKOUT`, TTL 24 h refreshed | three steps implemented atomically (no read-modify-write), correct keys, TTL refreshed, 5th attempt allowed, 6th denied | **C2** (TTL lag) |
| AP-05 reset | `triggers/post-auth.ts:18-23` | `DeleteItem USER#<sub>/LOCKOUT` | identical, best effort | OK |
| 001-A | `sign-up.ts:135-155` | `PutItem SIGNUP#<hmac>/SIGNUP`, overwrite allowed, TTL 7 d | identical; attributes match §2.1 (no email, no password) | OK |
| 001-B | `triggers/pre-signup.ts:44-56` → `profile.ts:72-77` | `GetItem` ConsistentRead | ConsistentRead; nonce ≤ 5 min, constant-time compare | OK |
| 001-C | `triggers/post-confirmation.ts:42-53` → `profile.ts:96-168` | `GetItem SIGNUP#` + `TransactWriteItems` [Put PROFILE `attribute_not_exists(PK)`, Put 3 CONSENT#, Delete SIGNUP#] | identical, **5 items** (limit 100, items < 2 KB), GSI2 `EMAIL#<hmac>/PROFILE`, `version: 1`, consents keep the original `acceptedAt`, idempotent on `ConditionalCheckFailed` | OK (C1 for the read, N1) |
| 001-D | `triggers/post-auth.ts:26-47` | `UpdateItem USER#<sub>/ACTIVITY SET lastSignInAt, GSI2PK=INACTIVE#<yyyy-mm>, GSI2SK=<sub>` | identical keys via `gsi2.inactive` | **C3** (no `entityType`) |
| 001-E | `platform/audit.ts:83-126` | `PutItem AUDIT#<day>#<shard>`, GSI1 `ACTOR#`, GSI2 `TARGET#`, TTL 1 y | identical, `attribute_not_exists(PK)`, actor/target validation, no PII | OK |
| 001-F | `identity/profile.ts:170-216` | `UpdateItem PROFILE ... ConditionExpression version = :v` | `attribute_exists(PK)` + `ADD version :1`, blind single-attribute SET | **D1** (doc alignment) |
| resend | `resend-code.ts:38-54` | refresh `expiresAt` of `SIGNUP#` | `UpdateItem SET expiresAt` with `attribute_exists(PK)` | **C1** |
| other | `triggers/custom-message.ts:28-41` | not in §3 | `GetItem PROFILE` ConsistentRead (language) | OK (info) |

Other checks:
- **No `Scan`**, no `BatchWriteItem`/`BatchGetItem`, no GSI query in 001 request paths (grep of `services/api/src`). No new index.
- **Key builders**: every key comes from `keys.*`, `gsi2.*`, `auditIndexKeys.*`, `pk.legal`; no hand-built key strings.
- **Registry**: `PendingSignUp` (`lookup`, not exported, TTL 7 d + deleted at confirmation) and the `SignInLockout` entry (both variants) are present in `DATA_REGISTRY`; `age15` is a `ConsentRecord` (exported). `ENTITY_TYPES` includes `PendingSignUp`; `AuditTargetType` includes `email`; all 13 audit actions of §2.7 are in `shared/identity/audit-actions.ts`.
- **TTL** values: `pendingSignUp` 7 d, `lockout` 24 h, `rateLimitGrace` 1 h, `audit` 365 d, all epoch seconds through `ttlFrom`/`Math.floor`.
- **Transactions**: only 001-C (5 items, once per user). Nothing near 100 items / 4 MB.
- **Capacity**: matches §3 except the lockout denied path (D3).

## 2. Change list

| # | Severity | File:line | Change | Owner |
|---|---|---|---|---|
| C1 | Medium | `services/api/src/identity/profile.ts:72-77`, `services/api/src/identity/resend-code.ts:43-54` | Global §8 requires every reader to treat `expiresAt <= now` as absent (TTL deletion lags up to days). `getPendingSignUp` returns expired items, so `POST /v1/auth/resend-code` can resend a code and **resurrect** a consent capture older than 7 days by refreshing its TTL (and post-confirmation could then record stale consents). Fix: in `getPendingSignUp`, return `undefined` when `isExpired(item.expiresAt, now)` (`keys.ts#isExpired`); in the resend `UpdateItem`, use `ConditionExpression: 'attribute_exists(PK) AND #ttl > :nowSec'`. Add one unit test per path. | backend-developer |
| C2 | Medium | `services/api/src/identity/triggers/lockout.ts:70-79` | Same TTL-lag issue on `SignInLockout`: an item whose `expiresAt` has passed (no attempt for 24 h) but is not yet deleted keeps its old `failedAttempts`, so a user with 4 stale failures is locked after one new failure (FR-008, US-003 violated). Fix: the counting `UpdateItem` gets `ConditionExpression: 'attribute_not_exists(lockedUntil) AND (attribute_not_exists(expiresAt) OR expiresAt > :nowSec)'`; on `ConditionalCheckFailed`, the restart `UpdateItem` (`SET failedAttempts = :one ... REMOVE lockedUntil`) uses `ConditionExpression: 'lockedUntil <= :now OR expiresAt <= :nowSec'`. Still no read-modify-write; still 1-2 writes per allowed attempt. Add tests for "stale item without lock" and "stale item with an expired lock". | backend-developer |
| C3 | Low | `services/api/src/identity/triggers/post-auth.ts:34` | The `ACTIVITY` upsert does not set `entityType` (`keys.ts`: "value of the entityType attribute on every item"; the 002 purge/export registry and stream consumers dispatch on it). Fix: add `#et = :et` with `ATTR.ENTITY_TYPE` = `'UserActivity'` to the `SET` clause (also `createdAt = if_not_exists(createdAt, :now)` for consistency). Update the post-auth test expectation. | backend-developer |
| D1 | Low | `specs/001-identity-access-i18n-pwa/data-model.md:153` (§3 row 001-F), `docs/architecture/data-model.md` §5.1 note (line 177) | The code is right for 001 and the docs should follow: 001 profile updates (`tokensValidAfter`, `mfaEnabled`, `language`) are server-driven, single-attribute, last-writer-wins, with no `If-Match`. Replace "`ConditionExpression version = :v`" with "`ConditionExpression attribute_exists(PK)`, `ADD version :1`, `SET updatedAt` (blind single-attribute update; the version still increments so 002 `If-Match` writers detect the change)". | dynamodb-data-modeler |
| D2 | Low | `specs/001-identity-access-i18n-pwa/data-model.md:58` (§2.2) and `:150` (§3 row 001-C) | §2.2 still describes a separate registry entry `{ location: 'lookup' }` for the unknown-user lockout; the registry is keyed by entity type and the global §11 (v1.2) documents a single `SignInLockout` entry, which is what `keys.ts:902` implements. Align the text. Row 001-C says "~6 WCU ×2"; state "5 items, ≈ 10 WCU (transactional writes cost 2×), once per user". | dynamodb-data-modeler |
| D3 | Info | `specs/001-identity-access-i18n-pwa/data-model.md:145,147` (§3 AP-04, AP-05 lockout) | (a) AP-04 "0.5 RCU" holds only for small items: `LegalDocumentVersion` stores `contentMd` inline and a projection does not reduce consumed RCU, so a 20 KB text costs ~2.5 RCU per cache miss (still negligible with the 60-s cache; note it). (b) The lockout denied path costs 2 failed conditional writes (2 WCU) plus the 3-WCU audit entry per attempt; under a sign-in flood against unknown emails this is ~5 WCU per attempt on dev's 8 WCU main / 3 WCU audit. Cognito's own throttling caps it today; record it in §12 hot-partition notes and revisit only if `ThrottledRequests` appears. | dynamodb-data-modeler |

## 3. Non-blocking observations (no change required in 001)

- **N1, orphan account on a missing pending item** (`triggers/post-confirmation.ts:45-49`): if `SIGNUP#` is gone at the first confirmation (TTL elapsed because the user resent the code directly through Cognito instead of the API, which does not refresh the TTL), the user is confirmed in Cognito but has no `PROFILE`, so the session guard answers 401 forever. The trigger also logs `SIGNUP_RECORD_MISSING` as an error on every legitimate retry. Suggested: call `getProfile(sub)` first (retry → info log, return); for a genuine miss, emit a metric/alarm and let 002's consent gate (FR-029) recover by creating the profile at the next sign-in. Decision for se-architect; not a data-model defect.
- **N2, audit shard** (`platform/audit.ts:97`): `shard = 0` is correct while `AUDIT_SHARDS = 1`. When the constant grows, derive the shard (`fnv1a32(auditId) % AUDIT_SHARDS`) here; readers already loop over all shards.
- **N3, `ACTOR#anon`** (`platform/audit.ts:101`): every anonymous sign-up lands in one GSI1 partition. At sign-up rates (≪ 1/s) this is far from the 1,000 WCU/s partition limit; no action.
- **N4, ConsistentRead in `custom-message.ts:32` and `profile.ts:66`**: stricter than needed (1 RCU instead of 0.5) but harmless at these rates.

## 4. Re-check

After C1-C3: re-run `services/api` tests for `profile`, `resend-code`, `lockout`, `pre-auth`, `post-auth`; D1-D3 are text-only edits to the two data-model documents (bump the global version line to 1.3 if §5.1/§12 change).
