# 006 – Full Playwright run (T028)

Date: 2026-12-26. Projects: chromium, firefox, webkit, mobile-320. Local build (`apps/web` vite preview on port 4173) with the mocked API fixtures.

## 1. Full suite

| Run | Build | Workers | Passed | Failed | Skipped | Duration |
|---|---|---|---|---|---|---|
| Full suite, 1448 tests | before commit `9932558` | 3 | 1415 | 8 | 25 | 1.4 h |

## 2. Failures and fixes

| # | Test | Projects | Cause | Fix |
|---|---|---|---|---|
| 1–4 | `record-forms.spec.ts:426` clearing an optional field sends null | all 4 | **Product**: the 006 vet picker was labelled "Vet or clinic", so `getByLabel('Clinic')` matched it as well as the 005 "Clinic" text field. Two controls whose names overlap is also an accessibility issue for voice and screen-reader users. | Picker label renamed "Saved contact" / "Contact enregistré" (`contacts.picker.label`). Unit tests updated (`VetContactPicker.test.tsx`, `RecordFormPage.test.tsx`). |
| 5 | `dashboard.spec.ts:347` failed load shows the error with a retry | firefox | The fixtures did not answer the new `/v1/contacts` and `/v1/documents` calls on pages that the dashboard test reaches. | `fixtures/health-setup.ts`, `fixtures/pets-api.ts` and `fixtures/screens.ts` answer them. |
| 6 | `document-viewer.spec.ts:287` "Download original" | webkit | Load-related; passed in the rerun. | None. |
| 7–8 | `documents.spec.ts:638` shell "Documents" and "Vets" links (en, fr) | mobile-320 | At 320 px the navigation sits behind the menu button. | The spec opens the menu first. `shell.a11y.spec.ts` tab-order list gains "Documents" and "Vets". |

## 3. Rerun after the fixes

```
cd tests && npx playwright test --config e2e/playwright.config.ts --workers=2 \
  e2e/documents.spec.ts e2e/document-viewer.spec.ts e2e/record-documents.spec.ts e2e/contacts.spec.ts \
  e2e/record-forms.spec.ts e2e/dashboard.spec.ts e2e/pets.spec.ts e2e/shell.a11y.spec.ts
```

Result: **606 passed, 0 failed, 10 skipped** (30.9 min, all 4 projects). The skips are the existing viewport-conditional skips (for example the desktop tab order on mobile-320).

The other 1415 tests of the full run passed on the pre-fix build. The fixes only touch the picker label and the e2e fixtures, and every spec that uses them was in the rerun. CI runs the whole suite again on the PR.

## 4. Verdict

T028 complete: the four new 006 specs pass on all four projects, and no regression remains in the older specs.

## 5. Full suite after the fixes (CI)

CI ran the full Playwright suite on all four projects for PR #48 (head `bcc3f7d`, which contains every fix above) and again for PR #54 (`ffc8839`): `e2e (chromium)`, `e2e (firefox)`, `e2e (webkit)` and `e2e (mobile-320)` all passed on both PRs.
