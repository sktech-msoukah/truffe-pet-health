# T062 QA acceptance, feature 002 (US-007 to US-014, US-065, US-066)

Target: AWS dev, main 4e16f2e (deploy run 51297190497). Evidence: dev-verification.md. Not run against prod.

| US | Scenarios | Evidence | Result |
|---|---|---|---|
| US-007 staff access (FR-014, FR-190) | non-staff 404 on all 12 admin routes; staff without MFA 404; after MFA 200 with roles; MFA disable refused for staff; role removal closes access | admin.acceptance 11/11 | pass |
| US-008 preferences (FR-016) | If-Match round trip, stale 409 VERSION_CONFLICT, language in session and Cognito locale | account.acceptance (after PR #29: single version bump) | pass |
| US-009 email change (FR-018) | wrong password 400, pending masked, old email still valid | account.acceptance | pass |
| US-010 export (FR-020..022) | request, download, 24 h gate 429 with retryAt | account.acceptance (429 fixed by PR #29); export-failed queue empty | pass |
| US-011 to US-012 deletion | start, purge state machine, re-sign-up | deletion.acceptance 8/8; state machine execution SUCCEEDED | pass |
| US-013 inactivity (FR-215) | warn phase writes inactivityWarnedAt | account-jobs runs (retry) but mail 'skipped' | ENVIRONMENT-BLOCKED (OQ-1, no SES sender, SSM from-email absent); purge phase and schedule verified |
| US-014 acceptances (CL-02) | pending acceptances gate and acknowledgement | account + admin suites | pass (note 30 s cache) |
| US-065 support search and actions | exact search metadata only, partial 400, disable/enable with reason, MFA reset with attestation, support deletion 202 | admin.acceptance | pass |
| US-066 roles and audit | support 404 on audit, self role change 403, roles change, audit shows reason | admin.acceptance | pass |

Smoke 35/35. api-5xx-rate alarm OK. Defects found and fixed during this feature: export 429 wire format, double version bump (PR #29). Open notes: guard cache delays (30 s session, 60 s staff, incl. negative results) are by design but user-visible; US-013 warn phase needs a sender to verify (OQ-1).
Verdict: PASSED, one environment-blocked scenario.
