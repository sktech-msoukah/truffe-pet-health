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
