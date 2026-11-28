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
