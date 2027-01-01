# Record of processing activities (RoPA), Truffe

> **DRAFT for the owner's and counsel's review. Not signed, not a legal opinion.**
> Task T052, slice 011, scenario LA-06. Requirements: NFR-018, NFR-017, NFR-020. Sign-off: OA-11 (box at the end).
> Drafted on 2027-01-01 from the repository (architecture v1.2, global data model v1.14, ADRs 0003, 0004, 0011, 0013, 0014, 0017, 0018, the product definition and the infrastructure code). Every retention period cites its source file. Where a statement could not be confirmed in a file, it is marked **[TO CONFIRM]** and repeated in section 12.

Abbreviations used for sources:

| Short | File |
|---|---|
| PD | `docs/product/02-product-definition.md` ("Business data entities" table, NFR-014, NFR-017 to NFR-021, A-10, A-11, A-15) |
| DM | `docs/architecture/data-model.md` (§4 keys, §8 TTL table, §11 purge and "not deleted by the purge") |
| AR | `docs/architecture/architecture.md` (§8.3 S3 lifecycle, audit table, backups, queues) |
| ADR-n | `docs/adr/00nn-*.md` |
| INFRA | `infra/lib/constructs/*.ts` |

## 1. Controller and contacts (owner to complete)

| Field | Value |
|---|---|
| Controller (legal name and legal form) | `[OWNER: legal entity or natural person operating Truffe]` |
| Registered address | `[OWNER: address]` |
| Registration number (SIREN or equivalent) | `[OWNER]` |
| Privacy contact (mailbox published in the Privacy Policy, NFR-019) | `[OWNER: privacy contact address]` |
| Data protection officer | `[OWNER: appointed / not required, with reason]` |
| EU representative | `[OWNER: not applicable if established in the EU]` |
| Supervisory authority | `[OWNER: CNIL, or the authority of the controller's establishment]` |
| Joint controllers | None identified. `[OWNER to confirm]` |

No personal data of the owner or of counsel is recorded in this draft.

## 2. Scope and system summary

Truffe is a bilingual (FR/EN) health companion for dogs, cats and ferrets (PD, Vision). Users are pet owners ("owners"), plus staff roles (support, rules editor, admin; PD A-16). Hosting: one AWS account shared by `dev` and `prod` (ADR-0016), primary region **eu-west-1 (Ireland)** (ADR-0017). Production data is never used in non-production environments (NFR-013, PD).

Key facts used in this record:

- Pet data alone is not special-category data (Art. 9) (PD A-11). Documents are treated as containing owner personal data (name, signatures, stamps).
- No third-party trackers, analytics or advertising; metrics are computed server-side from aggregated data (NFR-021, PD). No consent banner, only strictly necessary storage (PD A-09).
- Owner personal data is not extracted from documents by the AI step (FR-129, NFR-021, PD).
- Staff never read pets, records or documents (FR-191; ADR-0013). `api-admin` is limited to `USER#*`, `DELETION#*`, `RATE#*`, `CONFIG#*`, `AISPEND#*` key prefixes and reads only `PROFILE`, `COUNTERS`, `ACTIVITY`, `QUOTA#` in user partitions (DM §8, "api-admin partition allow-list").

## 3. Recipients and processors

| Recipient | Role | Service and data | Location | Basis for the transfer statement |
|---|---|---|---|---|
| Amazon Web Services EMEA SARL | Processor (AWS GDPR DPA) | All hosting: DynamoDB (main and audit tables), S3 (documents, exports, web), Lambda, API Gateway, Cognito (email, credentials, MFA), SES (reminder and authentication emails), SQS, Step Functions, EventBridge, KMS, CloudWatch Logs, X-Ray, Route 53, CloudFront | eu-west-1 (Ireland). CloudFront serves the static SPA from edge locations and the TLS certificate for CloudFront is issued in us-east-1; neither holds user content (AR §8.3 "web" bucket, ADR-0017). **[TO CONFIRM: edge logs and CloudFront request metadata (IP addresses) handling, see section 12, item 5]** | ADR-0017, ADR-0004, NFR-017 |
| Amazon Bedrock (AWS EMEA SARL) | Processor, the **only** AI processor (PD A-10, ADR-0004) | Page images of documents the user chooses to import; returns structured fields. `Converse` API, `eu.` inference profiles only (IAM allows only EU profiles and EU foundation models and denies others) | Routed inside EU regions (geographic cross-region inference), called from eu-west-1 (ADR-0004 §2, ADR-0017). No use for training (NFR-017; AWS Bedrock terms, **[TO CONFIRM: owner confirms the AWS DPA, including Bedrock, applies, OA-11]**) | ADR-0004 "Consequences" |
| GitHub | Not a recipient of user data | Source code and CI only. No personal data of users | n/a | ADR-0015 |
| Other processors | None. No analytics, email marketing, payment, push or crash-report provider in the MVP | n/a | n/a | NFR-021; v1.1 web push and calendar feed are not built |

**Transfers outside the EEA: none** for user data (NFR-017, ADR-0017). The only non-Irish regional item is the CloudFront ACM certificate (us-east-1), which holds no personal data. Staff and maintainers access AWS from wherever they are; remote access by AWS personnel is covered by the AWS DPA **[TO CONFIRM: counsel to state the AWS Data Privacy Framework or SCC position in the Privacy Policy]**.

## 4. Processing activities

Lawful bases follow NFR-018 (PD): performance of the contract (Terms) for core processing, legitimate interest for security logs. Bases for the other rows are my proposal from the same principles and need counsel's confirmation.

| # | Purpose | Data subjects | Categories of data | Lawful basis | Recipients | Main retention (see section 5) |
|---|---|---|---|---|---|---|
| P1 | Account creation, authentication, MFA, sessions | Owners, staff | Email, password hash and MFA secret (in Cognito), status, created date, last sign-in, language, time zone, home country, display name, consent records (Terms, Privacy, DISC-1, DISC-2, age declaration) | Contract (Terms) | AWS | Account life; purge within 30 days after deletion |
| P2 | Pet profiles and health records (pets, identification numbers, passports, weights, vaccinations, treatments, medication, visits, conditions, photos) | Owners (data about their pets, indirectly about the owner: chip number, prescriber name) | Listed in PD "Business data entities" | Contract | AWS | With pet or account |
| P3 | Document vault (scanned passports, certificates, prescriptions) and vet contacts | Owners, third-party vets (professional contact data) | Files (original and renditions, may show owner data, signatures, stamps), titles, notes; vet clinic and name, phone, email, address | Contract (owner's file storage). Vets: legitimate interest of the owner as a user of the service **[counsel to confirm]** | AWS (S3 with KMS CMK, ClamAV scan in Lambda) | Until deleted by the user, with the pet (if linked only to it) or with the account |
| P4 | AI-assisted import of documents into records (extraction, review, confirmation) | Owners, third parties appearing in documents | Uploaded files, page images, extraction proposals (field values, confidence, source page), user decisions, model id, token and page counts | Contract (feature requested by the user, started by the user, confirmed by the user, DISC-2) | AWS, **Amazon Bedrock** (EU) | See section 5 (30-day rules) |
| P5 | Reminders, calendar, in-app notifications and reminder emails | Owners | Reminder series and occurrences, notification entries, sent markers, email delivery status (bounce, complaint, suppression), notification preferences | Contract; email reminders only to users who left them on (preference) | AWS (SES) | 30 days to 13 months |
| P6 | Rabies validity and travel readiness (rules engine, saved trips, check results) | Owners | Trip name, pets, origin, destination, entry and return date, check results (rules version, status, deadlines) | Contract | AWS | With account; last 10 results per plan |
| P7 | Data subject rights: export and erasure, inactivity purge | Owners | Export archive (all user data except system metadata), deletion evidence (pseudonymised id, trigger, dates), notices of the 36-month inactivity rule (PD A-15) | Legal obligation (Art. 15, 17, 20) for export and erasure; legitimate interest (accountability) for deletion evidence **[counsel to confirm]** | AWS | 7 days (export file); 3 years (evidence) |
| P8 | Security logging and abuse prevention: audit trail, rate limiting, sign-in lockout, idempotency, application logs | Owners, staff | Audit entries (actor id, action, target, time, reason; identifiers only), hashed rate-limit subjects, hashed email lookups, request logs without record or document content (NFR-014) | Legitimate interest (NFR-018) | AWS | 24 h to 1 year; logs 30 days |
| P9 | Staff back office: support actions, rules publication, AI configuration, feedback inbox | Staff (and owners in support cases) | Staff sub, display-name snapshots in rules items and configuration history, support reasons, audit entries | Legitimate interest (regulatory traceability, security) | AWS | Rules items: see P9 note and section 6 |
| P10 | User feedback and bug reports | Owners | Category, free text (may contain personal data), import reference, permission to view the page | Contract or legitimate interest (product support) **[counsel to confirm]** | AWS | 12 months after resolution |
| P11 | Product metrics (goals G1 to G6) and AI cost control | Owners (markers), aggregate only in output | Per-user internal markers (see section 7), aggregate counters, monthly AI spend and quota usage | Legitimate interest (operating and measuring the service, no profiling, no third party) **[counsel to confirm]** | AWS | See sections 5 and 7 |
| P12 | Resilience: backups, failure queues | Owners | Copies of P1 to P11 (point-in-time backups); failure records | Legitimate interest (availability, NFR-007) | AWS | 35 days; 14 days |

Children: the product definition has an age declaration record (`age15`, DM §4.1, ConsentRecord). No specific processing of children's data is planned **[OWNER: confirm the age rule and wording with counsel]**.

## 5. Retention per entity

All TTL values are from `docs/architecture/data-model.md` §8 (DM §8) unless another source is named. TTL deletion by DynamoDB is asynchronous (usually within a few days); every reader treats `expiresAt <= now` as absent (DM §8). Erasure on request completes within 30 days (FR-023, PD NFR-019) and leaves backups within 35 days (AR §12 "Backups", FR-024).

### 5.1 User partition and account data

| Entity / data | Retention | Source |
|---|---|---|
| Cognito user (email, password hash, MFA) | Deleted first by the account purge (`AdminDeleteUser`, first state of `account-purge`) | AR §12 "Account purge" (purge-worker); DM §11 |
| `UserProfile`, `UserCounters`, `UserActivity`, preferences | Account life; purged with the account. Inactive accounts: purge after 36 months without sign-in plus 30 days' notice | PD "User account" row and A-15; DM §4.1 |
| `ConsentRecord` | Account life; pseudonymised deletion evidence 3 years (see `DeletionEvidence`) | PD "Consent" row; DM §4.1 |
| `LegalNoticeMarker` | No TTL; kept for the account's life as proof the notice was sent; purged with the partition; not exported | DM §8 (FR-029); DM §11 |
| `PendingSignUp` | 7 days, deleted at confirmation | DM §8 (FR-003) |
| `PendingEmailChange` | 24 h, deleted on verification | DM §8 (FR-018) |
| `SignInLockout` (known and unknown user) | 24 h after the last attempt | DM §8 (FR-008) |
| `CalendarFilter` | With the account | DM §8 |
| `MonthlyActive` | Reserved, never written | DM §4.1, §11 |
| `PushDevice`, `CalendarFeed`, `ShareGrant`, `ShareInvite` | **v1.1, not built**: out of scope of this record until built. Planned: device 90 days after last delivery; grant revocation or expiry plus 30 days; invite expiry | DM §8; PD "Share grant", "Push device" |

### 5.2 Pets, health records, documents, vet contacts, trips

| Entity / data | Retention | Source |
|---|---|---|
| `Pet`, `PetIdentification`, `Passport`, `WeightEntry`, `HealthRecord` (all subtypes), `ReminderSeries`, `ReminderOccurrence`, `PetDocumentLink`, `RecordDocumentLink`, `VetContact` | With the pet or account; pet deletion is a Step Functions purge; purge within 30 days | PD "Business data entities"; DM §8 ("none (with the document, the pet or the account)"); DM §11 "Pet deletion" |
| `PetPhotoUpload` (pet photo staging record) | `requestedAt` + 1 day; the staging object is deleted after processing, else the `uploads/` S3 rule (31 days) | DM §8; AR §8.3 |
| Pet photos (`photos/<sub>/<petId>/...`) | With the pet (deleted by the pet purge `s3` unit) | AR §12 "Pet deletion"; DM §11 |
| `Document` `pending_upload` / `processing` | 1 day | DM §8 (FR-114) |
| `Document` `rejected` | `rejectedAt` + 7 days | DM §8 (FR-119) |
| `Document` `available` / `deleting` | No TTL. Until deleted by the user, with the pet (if linked only to it), or by the account purge. A `deleting` document is finished by retry, the daily `account-jobs` reconciler (`DOCDELETE` bucket, 011 CL-29) or a purge | DM §8; AR §9 "Retention" |
| S3 `vault/<sub>/<docId>/` (originals, renditions, thumbnails) | As the `Document`. Standard, then Standard-IA after 30 days (storage class only). **Versioning on: noncurrent versions expire after 30 days** | AR §8.3 (documents bucket row) |
| S3 `uploads/` (staging) | Expire after 31 days; incomplete multipart uploads aborted after 1 day | AR §8.3 |
| `TravelPlan`, `PetTripLink` | With the account or the pet; past trips kept until deleted by the user | PD "Travel plan"; DM §8 |
| `CheckResult` | Last 10 per plan (older ones removed by the writer) | PD "Check result"; DM §4.1 |
| `SummaryJob`, S3 `summaries/` | The route renders the PDF synchronously and stores nothing (011 CL-01). `SummaryJob` never written; S3 `summaries/` rule 1 day | DM §8 (1.14); AR §8.3 |

### 5.3 AI import (P4)

| Entity / data | Retention | Source |
|---|---|---|
| `Import` `META` and `FILE#` of a draft | created + 1 day (rewritten to created + 30 days at submit) | DM §8 (FR-134, 007 CL-04, CL-25) |
| `Import`, `ImportFile`, `ImportPageResult`, `ExtractionProposal` (unconfirmed) | created + 30 days | DM §8 (FR-134) |
| `ImportFile` (confirmed) | confirmed + 30 days | DM §8 (FR-134) |
| `ImportPageResult`, `ExtractionProposal` (confirmed) | created + 30 days (decisions aggregated into metrics first) | DM §8 (1.10) |
| `ReminderProposal` | confirmed + 30 days | DM §8 (007 CL-28) |
| `Import` `META` after confirmation | No TTL (history: target pet, status, model id, counts, dates); purged with the account | DM §8 (1.10) |
| S3 `imports/<sub>/<importId>/<fileId>/` (sanitised originals and pages) | Lifecycle `imports-expire`: 30 days, noncurrent 1 day | AR §8.3 amendment (spec 007) |
| Data sent to Bedrock | Not stored by Truffe beyond the rows above. Retention inside Bedrock: **[TO CONFIRM against the current AWS Bedrock data protection page, see section 12, item 3]** | ADR-0004 |
| `AiQuotaUsage`, `AiSpend` | Month end + 400 days | DM §8 (1.10) |
| `AiConfig` (current) / `AiConfigHistory` | current: no TTL (no personal data; holds the updating staff sub); history: `changedAt` + 365 days | DM §4.4, §8 (FR-198) |

### 5.4 Reminders, notifications and email (P5)

| Entity / data | Retention | Source |
|---|---|---|
| `NotificationEntry` pending | `sendAtUtc` + 30 days | DM §8 (FR-107) |
| `NotificationEntry` processed | 30 days after processing | DM §8 (NFR-006) |
| `SentMarker` | 30 days | DM §8 |
| `Notification` (in-app) | 13 months (396 days) | DM §8 (NFR-020); PD "Notification" |
| `Notification` of type `document_rejected` | **30 days** for items created from 011 on (older items keep 13 months). It carried the document title | DM §8 (011 CL-30, open point 8) |
| Email address used for sending | Read from Cognito at send time (`AdminGetUser`); not copied to the table | DM §17 open point 2 (closed) |
| SES suppression state | **[TO CONFIRM: where suppression state is stored and for how long; the data model lists AP-24 without a TTL]** | DM AP-24 |

### 5.5 Rights, security and staff (P7 to P9)

| Entity / data | Retention | Source |
|---|---|---|
| `DataExport` | `pending`: requested + 8 days; `ready`: `availableUntil` + 1 day | DM §8 (FR-021) |
| S3 `exports/<sub>/` archive | 7 days (hard limit) | AR §8.3 (FR-021) |
| `ExportGate` | 25 h | DM §8 (FR-022) |
| `DeletionEvidence` (pseudonymised: HMAC of the sub, trigger, requested and completed dates) | **3 years**, not removed by the purge | DM §8 (FR-027); DM §11 "Not deleted by the purge" |
| `AuditEntry` (audit table, immutable, identifiers only, no record or document content) | **1 year** (TTL = timestamp + 365 days). Keeps the actor `sub`, including of a deleted user, for up to 1 year (legitimate interest, Privacy Policy states it, 002 CL-12) | AR §8.1 audit table; DM §2.2, §8 (FR-194, NFR-014); DM §11 |
| `RateLimitWindow` (hashed subject) | window end + 1 h, at most about 25 h | DM §8 (NFR-011); DM §11 |
| `IdempotencyRecord` (may hold a response payload) | 24 h | DM §8 (NFR-034); DM §11 |
| `Feedback` | 12 months after resolution (`resolvedAt` + 365 days); none while open (purged with the account) | DM §8 (FR-212) |
| Rules items with staff names (see section 6) | Permanent | DM §11, DM §17 open point 12 |

### 5.6 Logs, backups and failure queues

| Item | Retention | Source |
|---|---|---|
| Application logs (CloudWatch, Lambda, explicit log groups) | **30 days** in dev and prod; no record, document, password or token content (NFR-014) | ADR-0011; `infra/lib/constructs/app-function.ts` (`RetentionDays.ONE_MONTH`); PD NFR-020 |
| CloudFront and S3 access logs (prod only, optional) | 30 days | AR §8.3 (logs bucket row) **[TO CONFIRM that the bucket is enabled in prod]** |
| Security trail | 1 year in the audit table (ADR-0011: CloudWatch is not the security archive) | ADR-0011 |
| DynamoDB point-in-time recovery, main table | **35 days, prod only** (dev: off). Deleted data leaves the backups within 35 days | AR §8.1 "Prod: PITR on with 35-day recovery"; FR-024, NFR-020 |
| S3 noncurrent versions | 30 days (documents), imports 1 day | AR §8.3 |
| Failure queues, see section 8 | 14 days | INFRA (`retentionPeriod: Duration.days(14)`) |
| Malware scan queues (ClamAV) | 4 days (queue), 14 days (dead-letter) | `infra/lib/constructs/malware-scan.ts` |

## 6. Staff names in rules items (global open point 12, 004 S-8)

- **What**: the rules items `RulesCatalog`, `RulesVersion`, `RulesVerification`, `ReferenceCaseRun` keep the staff account id (`publishedBy`, `updatedBy`) and display-name snapshots (`publishedByName`, `updatedByName`, `byName`) of the staff who drafted, verified or published a rules version (DM §5.4, DM §11).
- **Purpose**: regulatory traceability of the rabies and travel rules shown to owners (last-verified date, verified by, rules version).
- **Basis**: legitimate interest of the controller (accountability for published rules). **[OWNER and counsel: confirm]**.
- **Retention**: **permanent**. The items are global, not exported and not purged, and they survive deletion of the staff account (DM §11 "Not deleted by the purge"; DM §17 open point 12). They are never shown to owners or the public (009 OQ-13).
- **Decision needed**: accept permanent retention, or set a limit, or replace the name with a role label on staff departure. See item 1 in section 12.
- **Staff information**: staff must be told (internal notice). `[OWNER: wording]`

## 7. Metric markers (slice 011, data model v1.14)

- **What**: five internal timestamps on the owner's `COUNTERS` item (`USER#<sub>`): `mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth`. Single writer `metrics-aggregator`, fed from the main table stream (DM §5.1 and §11; `specs/011-launch-readiness/data-model.md` §2.2).
- **Purpose**: count goals G1 to G6 (activation, retention) without third-party analytics (NFR-021).
- **Where the output goes**: `MetricAggregate` items (`METRICS#<yyyy-mm>`, `METRICS#ALL`, `METRICS#META`) hold counts, closed dimensions (species, outcome, reason, histogram bucket) and one instant only, **no personal data** (`specs/011-launch-readiness/data-model.md` §2.1 and §8 invariants; DM §11).
- **Retention**: markers stay with the user partition and are purged with it. Not exported (operational metadata). Aggregates: no personal data, no purge (DM §11).
- **Basis**: legitimate interest. **[counsel to confirm]**. Whether the markers must be listed in the export (they are derived operational data) is left to counsel.

## 8. Failure queues

Six SQS queues receive records of failed asynchronous work. **None has a consumer.** All have a 14-day retention (INFRA, `retentionPeriod: Duration.days(14)` in `account.ts`, `imports.ts`, `metrics.ts`, `pets.ts`, `reminders.ts`, `travel.ts`; names from the same files). Access is limited to the maintainer policies in `iam/` (inspection by the operator, ADR-0003, AR §10.1 and §12). Queues are encrypted by the queue service **[TO CONFIRM: SSE type]**.

| Queue (`truffe-pet-health-<env>-...`) | Fed by | Expected content | Source |
|---|---|---|---|
| `notifications-failed` | reminder sender / sweep (`reminders.ts`) | Lambda failure record: user and reminder identifiers, error, never email body | AR §11.2 |
| `export-failed` | `export-worker` (async, 2 retries, 6 h) | Identifiers of the export request (sub, export id) and the error | ADR-0003 amendment; AR §12 |
| `imports-failed` | `import-worker`, `doc-processor` rules | Identifiers of the import and file | AR §10.1 item 4 |
| `pets-failed` | `pet-purge` Step Functions catch, `doc-processor` | Identifiers of the pet and owner ("ids only", 003 CL-12, AR §12 "Pet deletion") | DM §11 "Pet deletion" |
| `trip-reevaluation-failed` | `trip-reevaluator` (stream consumer) | DynamoDB stream failure metadata (shard and sequence range), not the record | ADR-0003 |
| `metrics-aggregation-failed` | `metrics-aggregator` (stream consumer) | same as above | ADR-0003 amendment |

Statement to confirm: these messages hold **identifiers and error text only, no health-record, document or email content** (NFR-014). **[TO CONFIRM by a test that inspects one real failure message per queue in dev, owner-approved; see section 12, item 6.]** The owner's 004 R-15 and R-17 triage statements (who reads the queues, and when) are tracked in `docs/quality/011-launch-readiness/`.

## 9. Security measures (Art. 32)

| Area | Measure | Source |
|---|---|---|
| Transport | TLS 1.2 or later, HSTS, strict CSP | NFR-009 (PD) |
| Encryption at rest | DynamoDB and S3 encrypted; user content in S3 under a customer-managed KMS key per environment, with usage granted only to named app roles; maintainers have no `Decrypt` | ADR-0013; AR §8.3 |
| Access control | Server-side ownership check on every operation, "not found" on foreign resources; automated cross-account tests | NFR-010 (PD) |
| Staff separation | Staff cannot read pets, records or documents; `api-admin` key prefix allow-list; staff MFA | FR-191, NFR-013; DM §8 |
| Authentication | Cognito with TOTP MFA, session epoch check (`tokensValidAfter`), lockout after 5 failed attempts, access tokens of 1 h at most | AR §6.1; NFR-015 |
| Malware | Every upload scanned by ClamAV before display, download or AI processing; infected files rejected | NFR-012; ADR-0009 |
| AI | Only EU inference profiles; model allow-list with audit; prompt-injection resilience; structured output only; no secrets (IAM auth); monthly spend cap | ADR-0004; NFR-013, NFR-016 |
| Immutable audit trail | App roles may only `PutItem` and `Query` the audit table; explicit Deny on update and delete | AR §8.1 audit table; DM §2.2 |
| Rate limiting | Per account and per origin; fail closed on summaries | ADR-0012; NFR-011 |
| Log hygiene | No record, document, password or token content in logs | NFR-014 |
| Least privilege and IAM | Per-function roles, permissions boundary, maintainer policies in `iam/` | `aws-stack-standards`; `iam/README.md` |
| Resilience | PITR 35 days in prod, deletion protection, S3 versioning | AR §8.1; NFR-007 |
| Data minimisation | No owner personal data extracted from documents; location metadata stripped from images; pseudonymised deletion evidence | FR-129, FR-056, FR-119; DM §4.4 |
| Environments | No production data in dev or test | NFR-013 |
| Supply chain | Dependency audit, CI gates, OIDC deployment without long-lived keys | `aws-stack-standards` |

## 10. Data subject rights

Access and portability by export (FR-020; legal limit 1 month, target 24 h), erasure (FR-023, at most 30 days, backups within 35 days), rectification by in-app editing, privacy contact in the Privacy Policy, answer within 1 month (NFR-019, PD). Export is limited to one per 24 h and the archive lives 7 days (DM §8). Objection to legitimate-interest processing (P8 to P11): by writing to the privacy contact `[OWNER: procedure]`.

## 11. Data breach and review

Breach notification procedure, 72-hour clock and register: **[OWNER: not documented in the repository at drafting; see section 12, item 9]**. This record is reviewed: at each new processor or purpose, at each data-model change that adds an entity (the export and purge registry already forces a registry entry, DM §11), and at least yearly.

## 12. Open items for the owner's decision

| # | Decision or confirmation | Where it matters |
|---|---|---|
| 1 | Staff names in rules items are kept permanently after staff leave: accept, set a limit, or anonymise to a role label. Inform staff. | section 6 |
| 2 | Confirm the lawful bases marked "counsel to confirm" (vet contacts, deletion evidence, feedback, metrics markers). | section 4, 7 |
| 3 | Confirm the AWS DPA, including Amazon Bedrock, applies to this account, and record the Bedrock prompt and output retention position (AWS states no storage or training use; verify the current page and the inference-profile destination regions are EU only for the chosen model). | sections 3, 5.3 |
| 4 | Fill the controller identity, privacy contact, DPO decision, EU representative and supervisory authority fields. | section 1 |
| 5 | Decide how CloudFront and S3 access logs (IP addresses) are handled in prod: enabled or not, 30 days. | sections 3, 5.6 |
| 6 | Approve a one-off dev inspection of one failure message per queue to confirm "identifiers only", and decide who triages the queues and how often (004 R-15, R-17). | section 8 |
| 7 | Confirm where SES suppression state is held and its retention. | section 5.4 |
| 8 | Confirm the age rule (age declaration 15) and whether any child-specific measure is needed. | section 4 |
| 9 | Adopt a personal-data breach procedure and register (not in the repository). | section 11 |
| 10 | State the AWS transfer mechanism wording (Data Privacy Framework or SCC) for remote access by AWS, and the v1.1 features (web push, calendar feed, sharing) must update this record before they ship. | sections 3, 5.1 |

## 13. Sign-off (OA-11)

| Role | Name | Date | Signature / decision |
|---|---|---|---|
| Owner (controller) | `[OWNER]` | `[date]` | `[ ] approved  [ ] approved with changes  [ ] rejected` |
| Counsel | `[COUNSEL]` | `[date]` | `[ ] reviewed` |

Version history: 0.1 draft, 2027-01-01 (T052).
