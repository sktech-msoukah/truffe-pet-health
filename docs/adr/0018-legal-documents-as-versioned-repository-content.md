# 0018. Legal documents as versioned repository content (no LegalDocumentVersion items)

- **Status**: Proposed with spec 002 (refinement inside the default stack, not a deviation). Accepted when the 002 spec is approved.
- **Date**: 2026-12-22
- **Requirements**: FR-003, FR-028, FR-029, FR-031, NFR-023, NFR-033
- **Supersedes**: the `LegalDocumentVersion` entity of `docs/architecture/data-model.md` §4.4/§5.4 (AP-04) and plan 001 D11's DynamoDB source (the D11 interface stays).

## Context

FR-028 needs five public FR/EN pages (Privacy Policy, Terms, AI disclaimer, Legal Notice, Accessibility Statement), linked before sign-in. FR-029 needs Terms and Privacy versions with a "material" flag, a gate at the next sign-in, an email to all users, and a recorded acceptance. FR-031 needs a versioned DISC-1 acknowledgement. Slice 001 records "sequence 1" of Terms and Privacy at sign-up (D11) and reads the current sequence from `LEGAL#<type>` items, which nobody writes yet.

The global model planned DynamoDB items (`LEGAL#<type>` / `<lang>#<seq4>`) but no writer: an admin publishing UI is not in any FR (F-041 does not list it), and a deploy-time seeding step would need a custom resource or a deploy-role change.

Legal wording changes rarely (a few times a year at most), comes from the owner or a lawyer, and needs a reviewable history.

## Options considered

| Option | Notes |
|---|---|
| A. DynamoDB items + admin publishing UI (`POST /v1/admin/legal-versions`) | content changes without a release; extra back-office screens, a markdown renderer fed by staff input (XSS surface), a public read route, a seed for sequence 1. No FR asks for it |
| B. DynamoDB items seeded at deploy (custom resource or a post-deploy Lambda invoke) | two sources of truth (repo + table), a custom-resource Lambda or a deploy-policy change, drift risk |
| **C. Repository content: markdown files + a typed manifest in `packages/shared/src/legal/`, bundled into the web app (static public pages) and the API (gate, sign-up resolver)** | one source of truth, PR review and git history as the change record, no table item, no public API route, pages work offline and before sign-in; a wording change needs a release (minutes, through the normal pipeline) |

## Decision

**Option C.**

- `packages/shared/src/legal/manifest.ts` lists every version: `{ docType, seq, versionLabel, material, effectiveAt, files: { fr: { path, sha256 }, en: { path, sha256 } } }` for `terms`, `privacy`, `ai-disclaimer`, `legal-notice`, `accessibility`, plus `disc1` entries whose text is the i18n catalogue key `legal.disc1` (DISC copy is short and shown in footers).
- The sequence is shared by both languages (seq 3 = the same version in FR and EN). The current version of a type is the highest `seq` with `effectiveAt <= now`. `requiredSeq(type)` is the highest **material** `seq` with `effectiveAt <= now`, which is what the FR-029 gate compares with `PROFILE.consents.<type>.seq`.
- **Immutability**: a unit test recomputes the SHA-256 of every listed file and fails on mismatch; the manifest is append-only (a test fails when a published entry with `effectiveAt` in the past disappears or changes, compared with a frozen list in the test). Changing published text means adding a new `seq`.
- **First versions**: `terms` seq 1 and `privacy` seq 1 (001 cross-slice contract, D11: accounts created before 002 already recorded seq 1). Seq 1 is a template with placeholders (publisher identity, contacts); the final wording is a later seq (slice 011).
- 001's `services/api/src/identity/legal-versions.ts` keeps its interface (`getCurrentLegalVersion(s)`) and reads the manifest instead of DynamoDB (no table read, no cache needed).
- **Email to all users on a material version** (FR-029): the daily `account-jobs` run starts a campaign when a material version becomes effective and sends it in bounded batches, keeping its progress in a `JobWatermark` item (spec 002 CL-04).
- Web: `/legal/<doc>` routes render the bundled markdown in a lazy chunk, with raw HTML disabled.

## Consequences

- `LegalDocumentVersion` is removed from `ENTITY_TYPES`, `DATA_REGISTRY`, `keys.ts` and the global data model (v1.4). AP-04 becomes an in-memory lookup.
- A wording change goes through a PR (reviewed by the owner) and a deploy. That is acceptable given how rarely legal texts change; it also leaves a reviewable trail (who changed what, when).
- The web bundle grows only in the lazy `legal` chunk (about 20-60 KB of markdown per language).
- If the owner ever needs non-developer editing, option A can be added later behind the same manifest interface (the resolver functions are the only consumers).
- Cost: none (no item, no route, no custom resource).
