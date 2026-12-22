# T062 QA acceptance on dev, 2026-12-22

Target: aws-dev. Web https://d2u0zjodu9vryo.cloudfront.net, API https://q45q0d0j7l.execute-api.eu-west-1.amazonaws.com, pool eu-west-1_eyRtHfpoO (profile AdministratorAccess-704031302855, dev only).
Suite: `tests/e2e-dev/dev-acceptance.spec.ts` (Playwright, real browser against the real deployment; config `tests/e2e-dev/playwright.config.ts`; projects chromium 1280 px and mobile-320).
Run: `RUN_ACCEPTANCE=1 SMOKE_API_URL=<ApiUrl> SMOKE_WEB_URL=<WebUrl> ACCEPTANCE_EMAIL_BASE=qa@example.com AWS_PROFILE=... npx playwright test --config e2e-dev/playwright.config.ts`
Evidence: screenshots in `qa-evidence/` (21 files). Sign-up request id example: `Ix1Apj10joEEM6g=` (202), `Ix1lKjBBDoEEMdg=` (202).

Result: 26 tests passed (24 + 2 mobile), 0 product bug found. Budget: 7 sign-up calls (limit ~8), no 429/503 seen. Run 1 had one failure in the test (the sign-in navigation was aborted by my own `goto`), fixed in the test, user A re-run from scratch: 12/12.
Accounts are confirmed by `AdminConfirmSignUp` + `email_verified=true` (no mailbox, OQ-2): the real emailed-code path is MANUAL-OWNER.

## Per user story

| US | Verdict | Evidence |
|---|---|---|
| US-001 sign-up | PASS (UI) | successful sign-up in a fr-FR browser, "Vérifiez votre e-mail" (`us001-signup-success-fr.png`); weak password / terms / age / `claire@` refused client side, nothing sent (`us001-validation-en.png`); same email again gives the same neutral screen and Cognito holds one user for it. Server-side language `fr` and the consent items: covered by `identity.acceptance.test.ts` (T085). MANUAL-OWNER: arrival of the "someone tried to sign up" email to the existing holder. |
| US-002 verify | PASS (partial) + MANUAL-OWNER | wrong code refused (`us002-wrong-code.png`), resend answers neutrally, unverified sign-in goes to /verify-email, `/app` unreachable and SRP gives `UserNotConfirmedException`; consent recovery /consents then /app (`us002-consent-recovery.png`). MANUAL-OWNER: valid code entry (FR-004), expired code, 6th resend in an hour (CL-06 recorded by T061). |
| US-003 sign-in | PASS | sign-in lands on `/app` "Mon espace" (`us003-dashboard-fr.png`); wrong password and unknown email give the same generic message (`us003-wrong-password-fr.png`); after 5 failures the right password is refused with "Too many attempts. Try again in 15 minutes." for a known account (`us003-lockout-known.png`) and an unknown one (`us003-lockout-unknown-email.png`) = SC-003. Session expiry 31 d: unit tests + Auth stack assertion only (by design, not automated). |
| US-004 reset | PASS (partial) + MANUAL-OWNER | forgot password gives the neutral confirmation for unknown and known emails (`us004-forgot-neutral.png`); reset with a wrong code is refused (`us004-reset-wrong-code.png`). MANUAL-OWNER: reset with a real code, expired code (> 1 h), other sessions ended, security email. |
| US-005 sign out / password | PASS | wrong current password refused, right one accepted, banner "security email sent" (`us005-password-changed.png`), new password works via SRP; sign-out-all from the UI: a second session's token got 401 after 59 ms and its refresh failed (SC-004, `us005-signed-out-all.png`). MANUAL-OWNER: the security notification emails. |
| US-006 MFA | PASS | enable (QR shown, TOTP from the RFC 6238 helper) (`us006-mfa-setup-qr.png`, `us006-mfa-enabled.png`); next sign-in asks a code, wrong code refused and `/app` unreachable (`us006-mfa-wrong-code.png`), right code signs in; disable without code refused (MFA stays Enabled), with password + code disabled (`us006-mfa-disabled.png`). MANUAL-OWNER: the "MFA disabled" security email, real authenticator app scan. |
| US-015 FR/EN | PASS (partial) | fr-BE browser: landing in French; de-DE: English; switch to English persisted on the account (`GET /v1/me/session` language=en) and wins in a fresh fr-FR browser after sign-in (`us015-account-language-en-browser-fr.png`). Locale formats (FR-035), free text (FR-036), catalogue coverage (FR-032): unit/CI evidence only, no screen of 001 shows a date or weight. Email language: MANUAL-OWNER (needs a mailbox). |
| US-016 phone / PWA | PASS (partial) + MANUAL-OWNER | no horizontal scroll at 360 and 320 px on all public screens; at 320 px (Pixel 5 emulation) sign-up, verify, sign-in, `/app` and Security settings (`us016-mobile320-*.png`); manifest on dev (name, short_name, standalone, start_url /app, scope /, id, icons 192, 512, maskable, all 200) and service worker active with scope `/`. MANUAL-OWNER: FR-038 install on a real Android Chrome and iOS 16.4+ Safari (Add to Home Screen, standalone window); camera capture (FR-040, no import screen exists in 001). |
| US-017 offline | PASS (partial) | with the service worker in control and the network off: offline banner, "You are offline, try again when connected", email/password/checkbox kept (`us017-offline-kept.png`), other shell route (/sign-in) still opens. FR-041 "new version" prompt: component test only (no second deployment to compare on dev). |

SC-001: manual parts below. SC-002 (< 3 min on a 360 px phone with a real code): MANUAL-OWNER. SC-003 PASS. SC-004 PASS (59 ms). SC-005/006/007/009: CI evidence, not re-run here.

## Not covered here (honest gaps)
- Keyboard-only and screen-reader spot check (NVDA/VoiceOver): MANUAL-OWNER. Keyboard flows run in the mocked suite (T052).
- Firefox and WebKit on dev: not run (chromium + 320 px only, as asked).
- `checklists/requirements.md` not ticked: the manual items are still open.

## Cleanup
Cognito pool: 0 users. DynamoDB: every `USER#<sub>` item of the 5 test users deleted by `cleanupUser`; the unknown-email `LOCKOUT#` item deleted. Left to TTL (hashed keys, cannot be attributed): `SIGNUP#` and `RATE#` items (TTL 7 d / window).

## Owner checklist (manual, needs a real mailbox: OQ-2)
Use an address you can read (for example `you+qa1@yourdomain`); Cognito default email is 50/day, and the sign-up limit is 10/h per IP.
1. FR-004 / US-002: open https://d2u0zjodu9vryo.cloudfront.net/sign-up in a FR browser, sign up, read the 6-digit email, enter it on /verify-email: expect redirect to /sign-in?verified=1, then sign in and land on /app. Expired code: retry with a code older than 24 h (or note it as unverifiable).
2. Resend cap: on /verify-email click "Resend code" 6 times within an hour: 5 emails arrive, the 6th shows "Too many codes requested. Try again later."
3. FR-005: sign up again with an address that already has an account: same screen, and the account holder receives the "someone tried to sign up" email.
4. FR-009 / US-004: /forgot-password, enter your address, read the code, /reset-password with a compliant password: expect the password-changed message, other sessions ended, a security email. Retry with a code older than 1 h: refused, "Request a new code" works.
5. Security emails: change password, enable then disable MFA with a real authenticator app (scan the QR): one notification email each, in the account language (switch to English first and check the email is English).
6. FR-038 / US-016: Android Chrome: open the site, Menu > Install app, check the icon and that it opens in its own window. iPhone iOS 16.4+ Safari: Share > Add to Home Screen, open it: standalone window, no Safari bars.
7. SC-002: with a phone at 360 px, time sign-up, code, first sign-in: under 3 minutes.
8. Accessibility: with NVDA (Windows) or VoiceOver, and keyboard only, go through sign-up, sign-in and MFA setup (labels, errors announced, focus order).
9. Report each result to the orchestrator (pass/fail, device, browser version) so the matrix row can be set to "verified manually".
