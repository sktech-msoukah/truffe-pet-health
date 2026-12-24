# T044 QA acceptance, feature 003 (US-020 to US-023)

Target: AWS dev (eu-west-1), web https://d2u0zjodu9vryo.cloudfront.net, API https://q45q0d0j7l.execute-api.eu-west-1.amazonaws.com, main d169459 (deploy run 51543316622). Not run against prod.
Date: 2026-12-24. **Verdict: PARTIAL.** Every spec scenario has evidence (API on dev from T043 run 3, CI e2e, unit tests), but the browser pass on dev was only started: Cognito sign-up returned 429 (10 per hour per IP) after 3 attempts, so the later browser steps did not run.

## 1. Scenario map

Evidence keys: T043 = `tests/acceptance/pets/us-02x.acceptance.test.ts` on dev (run 3: 42 passed, 1 skipped, cross-account 19/19). CI-e2e = `tests/e2e/pets*.spec.ts` (mocked network, axe, 320 px). UNIT = shared/web/API unit and component tests. DEV-BR = my Playwright run on dev (`tests/e2e-dev/pets-dev.spec.ts`).

### US-020 (15 scenarios): 13 PASS, 0 FAIL, 2 MANUAL-PENDING

| Scenario | Result | Evidence |
|---|---|---|
| Create a dog [FR-048, FR-049] | PASS | T043; DEV-BR (dog, chip, profile "Microchip, 250269812345678") |
| Missing required fields | PASS | T043; DEV-BR (both flagged: name and species); CI-e2e |
| Non-ISO chip warning | PASS | T043; DEV-BR (warning shown, save still allowed); CI-e2e |
| Legacy tattoo | PASS | T043 (2012-02-10 flagged); CI-e2e |
| Duplicate identification number | PASS | T043 (warning names Rex, create continues); CI-e2e |
| Photo: 4 MB HEIC with GPS, crop, no location data | MANUAL-PENDING | JPEG with GPS PASS on dev (T043: renditions without EXIF/GPS, staging object gone). HEIC case SKIPPED in T043 (no gps.heic on Windows, CI only) and not run on a real phone |
| Photo: 15 MB rejected "maximum 10 MB" | PASS | T043 (413 PAYLOAD_TOO_LARGE with maxBytes; S3 policy refuses oversize bytes); CI-e2e UI message |
| Pet limit (20 active) | PASS | T043 (limit, 409 LIMIT_REACHED); CI-e2e (button disabled, explanation, form keeps input) |
| Species-specific fields | PASS | T043 (cat cannot take a French category); CI-e2e (cat form hides the field); UNIT species map (echinococcus dogs only) |
| Approximate birth date | PASS | T043 |
| Retried create does not duplicate | PASS | T043 (same Idempotency-Key, one pet) |
| Infected photo | PASS | T043 (EICAR built at run time, rejected as infected, object deleted) |
| Disguised file (PDF as .jpg) | PASS | T043 (rejected as unsupported); CI-e2e (non-image refused client side) |
| Crop a HEIC the browser cannot preview | MANUAL-PENDING | Server HEIC decode and centre crop only covered in CI; needs a real HEIC on iPhone Safari (see owner checklist) |
| Limit counts only active pets | PASS | T043 (limit, archive frees a slot); UNIT/CI-e2e (archived do not count) |
| Echinococcus type and valences per species | PASS | UNIT (`packages/shared/src/pets/species.ts`) |

(The spec lists 8 base plus 7 refinement scenarios, 15 in total. The two HEIC cases are counted once each.)

### US-021 (6 scenarios): 6 PASS

| Scenario | Result | Evidence |
|---|---|---|
| Legacy model derived, accepted until 01/01/2028 | PASS | T043; CI-e2e (profile text "Accepted until") |
| New passport model (issued 2026-06-02) | PASS | T043 |
| French category for dogs in France, hidden for Belgium | PASS | T043 (FR dog category 2; Belgium refused); CI-e2e (field shown for FR dog). The Service-Public link is covered by UNIT only |
| Override "older or unknown model" | PASS | T043; CI-e2e (model text) |
| Transitional period over (today 2028-01-02) | PASS | UNIT `passport.test.ts` (pure function with a clock). Cannot be run on dev, the clock is real |
| Category refused for a cat or outside France | PASS | T043 (nothing changes) |

### US-022 (9 scenarios): 9 PASS (3 with a part deferred to 004/005/006 as the spec states)

| Scenario | Result | Evidence |
|---|---|---|
| Edit (breed, modification date) | PASS | T043; CI-e2e; DEV-BR step not reached |
| Mark as deceased | PASS (003 part) | T043 (hidden from active list, in archive, read-only, reactivate). Reminders cancelled (FR-099) is 004, dashboard 005, calendar 004: re-run there |
| Delete permanently | PASS (003 part) | T043 (pet, photo, partition items all gone, purge SUCCEEDED, 8 executions). "Document kept for Max" is 006 |
| Wrong confirmation | PASS | T043 (400 confirm_name_mismatch); CI-e2e |
| Another user's pet | PASS | T043 and cross-account 19/19 with a real foreign pet, weight, photo slot, export (all 404) |
| Two devices edit the same pet | PASS | T043 (409 VERSION_CONFLICT with the current item); CI-e2e (reload message) |
| Archived pet is read-only | PASS | T043; CI-e2e |
| Reactivation respects the limit | PASS | T043 (reactivate once a slot is free); CI-e2e (refusal explained). Refusal at 20 on dev not run, the 20-pet case is covered by T043's limit test |
| Deleted pet disappears at once | PASS | T043 (404 right after, no item or object left within the bound) |

### US-023 (7 scenarios): 7 PASS

| Scenario | Result | Evidence |
|---|---|---|
| Add weight | PASS | T043; CI-e2e |
| Invalid values (0, 200, future) | PASS | T043 (issue codes incl. `one_decimal_max`, `date_in_future`); CI-e2e |
| Chart and table, 1 year, no interpretation | PASS | T043 (six entries, ranges); CI-e2e (SVG role=img summary, table, no verdict words); UNIT catalogue test |
| Decimal comma (FR) | PASS | CI-e2e ("23,4 kg"); UNIT |
| Too many decimals | PASS | T043; CI-e2e |
| Future date in Pacific/Auckland | PASS | T043 |
| Edit and delete | PASS | T043; CI-e2e |

Totals: PASS 35, FAIL 0, MANUAL-PENDING 2 (both HEIC, US-020). Checklist `checklists/requirements.md` boxes are still unticked in the file (not edited here).

## 2. Browser run on dev (Playwright, chromium)

Spec: `tests/e2e-dev/pets-dev.spec.ts` (desktop serial journey, plus an `@mobile` 320 px journey). Env: same as the 002 run (AdminConfirmSignUp, plus-addressed QA mailbox, API pre-acknowledges consents and sets the account language to English because the account language prevails over localStorage).

| Step | Result |
|---|---|
| Sign in, `/app/pets` empty state, axe (WCAG 2.1 A/AA) | PASS, 0 violations |
| `/app/pets/new`, axe | PASS, 0 violations |
| Required-field errors (name, species) | PASS |
| Non-ISO chip warning, then valid chip | PASS |
| Pick `gps-orientation-6.jpg`, cropper opens, keyboard zoom (ArrowRight x10) | PASS |
| Create, profile "Biscuit", "has been added", "Microchip, 250269812345678" | PASS (10 to 25 s) |
| Photo processed on dev: API returned the photo with presigned renditions within the run, the profile showed "Adjust the crop" and "Remove the photo". CSP `img-src` allows the documents bucket | PASS (server side). The visible-image check failed because of a test bug (see section 4), fixed in the spec but NOT re-run |
| Edit profile, weights (add/edit/delete, ranges, chart, table), archive, reactivate, delete with typed name, FR/EN, keyboard-only form, axe on detail and weight pages, 320 px journey | NOT RUN: sign-up 429 (Cognito limit 10 per hour per IP; T043 and my three attempts used the budget). The steps are written in the spec and ready |

Retry plan: wait about one hour, run `npx playwright test -c tests/e2e-dev/playwright.config.ts pets-dev --project=chromium` then `--project=mobile-320` (2 sign-ups), with `RUN_ACCEPTANCE=1 ACCEPTANCE_EMAIL_BASE=qa@example.com SMOKE_API_URL SMOKE_WEB_URL AWS_PROFILE AWS_REGION`.

## 3. Product observations (no confirmed product bug)

1. No product bug confirmed in this run.
2. To verify (not confirmed): the header of a freshly created non-staff user shows an "Administration" link (accessibility snapshot of `/app/pets`). Probably by design (routes answer 404 for non-staff, 002), but a non-staff user should not see a dead link. Owner: frontend-developer to confirm in the app shell.
3. A new account shows the French interface after the first session read even with an English browser locale (the account default is `fr`). This follows 001/002; noted because it makes first-run tests flip language.

## 4. Test-side findings

| Item | Class | Detail |
|---|---|---|
| "photo shown" check found no image | TEST bug, fixed | The spec counted `img` right after `goto`, before React had loaded the pet. Now waits for the heading and the "Adjust the crop" button. Not re-run (429) |
| Account language over localStorage | TEST setup, fixed | `newQaUser` sets language `en` through `PUT /v1/me/preferences` |
| Importing `tests/acceptance/account/helpers.ts` from Playwright fails (JSON import attribute in `packages/shared`) | TEST tooling | The spec imports identity helpers only and inlines sign-up and acknowledgement |

## 5. Owner manual checklist (cannot be done by the agent)

1. iPhone (Safari, iOS 16.4+): add a pet, "Take a photo" with the camera, crop, save; photo appears on the profile within about 60 s. Repeat with "Choose a file" using a HEIC from the library (covers US-020 "4 MB HEIC with GPS" and "Crop a HEIC the browser cannot preview"). Then download the stored photo (or open the export) and check it has no location data.
2. Android (Chrome, Android 10+): same camera and file upload (JPEG and HEIC if the device offers it).
3. VoiceOver (iOS or macOS Safari) and TalkBack (Android): on the pet form (labels, error summary, chip warning announcement, passport model text), the crop control (zoom slider, "Adjust the crop"), and the weight table and chart (chart text summary, table caption, row actions "Edit a weight ...", "Delete ...").
4. Both phones: the 320 px layout of the form with the cropper open and of the weight page (no horizontal scroll, 44 px targets).
5. Optional: deceased flow with real reminders once 004 ships (FR-099 part) and the "document kept for Max" part once 006 ships.

## 6. Files

Added: `tests/e2e-dev/pets-dev.spec.ts`. Screenshots (if any) go to `docs/quality/003-pet-profiles-weight/qa-evidence/`. No product code changed. Nothing committed.

## 7. Cleanup

All QA users and their pets were removed after each run (afterAll deletes the pets through the API, waits for the purge, then deletes the Cognito user and the profile items). The pool holds 1 user (the owner), checked after the last attempt (read only, not printed). No background process left. Two log files `D:\tmp_pw1.log`, `D:\tmp_pw2.log`, `D:\tmp_pw3.log` and the directory `tests/e2e-dev/test-results` remain: my delete command was blocked by the safety check, to be removed by the owner.

## Run 2 (main 6a3dacc, deploy 51554589572), 2026-12-24 about 10:50 local

Browser journey on dev with `tests/e2e-dev/pets-dev.spec.ts` (merged version plus the new assertions). Final run: chromium 8/8 passed, mobile-320 1/1 passed, 2.7 min, 2 sign-ups (earlier attempts of the same session used 3 more; no 429 after the window reset).

| Step | Result |
|---|---|
| Create pet with JPEG (GPS) photo, keyboard zoom crop, chip warning, required-field errors | PASS |
| Photo shown on the profile (renditions ready within 2 s of reload, image loads, CSP ok) | PASS |
| No "Administration" link for the non-staff QA user (profile page) | PASS (PR #40 fix confirmed) |
| Edit profile (breed), last modification date, crop dialog opens | PASS |
| Weights: invalid 200 and 23.45 refused, add, ranges 3 months / 1 year / all, chart summary, table, no interpretation words, edit to 23.6, delete | PASS |
| Archive (deceased), hidden from list, Archived pets, reactivate | PASS |
| FR/EN switch (Francais, English), pages in French | PASS |
| Delete permanently: wrong name keeps the button disabled, exact name deletes, address answers 404 | PASS |
| Keyboard-only: whole form filled, Save reached with Tab and sent with Enter | PASS (see finding 2) |
| Axe WCAG 2.1 A/AA: /app/pets (empty, EN and FR), /app/pets/new, pet detail (EN, FR), weight page (EN, FR), and the same four pages at 320 px | PASS, 0 violations everywhere |
| 320 px: no horizontal scroll on list, form with cropper, profile, weight page; create and weight add | PASS |
| "Adjust the crop" button height under 60 px at 1280 px | **FAIL (94 px)**, finding 1 |

### Findings

1. PRODUCT BUG (visual, not fixed by PR #40): at 1280 px the "Adjust the crop" button is 94 px tall (width 168 px, `white-space: nowrap`, `flex: 0 0 auto` are applied, so the PR #40 rules are live), still an oval. Root cause: `.pets-photo__actions` is a flex row with the default `align-items: stretch`, and its tallest item is the FilePicker group (buttons plus the two-line hint), so the button is stretched to the height of that group. Fix: add `align-items: flex-start` (or `center`) to `.pets-photo__actions` at `apps/web/src/styles/pets.css:97-101`. Screenshot `qa-evidence/profile-desktop.png`. Owner: frontend-developer.
2. POSSIBLE PRODUCT BUG (WCAG 2.4.7 Focus Visible, to confirm visually): during the keyboard pass the date-of-birth input (`#pet-birth`, `PetFormPage.tsx`) reports no outline and no box-shadow when focused (all other tab stops have one; axe does not flag it). It may be a native date field style or a border-colour focus; confirm with a visual check on the dev form, then add the shared `:focus-visible` outline (`apps/web/src/styles/base.css:60`) to that control if it is missing. Owner: frontend-developer.

### Final counts (unchanged from section 1, plus the dev browser evidence)

US-020: 13 PASS / 0 FAIL / 2 MANUAL-PENDING (HEIC cases). US-021: 6 / 0 / 0. US-022: 9 / 0 / 0 (archive, reactivate, edit, delete, typed confirmation now also PASS in the dev browser). US-023: 7 / 0 / 0 (add, edit, delete, ranges, chart, table now also PASS in the dev browser). Total 35 PASS, 0 FAIL, 2 MANUAL-PENDING, plus findings 1 and 2 (non-scenario, UI quality). Verdict: PASSED with 2 owner manual HEIC cases and 1 confirmed visual defect plus 1 item to confirm.

### Evidence and cleanup

Screenshots (synthetic data) in `docs/quality/003-pet-profiles-weight/qa-evidence/`: `profile-desktop.png`, `weight-page-desktop.png`, `profile-320.png`, plus the earlier cropper, FR weight and invalid-value images.
All QA users and pets deleted (the spec deletes the pets through the API, waits for the purge, then removes the user). The pool holds 1 user (the owner), counted only. Logs of this run are in `.tmp/` (git ignored). No background process left.

### Run 2 findings: resolution (orchestrator)

1. "Adjust the crop" oval: FIXED (`align-items: flex-start` on `.pets-photo__actions`). Regression test in `tests/e2e/pets.spec.ts` (button height under 60 px at desktop width): it fails at 94 px without the fix and passes with it.
2. Date-of-birth focus ring: REAL in WebKit (Safari), not in Chromium. After Tab, WebKit does not match `:focus-visible` on date/month/time inputs, so the global `:focus { outline: none }` hid the ring (the CI webkit e2e caught it). FIXED in `apps/web/src/styles/base.css` (those inputs always show the ring on focus); the keyboard test in `tests/e2e/pets.spec.ts` guards it in all browsers [NFR-022].

T044 verdict: PASS on dev for the automated scope (35 PASS, 0 FAIL, 2 MANUAL-PENDING HEIC). The owner's manual checklist (section above) stays open.
