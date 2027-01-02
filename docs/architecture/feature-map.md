# Feature map: Truffe

> Version 1.1 · 2026-11-28 · Author: se-architect (updated after the owner decisions of 2026-11-28: Bedrock only, ClamAV scanner, Route 53 domain, one shared account, owner-only prod deploys)
> Baseline: `docs/product/02-product-definition.md` v1.1 (single AI processor amendment of FR-196 to FR-199, US-067, F-042). Architecture: `docs/architecture/architecture.md`.
> Each slice is an SDD feature folder `specs/<NNN-name>/`, built on its branch `NNN-name`, and deployable to dev on its own.
> **Traceability rule**: every MVP FR and US is owned by **exactly one** slice (tables below). NFRs are cross-cutting. Each NFR has a primary slice where it is verified (see the NFR table in architecture.md section 16), and other slices may re-test it.

## Allocation rules used

1. Slices follow the PRD increments M1 to M5. Each slice is end to end (UI + API + data + infra + tests) and independently testable.
2. A feature (F-xxx) is normally owned by one slice. Four features are **split at FR level** because part of them can only be built and tested once another slice exists:
   - **F-003**: FR-013 and FR-015 (user TOTP MFA) go to 001. FR-014 (staff MFA gate) goes to 002, together with the back office (F-041).
   - **F-010**: FR-042 to FR-045 go to 005. **FR-047** (pending imports on the dashboard) goes to 007, and **FR-046** (trips on the dashboard) goes to 010.
   - **F-035** (vet contacts, PRD M5) moves forward to 006, because FR-176 (matching vet names during AI import) needs contacts to exist before 007.
3. A user story is owned by one slice. When one of its scenarios cites an FR owned by a later slice, the later slice runs that scenario:
   - US-018's "Trips and pending imports" scenario runs in 007 (FR-047) and 010 (FR-046).
   - US-022's "Mark as deceased" scenario: its FR-099 part (reminders cancelled) runs in 004.
   - US-011's "Shares revoked (v1.1)" scenario (FR-026) is trivially satisfied in the MVP (no shares exist). It is re-run in 014.
   - US-052's FR-069 part and US-026's FR-058 part are covered where those FRs are owned (005 and 003).
4. Every slice that adds an entity registers it in the export and purge registry, and extends the cross-account test suite (NFR-010).
5. Dashboard rabies badge: FR-042 shows a status slot (value "unknown" until 009 delivers FR-154).
6. **Platform capabilities that several slices consume go in 000**, even when no FR owns them (decision of version 1.1):
   - the **ClamAV malware-scan foundation** (ADR-0009): slice 003 already accepts user uploads (pet photos), so the scan gate must exist before 003, and the Docker-based deploy (image asset, QEMU/buildx) should be proven on the first pipeline rather than discovered in 006. 000 delivers the engine, the result contract (tag + `ScanCompleted` event) and the bucket-policy gate. Each consuming slice delivers its own reaction (003 photos, 006 documents, 007 imports);
   - the **domain, certificates and SES identity** (ADR-0014): the Web and Api aliases are created with their stacks, and 001 needs Cognito email through SES;
   - the **prod deployment gate** (ADR-0015) and the **same-account isolation** (ADR-0016): per-env bootstrap qualifiers, per-env boundaries and deploy roles, the customised OIDC subject.

## Implementation order

```mermaid
flowchart LR
  F000[000 platform-foundation] --> F001[001 identity-access-i18n-pwa]
  F001 --> F002[002 account-privacy-backoffice]
  F001 --> F003[003 pet-profiles-weight]
  F003 --> F004[004 reminders-calendar-email]
  F003 --> F006[006 documents-vet-contacts]
  F004 --> F005[005 health-records-dashboard]
  F005 --> F007[007 ai-import-review]
  F006 --> F007
  F007 --> F008[008 ai-governance-feedback]
  F002 --> F008
  F005 --> F009[009 rabies-rules-engine]
  F002 --> F009
  F009 --> F010[010 travel-readiness]
  F004 --> F010
  F008 --> F011[011 launch-readiness]
  F010 --> F011
```

Parallel tracks once 003 is merged: **{004 → 005}** in parallel with **{006}**. After 005: **{007 → 008}** in parallel with **{009 → 010}**. 002 can run in parallel with 003.

## MVP slices

| # | Spec folder | Release / increment | Product features | FRs owned | USs owned | Depends on | Parallelisable with | Executors |
|---|---|---|---|---|---|---|---|---|
| 0 | `000-platform-foundation` | MVP · M1 | none (platform). NFR baseline: NFR-005, 007, 009, **012** (scanner engine + gate), 013, 017, 020, 024, 029, **030** (DNS records), 031 | none | none | none | none | aws-infrastructure-engineer (monorepo tooling, all CDK stacks as skeletons with per-env qualifiers `tphdev`/`tphprod`, main/audit tables, buckets incl. `av-definitions`, KMS, HTTP API + JWT authorizer + `/v1/health`, Cognito pool skeleton with SES email, CloudFront + headers; **ClamAV scanner**: `services/av-scanner` image (arm64), updater + 6-hour schedule, S3 → SQS trigger, `scan-status` tags + `ScanCompleted` event, scan-gate bucket policy, AV alarms; **domain**: config placeholder + fallback, `EdgeCert` us-east-1 stack, ACM certificates, CloudFront/API aliases, SES domain identity + DKIM + MAIL FROM + DMARC + configuration set; alarms, account + per-env budgets), aws-iam-security-engineer (per-env boundary, per-env CFN execution policies and deploy policies with the `tph<env>` qualifiers, Bedrock EU-only statements, S3 tagging, ECR image assets, Route 53/ACM/SES/API-domain actions, scan-gate review, customised OIDC subject + trust policies per ADR-0015, maintainer policies for one shared account, per architecture §17), cicd-github-actions-engineer (ci.yml incl. cdk-nag, i18n check, Lighthouse/axe hooks; **deploy.yml: `main` → dev, prod only via `workflow_dispatch` with the `github.actor` / `github.triggering_actor == sktech-msoukah` guard, `v*` tags no longer deploy (release notes only), Docker + QEMU/buildx for the scanner image**, OIDC `sub` verification run), dynamodb-data-modeler (full table design from AP-01..AP-47), frontend-developer (app shell, routing, i18n framework, Amplify config from the runtime `config.json`, PWA plugin skeleton), test-writer (test harness, cross-account suite skeleton, EICAR scan-gate integration test), technical-writer (runbook skeleton: domain name + zone id, SES production access, Bedrock model access, cost-allocation tags, bootstrap commands per qualifier, prod dispatch procedure), MAIN (update the deploy line of the project `CLAUDE.md`) |
| 1 | `001-identity-access-i18n-pwa` | MVP · M1 | F-001, F-002, F-003 (FR-013, FR-015), F-008, F-009 | FR-001–FR-013, FR-015, FR-032–FR-041 | US-001–US-006, US-015, US-016, US-017 | 000 | none | backend-developer (sign-up endpoint, triggers, security events), aws-infrastructure-engineer (Cognito triggers, custom-message templates on the SES sender from 000), aws-iam-security-engineer, frontend-developer (auth screens, MFA, settings/security, offline and update UX), nextjs-ui-designer (design system, FR/EN), test-writer, qa-acceptance-tester |
| 2 | `002-account-privacy-backoffice` | MVP · M1 | F-004, F-005, F-006, F-007, F-041, F-003 (FR-014) | FR-014, FR-016–FR-031, FR-190–FR-195, FR-215 | US-007–US-014, US-065, US-066 | 001 | 003 | backend-developer (profile, consents, legal versions, export worker, deletion + purge SFN, inactivity job, admin API, audit), aws-infrastructure-engineer (export queue, purge state machine, schedules), aws-iam-security-engineer (audit immutability deny, Cognito admin scope), frontend-developer (settings, legal pages, back office shell), nextjs-ui-designer, test-writer, qa-acceptance-tester, technical-writer (legal page templates) |
| 3 | `003-pet-profiles-weight` | MVP · M2 | F-011, F-012 | FR-048–FR-061 | US-020–US-023 | 001 | 002 | backend-developer (pets API, photo pipeline: staging in `uploads/<sub>/photos/`, reaction to `ScanCompleted`, sanitised `photos/` written with `scan-status=clean`), dynamodb-data-modeler (review pet partition), aws-infrastructure-engineer (doc-processor Lambda, photo prefix, `ScanCompleted` rule for photos), frontend-developer (pet screens, crop, weight chart + table), nextjs-ui-designer, test-writer, qa-acceptance-tester |
| 4 | `004-reminders-calendar-email` | MVP · M2 | F-019, F-020, F-021 | FR-083–FR-107 | US-031–US-039 | 003 | 006 | backend-developer (series/occurrences, notification entries, sweep, email-sender, digest, SES events, unsubscribe), aws-infrastructure-engineer (Scheduler, SQS, SES configuration-set event destinations, alarms; the SES identity comes from 000), aws-iam-security-engineer (SES, scheduler role), frontend-developer (calendar views, detail panel, quick add, DnD + keyboard reschedule, notification centre), nextjs-ui-designer, test-writer (DST, month-end, idempotency), qa-acceptance-tester |
| 5 | `005-health-records-dashboard` | MVP · M2 | F-010 (FR-042–FR-045), F-013, F-014, F-015, F-016, F-017, F-018 | FR-042–FR-045, FR-062–FR-082, FR-213 | US-018, US-019, US-024–US-030 | 003, 004 | 006 | backend-developer (records API, courses/doses, appointments, timeline, optimistic locking, dashboard projection), frontend-developer (record forms, timeline, dashboard), nextjs-ui-designer, test-writer, qa-acceptance-tester |
| 6 | `006-documents-vet-contacts` | MVP · M3 (F-035 moved from M5) | F-025, F-035 | FR-114–FR-121, FR-174–FR-176 | US-042, US-043, US-058 | 003 | 004, 005 | aws-infrastructure-engineer (`ScanCompleted` rule for documents, vault lifecycle, KMS grants; the ClamAV scanner and the scan gate come from 000), aws-iam-security-engineer (KMS key policy, scan-gate re-check for the vault roles), backend-developer (uploads, `scan-result` handler: document status, delete infected, notify; doc-processor validation/sanitising, quota, links, contacts), frontend-developer (vault, viewer, contacts), test-writer, qa-acceptance-tester |
| 7 | `007-ai-import-review` | MVP · M3 | F-026, F-027, F-028, F-010 (FR-047) | FR-047, FR-123–FR-147, FR-214 | US-044–US-049 | 005, 006 | 009 | aws-infrastructure-engineer (import-pipeline SFN, workers, concurrency), aws-iam-security-engineer (narrow the Bedrock EU-only statements to the allowed model ids), backend-developer (`BedrockExtractor` behind the `PageExtractor` interface, processor + model pinned per import, `Prepare` wait on `scan-status`, page rendering, extraction schema, aggregation/matching, review/confirm, reminder proposals), frontend-developer (import wizard, camera, side-by-side review, acknowledgements), nextjs-ui-designer, test-writer (AI contract tests with recorded fixtures per allowed model, benchmark harness), qa-acceptance-tester |
| 8 | `008-ai-governance-feedback` | MVP · M3 | F-029, F-042, F-046 | FR-148–FR-150, FR-196–FR-199, FR-211, FR-212 | US-050, US-067, US-072 | 007, 002 | 009, 010 | backend-developer (quotas UI data, spend cap, AI config API: allowed Bedrock models, active model selection gated by a recorded benchmark, model settings, DISC-2 re-ack safeguard, feedback), aws-infrastructure-engineer (spend alarm), aws-iam-security-engineer (feedback page grant), frontend-developer (quota banners, admin AI model selection, feedback), test-writer, qa-acceptance-tester |
| 9 | `009-rabies-rules-engine` | MVP · M4 | F-030, F-032, F-043 | FR-152–FR-157, FR-168–FR-170, FR-200–FR-205 | US-051, US-055, US-068, US-069 | 005, 002 | 006, 007, 008 | backend-developer (`packages/rules-engine`, rules catalogue API, rabies status, reference-case runner, publication, staleness job), test-writer (≥ 40 reference cases, boundaries, DST/leap), frontend-developer (rabies status panel, public rules page, rules admin), nextjs-ui-designer, qa-acceptance-tester, technical-writer (initial rules version 2026.1 sources) |
| 10 | `010-travel-readiness` | MVP · M4 | F-031, F-033, F-010 (FR-046) | FR-046, FR-158–FR-167, FR-171, FR-172 | US-052–US-054, US-056 | 009, 004 | 008 | backend-developer (travel plans, checks, quick check, re-evaluator via streams + fan-out on publish, deadline reminders), aws-infrastructure-engineer (stream consumer, SQS), frontend-developer (trip wizard, checklist, deadlines), nextjs-ui-designer, test-writer, qa-acceptance-tester |
| 11 | `011-launch-readiness` | MVP · M5 | F-036, F-044, plus launch activities (a11y audit NFR-022, AI benchmark NFR-026, usability test NFR-025, rules verification A-05/NFR-028, legal pages final NFR-033, DPIA/RoPA NFR-018, restore drill NFR-007, load test NFR-008, ASVS review NFR-009, SES production access NFR-030, Bedrock benchmark per allowed model, first owner-dispatched prod deploy) | FR-177–FR-180, FR-206 | US-059, US-070 | all MVP slices | none | backend-developer (summary PDF worker with PDFKit tagged PDF, metrics aggregator/rollup), frontend-developer (PDF options/share, metrics dashboard), test-writer, integration-tester (load test, restore drill), qa-acceptance-tester (a11y audit, usability protocol), technical-writer (legal docs, DPIA, runbooks, user help), aws-infrastructure-engineer (prod hardening) |

Release grouping: slices 000 to 002 = M1, 003 to 005 = M2, 006 to 008 = M3, 009 to 010 = M4, 011 = M5 (public launch).

## Post-MVP slices (NOT IN MVP)

| # | Spec folder | Release | Product features | FRs | USs | Depends on | Notes |
|---|---|---|---|---|---|---|---|
| 12 | `012-web-push` | v1.1 (not in MVP) | F-022 | FR-108–FR-110 | US-040 | 004 | VAPID private key in SSM SecureString or Secrets Manager (decided in that spec). Push channel plugs into the sweep. Generic `/v1/devices` contract (architecture §18) |
| 13 | `013-ics-calendar-feed` | v1.1 (not in MVP) | F-023 | FR-111–FR-113 | US-041 | 004 | Public route with a hashed secret token, minimal fields only |
| 14 | `014-read-only-sharing` | v1.1 (not in MVP) | F-037 | FR-181–FR-186 | US-060, US-061 | 002, 005, 006 | Grant items in pet partitions (no re-keying). Re-runs the FR-026 scenario of US-011 |
| 15 | `015-category-proof-tracker` | v1.1 (not in MVP) | F-034 | FR-173 | US-057 | 006, 009 | |
| 16 | `016-rules-pack-extension` | v1.1 (not in MVP) | rules pack extension (CH, IS, LI, AD, MC, SM, VA, GB) | none (data + reference cases + possibly new rule types) | none | 009, 010 | Mostly rules-editor content. A new rule type (non-EU entry) needs an engine release (ADR-0007) |
| 17 | `017-native-mobile-apps` | v2-mobile (not in MVP) | F-045 | FR-207–FR-210 | US-071 | all MVP slices, 012 | Capacitor wrap of `apps/web` (ADR-0008), `mobile` Cognito client, native push (FCM/APNs), camera/file/share plugins, store publication. **Specialised mobile agents (Capacitor, iOS/Android build and signing, store publishing) will be created with meta-agent-v3 when we reach this slice.** |
| backlog | (not sliced yet) | Later (not in MVP) | F-038, F-039, F-040 | FR-187, FR-188, FR-189 | US-062, US-063, US-064 | 014 | Will be sliced when prioritised |
| none | none | Not planned | F-024 (Won't) | none | none | none | No FR |

## Coverage check

### Per MVP slice

| Slice | FR count | FR list | US count | US list |
|---|---|---|---|---|
| 000 | 0 | none | 0 | none |
| 001 | 24 | FR-001, 002, 003, 004, 005, 006, 007, 008, 009, 010, 011, 012, 013, 015, 032, 033, 034, 035, 036, 037, 038, 039, 040, 041 | 9 | US-001, 002, 003, 004, 005, 006, 015, 016, 017 |
| 002 | 24 | FR-014, 016, 017, 018, 019, 020, 021, 022, 023, 024, 025, 026, 027, 028, 029, 030, 031, 190, 191, 192, 193, 194, 195, 215 | 10 | US-007, 008, 009, 010, 011, 012, 013, 014, 065, 066 |
| 003 | 14 | FR-048 to FR-061 (048, 049, 050, 051, 052, 053, 054, 055, 056, 057, 058, 059, 060, 061) | 4 | US-020, 021, 022, 023 |
| 004 | 25 | FR-083 to FR-107 (083 … 107, all 25 consecutive) | 9 | US-031 to US-039 |
| 005 | 26 | FR-042, 043, 044, 045, FR-062 to FR-082 (21 consecutive), FR-213 | 9 | US-018, 019, 024, 025, 026, 027, 028, 029, 030 |
| 006 | 11 | FR-114, 115, 116, 117, 118, 119, 120, 121, 174, 175, 176 | 3 | US-042, 043, 058 |
| 007 | 27 | FR-047, FR-123 to FR-147 (25 consecutive), FR-214 | 6 | US-044, 045, 046, 047, 048, 049 |
| 008 | 9 | FR-148, 149, 150, 196, 197, 198, 199, 211, 212 | 3 | US-050, 067, 072 |
| 009 | 15 | FR-152, 153, 154, 155, 156, 157, 168, 169, 170, 200, 201, 202, 203, 204, 205 | 4 | US-051, 055, 068, 069 |
| 010 | 13 | FR-046, FR-158 to FR-167 (10 consecutive), FR-171, FR-172 | 4 | US-052, 053, 054, 056 |
| 011 | 5 | FR-177, 178, 179, 180, 206 | 2 | US-059, 070 |
| **MVP total** | **193** | | **63** | |

### Totals against the PRD

| Scope | Features | FRs | USs | Source of the expected value |
|---|---|---|---|---|
| PRD total | 46 | 213 (FR-001 to FR-215 minus the removed FR-122 and FR-151) | 72 (US-001 to US-072) | product definition |
| Non-MVP: v1.1 | F-022, F-023, F-034, F-037 | 3 + 3 + 1 + 6 = 13 | US-040, 041, 057, 060, 061 = 5 | release v1.1 |
| Non-MVP: v2-mobile | F-045 | 4 | US-071 = 1 | release v2-mobile |
| Non-MVP: Later | F-038, F-039, F-040 | 3 | US-062, 063, 064 = 3 | release Later |
| Non-MVP: Won't | F-024 | 0 | 0 | not planned |
| **Expected MVP** | **37** (PRD MVP list) | **213 − 20 = 193** | **72 − 9 = 63** | |
| **Allocated to MVP slices** | **37** (F-001 to F-021 without F-022, F-023, F-024; F-025 to F-033; F-035; F-036; F-041 to F-044; F-046) | **193** ✔ | **63** ✔ | table above |
| Allocated to post-MVP slices + backlog | 9 | 13 + 4 + 3 = 20 ✔ | 5 + 1 + 3 = 9 ✔ | |

Check (re-run on 2026-11-28 against product definition v1.1: 213 distinct FR ids defined, FR-122 and FR-151 removed; 72 US ids; 46 F ids; the single-processor amendment changed the wording of FR-196 to FR-199, US-067 and F-042 but no ids): 193 + 20 = 213 FRs, 63 + 9 = 72 USs. No FR or US is allocated twice. Version 1.1 moved no FR or US between slices. Only executor scope moved (malware-scan engine, domain/SES identity and the prod gate went into 000). The split features (F-003, F-010) are allocated per FR in the per-slice table, and their FRs appear exactly once.

### MVP feature to slice index

| Feature | Slice | Feature | Slice | Feature | Slice |
|---|---|---|---|---|---|
| F-001 | 001 | F-013 | 005 | F-028 | 007 |
| F-002 | 001 | F-014 | 005 | F-029 | 008 |
| F-003 | 001 (FR-013, FR-015), 002 (FR-014) | F-015 | 005 | F-030 | 009 |
| F-004 | 002 | F-016 | 005 | F-031 | 010 |
| F-005 | 002 | F-017 | 005 | F-032 | 009 |
| F-006 | 002 | F-018 | 005 | F-033 | 010 |
| F-007 | 002 | F-019 | 004 | F-035 | 006 |
| F-008 | 001 | F-020 | 004 | F-036 | 011 |
| F-009 | 001 | F-021 | 004 | F-041 | 002 |
| F-010 | 005 (FR-042–045), 007 (FR-047), 010 (FR-046) | F-025 | 006 | F-042 | 008 |
| F-011 | 003 | F-026 | 007 | F-043 | 009 |
| F-012 | 003 | F-027 | 007 | F-044 | 011 |
| | | | | F-046 | 008 |

### Status (as built, 2027-01-02)

| Slice | Status |
|---|---|
| 011 `011-launch-readiness` | merged, dev verified (build `86545cf`); CD-8 regression and owner actions pending |

### Schedule slip candidates

If the schedule slips, these PRD "Should" features can move to v1.1, and their slices shrink accordingly: F-012 (in 003), F-017 (in 005), F-033 (in 010), F-035 (in 006, except that FR-176 matching would then be dropped from 007), F-036 and F-044 (in 011), and F-046 (in 008). No "Must" moves without the product owner's decision.
