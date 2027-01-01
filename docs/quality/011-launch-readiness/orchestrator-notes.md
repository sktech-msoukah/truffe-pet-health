# 011 orchestrator notes

## Cost decisions

- CD-1 metrics stream consumer: approved ON, 2027-01-01.
- CD-2 PDF Lambda (api-reports): approved ON, 2027-01-01.
- CD-3 Bedrock benchmark: approved 2027-01-01, Nova Lite only, capped at USD 0.50, one run; the orchestrator opens and closes the window.
- CD-4 dev restore drill: approved once, 2027-01-01. The prod drill stays an owner task (OA-12).
- CD-5 bounded dev load test: approved once, 2027-01-01.
- CD-6 alarms: decided at the end of the project. Built with every alarm switched off.
- CD-7 domain + SES: decided at the end of the project. SES stays OFF.
- CD-8 end-of-project dev regression run: approved once, 2027-01-01.
- CD-9 backup changes (PITR, AWS Backup): OFF.
- CD-10 Cognito Plus breached-password check: OFF.

## Dependencies (T002, 2027-01-01)

- services/api: `pdfkit` 0.21.0, with `@types/pdfkit` 0.17.7 (dev).
- Root devDependency: `autocannon` 9.0.0. Workspaces don't include `tools/`.
- `i18next-resources-to-backend` was not installed; T021 installs it only if it needs it.
- `npm audit --omit=dev` shows only the existing moderate advisories (aws-cdk-lib glob and minimatch). None comes from the new packages.

## Context

- Branch `011-launch-readiness` is in the shared worktree `truffe-pet-health-004`.
- The 010 close-out (T044, T045, T047, T048) is waiting for the owner's SSO renewal, on branch `010-close-out`.

## Carry-overs between tasks

- T007 added the `reports`, `metrics` and `alarms` config keys without tests. The wave 4 infra task must add config.test.ts assertions for the validator bounds and for every alarm flag being false in dev and prod.
- T006 IAM pre-check (iam-precheck.md) findings that later tasks must apply:
  - T012: `api-reports` gets no GSI1 grant and no 005 GSI1 helpers, because of F-1 / CL-05.
  - T030: the grants in §1-2, including `account-jobs` S3 delete (F-2) and the `api-admin` AISPEND read-only split.
  - T033: widen the operator failure-queue triage grant.
  - The maintainer policies are shared by dev and prod, so the orchestrator never passes `--with-maintainer-roles`; the owner applies that change in OA-1.
- T010 ADR-0020 gaps:
  - G-1: the import-originals render loop has no 75 s time budget. It is a backend fix, to be added to a wave 5 follow-up task.
  - G-2: outbound network is open. Accepted in the ADR.
  - G-3: reserved concurrency and the throttle alarm (FU6-05 / CD-6) are decided at the end of the project.
  - G-4: the DynamoDB grants cannot be limited per user. Accepted in the ADR.
  - The owner signs OA-10.
- T003 data model v1.14 (amendments F-01 to F-14). Carry-overs:
  - T015 applies F-01 to F-09 and F-13.
  - T018 covers F-10, the pet purge unit DOCDELETE keys, and F-11, the import-originals `document_rejected` 30-day TTL. F-11's file is outside T018's list, so it is added to T018.
  - T030 adds the 4 aggregator filter patterns and `dynamodb:ConditionCheckItem` on `USER#*` for `metrics-aggregator` (F-03).
  - CL-11 is amended to 4 filter patterns.
