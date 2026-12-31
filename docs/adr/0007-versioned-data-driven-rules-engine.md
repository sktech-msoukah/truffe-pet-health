# 0007. Travel and rabies rules engine: rule types in code, rule values in immutable versioned data

- **Status**: Accepted
- **Date**: 2026-11-28
- **Requirements**: F-030, F-031, F-032, F-043, FR-152 to FR-172, FR-200 to FR-205, NFR-004, NFR-028, A-05

## Context

EU pet movement rules changed on 22 April 2026 (Del. Reg. (EU) 2026/131, 2026/132, 2026/133; Impl. Reg. 2026/705, 2026/766), and the transitional provisions of 576/2013 and 577/2013 still apply until 01/01/2028. Rules editors must publish new versions with legal basis, effective date and last-verified date **without a software release** (P7). Results must state the version used, and evaluations must use the version effective on the evaluated date (FR-169). The user requires the engine to be "data-driven, not hard-coded".

## Options considered

| Option | Notes |
|---|---|
| Hard-coded rules with constants | fails the "no release for a law change" goal and the user decision |
| Generic rules DSL (for example json-logic, or a full rules engine) | maximum flexibility, but hard to explain per item (FR-161 deadlines, FR-153 explanations), hard to test, and risky for editors |
| **Typed rule kinds in code (pure functions), parameterised by versioned JSON data** | explainable results with deadlines, strong typing, exhaustive tests; editors change values, territory lists, dates, texts and legal bases. A new kind of rule (for example antibody titration for third countries) needs a code release, which is acceptable and visible |

## Decision

- `packages/rules-engine` (pure TypeScript, no AWS dependency, injected clock) implements the rule kinds `RULE-ID-1`, `RULE-RAB-1` to `RULE-RAB-5`, `RULE-TRV-1`, `RULE-TRV-2`, `RULE-PSP-1`, `RULE-ECH-1`, `RULE-NB-1`, `RULE-YNG-1`, `RULE-NAT-x`. Each returns `{status, explanationKey, params, deadlines[], legalBasis, ruleCode}`.
- **Rules version document** (Zod `RulesVersionSchema` in `packages/shared`):
  - identity: `packId` (`eu-internal`), `version` (for example `2026.1`), `engineCompat` (semver range), `status` (`draft` | `published` | `superseded`), `effectiveFrom`;
  - parameters per rule (waiting days, minimum age days, window hours, territory list, cut-off and transition dates, max animals);
  - covered destinations and the country → IANA zone map;
  - legal basis and official links per rule;
  - FR/EN texts and national notes;
  - per-rule `lastVerified {date, by, source}`;
  - publication metadata (author, time, justification).
- **Immutability**: a conditional write rejects any change when `status=published`. Re-verification (FR-203) writes a separate verification record and does not mutate the published content. The result uses the newest verification date per rule.
- **Selection**: the newest published version with `effectiveFrom` ≤ the evaluated date. If none qualifies, the current version is used and labelled (FR-169). The version and verification dates are stored with each saved result.
- **Reference cases**: at least 40 JSON fixtures in `packages/rules-engine/fixtures/reference-cases/` (all the F-030/F-031 boundaries, DST, leap year, approximate birth date), run in CI and runnable against drafts from the back office (FR-201). Publishing with failing cases needs an audited justification.
- **Engine compatibility**: publication is refused if the draft's `engineCompat` does not match the deployed engine version.
- **Initial version** `2026.1` is seeded as a draft only. A rules editor must verify it against EUR-Lex before the first publication (A-05).

## Consequences

- Every displayed result carries the version, the legal basis, the last-verified date and DISC-4 (FR-162, FR-163). Results older than 12 months since verification show a staleness warning (FR-170).
- Publishing triggers the re-evaluation fan-out (FR-204) through SQS.
- The v1.1 extension to non-EU-member destinations may need new rule kinds, delivered by slice 016 with an engine release.

## Amendment (2026-12-29, spec 009): integer engine major, read model for the effective version, computed rabies status

- **Scope of the amendment**: three refinements of the Decision section, made when spec 009 was planned. The rule-kind model, the immutability rule and the reference-case principle are unchanged. Requirements: FR-169, FR-200 to FR-205, NFR-028, CL-02, CL-17, CL-21, CL-22.
- **Engine compatibility is an integer**: the rules version document carries `engineMajor` (an integer) instead of an `engineCompat` semver range. Publication is refused when `engineMajor` differs from the deployed engine's major, and `supportsContent` checks the exact set of known rule codes. No semver library is needed. `engineMajor` is bumped when the document shape changes; a content-only change keeps it.
- **Effective version through a read model**: the selection of the version in force reads one small `RulesCatalog` item (`CATALOG`, in the `RULES#eu-internal` partition, ≤ 50 KB) instead of an LSI1 "effective at date" query and of per-version `VERIFYSTATE#` items. It lists the published versions with their checksums and `effectiveFrom`, the open draft, `usedVersions` (discarded ids are never reused) and the verification overlay (`verification[<version>][<ruleCode>] = { date, by, byName, source, at }`). Every evaluation reads it through a 10 s cache, and the immutable version content is cached by checksum. Only `api-rules` writes the catalogue, always in the same transaction as the audit entry. The effective last-verified date of a rule is the later of its content date and its overlay date, so the published content stays immutable. Selection rule unchanged: the newest published version with `effectiveFrom` ≤ the evaluated date, otherwise the current version, labelled (FR-169).
- **Reference cases are repository fixtures in the MVP**: the reference cases live in `packages/rules-engine/fixtures/reference-cases/` and run in CI and from the back office against drafts. They are not stored in DynamoDB and cannot be edited in the back office (OQ-9). Editors propose new cases through feedback or a pull request. The minimum is 48 cases for spec 009 (plan "Reference case catalogue"), which refines the "at least 40" stated in Decision. Publication still requires a run of the cases against the draft, and failing cases still need an audited justification.
- **Rabies status is computed on read, never stored**: the rabies status is evaluated from the pet's facts, the date of the request and the rules in force. No `rabiesSnapshot` is written to the pet partition, so no refresh is needed when the rules, the pet data or the date change. A status read costs two `GetItem` calls, one LSI2 query and an in-memory evaluation.
- **Travel rule kinds ship with spec 009**: the engine already contains the travel rule kinds `RULE-TRV-1`, `RULE-TRV-2`, `RULE-PSP-1`, `RULE-ECH-1`, `RULE-NB-1`, `RULE-YNG-1` and `RULE-NAT-x` (the national notes), so that a rules version carries every rule code from the start. The travel feature itself (spec 010) only adds screens and routes that use them. The "new kind needs an engine release" rule still applies to any kind added later.
- **Consequences for the checks in this ADR**: the publication gates are an integer `engineMajor` check, a `supportsContent` check and a checksum match with the latest run. The date-based selection, the verification history and the staleness job (CD-1, default on) read from `CATALOG`, not from an index on the versions.
- Requirement and design references: `specs/009-rabies-rules-engine/plan.md` (decisions D1 to D16, "Changes to earlier slices") and `specs/009-rabies-rules-engine/data-model.md` (§2.1 `CATALOG`, §4.4 `ReferenceCase`, AP-37).

## Amendment (2026-12-31, spec 010): engine 1.1.0, checklist owned by the engine, missing rabies data is "cannot determine"

- **Scope of the amendment**: the travel checklist and the travel interpretations are fixed in the engine, as the spec 010 plan decided (D1) and the spec 010 open question OQ-3 resolved. The rule-kind model, the immutability rule, the selection rule and the reference-case principle are unchanged. Requirements: FR-160, FR-161, FR-169, FR-204, NFR-028, CL-04, CL-05, CL-09, OQ-3.
- **Engine version 1.1.0, major unchanged**: `ENGINE_VERSION` becomes 1.1.0 and `ENGINE_MAJOR` stays 1, because the version document shape is unchanged. The `supportsContent` check of spec 009 is unaffected. `services/api/src/rules/reference-cases.generated.ts` is regenerated in the same task, so draft runs in `api-rules` use the same cases as CI.
- **The checklist is a pure engine function**: `packages/rules-engine/src/travel/checklist.ts` (`buildChecklist`) produces the FR-160 item list, the overall status and the FR-161 deadline kinds (`vaccinate_by`, `passport_before`). The API maps rule metadata, language and version; the web never re-derives a status. The reference cases therefore prove the exact user-facing result.
- **One version per trip**: every item of a trip uses the rules version chosen by the entry date (destination zone), including "rabies at return". The selected version and the evaluation date are stored with each result (FR-169, CL-09).
- **Interpretations confirmed for travel (009 H-3)**: the overall is the worst item (fail > cannot determine > action needed > pass; `not_required` and `not_applicable` are ignored; a destination or species outside the pack gives `not_covered`). RULE-NB-1 above `maxAnimals` is an action that counts in the overall. RULE-ECH-1 with no recorded treatment stays `action_needed`, and a recorded treatment outside the window is `fail`. RULE-TRV-2 checks passport presence, and its model is RULE-PSP-1.
- **One interpretation changed (OQ-3)**: RULE-TRV-2 with a rabies status `unknown` (missing data such as no vaccination, no "valid until" date or no identification date) returns **`cannot_determine`**, where the 009 engine returned `action_needed`. It carries the rabies actions (`add_vaccination`, `import_passport`, `enter_valid_until`) and the `vaccinate_by` deadline. This follows the product scenario "Missing data" (US-052). New reference cases prove it.
- **Rules content is unchanged by this amendment**: the publication gates (integer `engineMajor`, `supportsContent`, checksum match) and the immutability of published versions still apply. A change to the engine behaviour needs an engine release; a change to values, texts or legal bases needs only a new rules version.
- Requirement and design references: `specs/010-travel-readiness/plan.md` (D1, D2, CL-04 and the 009 interpretations), `specs/010-travel-readiness/spec.md` (OQ-3) and `specs/009-rabies-rules-engine/plan.md`.
