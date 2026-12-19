# Data model deltas: 001-identity-access-i18n-pwa

**Baseline**: `docs/architecture/data-model.md` (global model, v1.1) and `specs/000-platform-foundation/data-model.md` (tables as built). This file lists **only** what 001 adds or starts writing. No table, index, capacity, stream or TTL setting changes. Key builders live in `packages/shared/src/model/keys.ts`; every new entity gets a `DATA_REGISTRY` entry (the build fails otherwise).

## 1. Summary of changes

| Change | Kind | Global model section to update (T002) |
|---|---|---|
| `PendingSignUp` entity, `SIGNUP#<emailHmac>` / `SIGNUP`, TTL 7 days | **new entity** | §4.4 (lookup partitions), §5.4, §8, §11 registry |
| `SignInLockout` for unknown users, `LOCKOUT#<emailHmac>` / `LOCKOUT`, TTL 24 h | **new key variant** of an existing entity | §4.4, §5.4, §8 |
| `ConsentDocType` gains `age15` | type extension | §4.1, §5.1 |
| `SignInLockout` (known user) item shape: `lockedUntil` added | attribute | §5.1 |
| `UserProfile` first written (by the post-confirmation trigger), with the GSI2 email lookup | first writer | §5.1 note |
| `UserActivity` first written (by the post-auth trigger) | first writer | §5.1 note |
| `RateLimitWindow` scopes of 001 | values | §5.4 |
| `AuditEntry` actions of 001 | values | §5.4 |
| Cross-slice contract: legal baseline sequence 1 | contract | §17 open points (row for 002) |

## 2. Entities and keys

### 2.1 PendingSignUp (new)

Consents captured by `POST /v1/auth/sign-up` **before** the Cognito account exists (FR-003), and proof for the pre-sign-up trigger that the request came through the API (CL-01).

| Attribute | Value |
|---|---|
| `PK` | `SIGNUP#<emailHmac>` (hex HMAC-SHA-256 of the normalised email, HKDF label `email-lookup`, same value as the PROFILE `GSI2PK` suffix) |
| `SK` | `SIGNUP` |
| `entityType` | `PendingSignUp` |
| `nonce` | 128-bit random, base64url (compared by the pre-sign-up trigger in constant time) |
| `nonceIssuedAt` | ISO instant; the trigger accepts ≤ 5 min |
| `language` | `fr` \| `en` (FR-006) |
| `timeZone` | IANA name or absent |
| `consents` | `{ terms: { seq, versionLabel, lang }, privacy: { seq, versionLabel, lang }, age15: { seq: 1 } }` |
| `acceptedAt` | ISO instant of the submit (recorded as the consent timestamp, FR-003) |
| `sourceIpHash` | HMAC of the /24 (IPv4) or /64 (IPv6) prefix, label `rate-subject` (abuse analysis only) |
| `expiresAt` | epoch seconds, now + 7 days; refreshed by `POST /v1/auth/resend-code` |

Key builder: `keys.pendingSignUp(emailHmac)`. Registry: `{ location: 'lookup', exported: false, purge: 'TTL (7 d), deleted at confirmation' }`. It holds no email address and no password.

```json
{ "PK": "SIGNUP#9b1d0c...e4", "SK": "SIGNUP", "entityType": "PendingSignUp",
  "nonce": "q3Jk1xQd0m8b2VYz9a1cRw", "nonceIssuedAt": "2026-12-20T09:00:00.120Z",
  "language": "fr", "timeZone": "Europe/Paris",
  "consents": { "terms": { "seq": 1, "versionLabel": "1", "lang": "fr" },
                "privacy": { "seq": 1, "versionLabel": "1", "lang": "fr" },
                "age15": { "seq": 1 } },
  "acceptedAt": "2026-12-20T09:00:00.100Z", "sourceIpHash": "1d2e...", "expiresAt": 1798362000 }
```

### 2.2 SignInLockout (existing entity, two keys)

| Variant | PK | SK | Writer | Reset |
|---|---|---|---|---|
| known user | `USER#<sub>` | `LOCKOUT` | pre-auth trigger | post-auth trigger deletes it |
| unknown user (`userNotFound = true`) | `LOCKOUT#<emailHmac>` | `LOCKOUT` | pre-auth trigger | never (TTL) |

Attributes: `failedAttempts` (number), `lastAttemptAt` (ISO), `lockedUntil` (ISO, set when `failedAttempts` reaches 5), `expiresAt` (now + 24 h, refreshed on every attempt). Key builders: `keys.signInLockout(sub)` (existing), `keys.unknownSignInLockout(emailHmac)` (new). Registry for the unknown variant: `{ location: 'lookup', exported: false, purge: 'TTL (24 h), hashed subject' }`.

Update logic (one conditional `UpdateItem`, no read-modify-write race):
1. If `lockedUntil > now` → deny (`TOO_MANY_ATTEMPTS`), no write.
2. Else if `lockedUntil` exists and `≤ now` → `SET failedAttempts = 1, lastAttemptAt = :now, expiresAt = :ttl REMOVE lockedUntil`.
3. Else `ADD failedAttempts :1 SET lastAttemptAt, expiresAt`; when the returned value is ≥ 5 (`UPDATED_NEW`), a second `UpdateItem` sets `lockedUntil = now + 15 min` (condition `failedAttempts >= :five AND attribute_not_exists(lockedUntil)`).

The attempt that reaches 5 is itself allowed to proceed to Cognito (it is the 5th attempt); the 6th within 15 minutes is denied (US-003).

```json
{ "PK": "USER#5f0c...5f60", "SK": "LOCKOUT", "entityType": "SignInLockout",
  "failedAttempts": 5, "lastAttemptAt": "2026-12-20T09:10:00Z", "lockedUntil": "2026-12-20T09:25:00Z", "expiresAt": 1797844200 }
```
```json
{ "PK": "LOCKOUT#77ab...", "SK": "LOCKOUT", "entityType": "SignInLockout",
  "failedAttempts": 2, "lastAttemptAt": "2026-12-20T09:11:00Z", "expiresAt": 1797844260 }
```

### 2.3 UserProfile (first written by 001)

Written by the post-confirmation trigger (`PostConfirmation_ConfirmSignUp`) with `ConditionExpression: attribute_not_exists(PK)` (idempotent: a retried invocation is a no-op). Fields written by 001 (the rest of the global §5.1 shape is filled by later slices with their defaults):

`status: "active"`, `emailVerified: true`, `language`, `timeZone` (from the pending item, default `Europe/Paris`), `homeCountry: "FR"`, `consents: { terms: { seq, at }, privacy: { seq, at } }` (age15 is only a ConsentRecord), `tokensValidAfter` (= confirmation instant), `mfaEnabled: false`, `GSI2PK = EMAIL#<emailHmac>`, `GSI2SK = PROFILE`, `createdAt`, `updatedAt`, `version: 1`.

Updated by 001:
- `tokensValidAfter` (sign-out-all, password reset) with `version` increment;
- `mfaEnabled` (MFA sync/disable);
- `language` (`PUT /v1/me/language`, also writes the Cognito `locale` attribute).

`notify` preferences are **not** written by 001 (002/004 own FR-017 and write their defaults lazily; readers treat a missing `notify` as the FR-017 defaults).

### 2.4 ConsentRecord (existing entity, new doc type)

`ConsentDocType = 'terms' | 'privacy' | 'disc1' | 'disc2' | 'age15'`. 001 writes three records at confirmation, all with `source: "sign-up"` and the **original** `acceptedAt` from the pending item:

```json
{ "PK": "USER#5f0c...5f60", "SK": "CONSENT#age15#2026-12-20T09:00:00.100Z", "entityType": "ConsentRecord",
  "docType": "age15", "seq": 1, "versionLabel": "1", "lang": "fr", "source": "sign-up", "acceptedAt": "2026-12-20T09:00:00.100Z" }
```

`age15` is exported (registry: `exported: true`, like the other consent records).

### 2.5 UserActivity (first written by 001)

Post-auth trigger: `UpdateItem USER#<sub>/ACTIVITY SET lastSignInAt = :now, GSI2PK = INACTIVE#<yyyy-mm of now>, GSI2SK = <sub>`. 002 adds the inactivity warning/purge cancellation (FR-215) on the same item.

### 2.6 RateLimitWindow scopes of 001

| Scope | Subject | Window | Limit | Route / trigger |
|---|---|---|---|---|
| `signup-ip` | IP prefix hash | 3,600 s | 10 | `POST /v1/auth/sign-up` |
| `signup-email` | email HMAC | 3,600 s | 3 | `POST /v1/auth/sign-up` |
| `resend-ip` | IP prefix hash | 3,600 s | 20 | `POST /v1/auth/resend-code` |
| `resend-email` | email HMAC | 3,600 s | 5 | `POST /v1/auth/resend-code` (FR-004) |
| `resend-user` | sub hash | 3,600 s | 5 | custom-message trigger, `CustomMessage_ResendCode` (FR-004 hard cap) |
| `password-sub` | sub hash | 900 s | 5 | `POST /v1/me/password` |
| `mfa-disable-sub` | sub hash | 900 s | 5 | `POST /v1/me/mfa/disable` |
| `signout-all-sub` | sub hash | 3,600 s | 10 | `POST /v1/me/sign-out-all` |

Fixed windows per ADR-0012 (`W#<windowStartEpoch10>`), TTL window end + 1 h. Subjects are hashed with the `rate-subject` HKDF subkey.

### 2.7 AuditEntry actions of 001 (audit table, TTL 1 year)

| Action | Actor | Target | Writer |
|---|---|---|---|
| `auth.signup.requested` | `anon` + `sourceIpHash` | `email:<emailHmac>` | api-identity |
| `auth.signup.existing` | `anon` | `email:<emailHmac>` | api-identity (FR-005 path) |
| `auth.email.verified` | `<sub>` | `user:<sub>` | post-confirmation |
| `auth.signin.attempt` | `<sub>` or `unknown:<emailHmac>` | same | pre-auth |
| `auth.signin.locked` | same | same | pre-auth |
| `auth.signin.success` | `<sub>` | `user:<sub>` | post-auth |
| `auth.password.reset` | `<sub>` | `user:<sub>` | post-confirmation (forgot password) |
| `auth.password.changed` | `<sub>` | `user:<sub>` | api-identity |
| `auth.signout.all` | `<sub>` | `user:<sub>` | api-identity |
| `auth.mfa.enabled` / `auth.mfa.disabled` | `<sub>` | `user:<sub>` | api-identity |
| `auth.mfa.disable.failed` | `<sub>` | `user:<sub>` | api-identity |
| `account.language.changed` | `<sub>` | `user:<sub>` | api-identity |

Entries hold identifiers only: no email, password, code, token or IP address (only `sourceIpHash`) (NFR-014). Constants in `packages/shared/src/identity/audit-actions.ts`. `AuditTargetType` gains `email` (hashed subject).

Failure events are derived: an `auth.signin.attempt` with no `auth.signin.success` within 5 minutes for the same actor is a failure (Logs Insights / 002 audit viewer).

## 3. Access patterns of 001

| # | Operation | Key condition | Index | Capacity note |
|---|---|---|---|---|
| AP-01 | session guard, `GET /v1/me/session` | `GetItem USER#<sub>/PROFILE` (30-s cache) | base | 1 RCU per cold cache |
| AP-04 | current legal versions (D11) | `Query PK=LEGAL#<type>, SK begins_with <lang>#, ScanIndexForward=false, Limit=1` (60-s cache) | base | 0.5 RCU |
| AP-05 | rate limits | `UpdateItem RATE#<scope>#<hash>/W#<start> ADD count :1` | base | 1 WCU |
| AP-05 | lockout | §2.2 conditional `UpdateItem` | base | 1–2 WCU per attempt |
| 001-A | pending sign-up write | `PutItem SIGNUP#<hmac>/SIGNUP` (overwrite allowed) | base | 1 WCU |
| 001-B | pending sign-up check (pre-sign-up) | `GetItem SIGNUP#<hmac>/SIGNUP` (ConsistentRead) | base | 1 RCU |
| 001-C | confirmation | `GetItem SIGNUP#…` + `TransactWriteItems` [Put PROFILE (condition not exists), Put 3 CONSENT#, Delete SIGNUP#] | base + GSI2 | ~6 WCU ×2 (transaction) once per user |
| 001-D | activity | `UpdateItem USER#<sub>/ACTIVITY` | base + GSI2 | 2 WCU per sign-in |
| 001-E | audit | `PutItem AUDIT#<day>#0` | audit + 2 GSIs | 3 WCU per entry |
| 001-F | profile updates | `UpdateItem USER#<sub>/PROFILE ... ConditionExpression version = :v` | base | 1 WCU |

No `Scan`, no new index. Dev provisioned capacity (main 8 WCU, audit 3 WCU base) covers ≫ 1 sign-in per second.

## 4. Cross-slice contracts

- **002 (legal versions)**: when 002 publishes the first Terms and Privacy versions, they MUST be sequence 1 (`LEGAL#terms` / `fr#0001`, `en#0001`, same for privacy), because accounts created before that recorded the baseline seq 1 (D11). If 002 cannot honour it, it publishes seq 1 as the initial text and marks seq 2 material, so FR-029 asks every early user to accept.
- **002 (preferences)**: `PUT /v1/me/language` and 002's preferences endpoint share `services/api/src/identity/profile.ts#setLanguage` so the Cognito `locale` attribute never diverges from `PROFILE.language`.
- **002 (deletion, FR-024)**: sets `status = deleting` and bumps `tokensValidAfter`; the 001 session guard then rejects the user's tokens.
- **002 (staff MFA gate, FR-014)**: reads `AdminGetUser` (not `PROFILE.mfaEnabled`, which is a cache for the UI).
- **Purge (002)**: `SIGNUP#` and unknown `LOCKOUT#` items are hashed lookups with short TTLs and are not enumerated by the purge (like `RATE#`).
