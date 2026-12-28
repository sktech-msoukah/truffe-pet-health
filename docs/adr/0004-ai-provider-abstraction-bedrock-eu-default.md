# 0004. AI extraction on Amazon Bedrock (EU cross-region inference) with admin-selectable, pinned model IDs

- **Status**: Accepted (owner decisions of 2026-11-28: Bedrock is the only AI processor; the model is selectable by configuration. Revised the same day after ADR-0005 was rejected)
- **Date**: 2026-11-28
- **Requirements**: FR-127 to FR-133, FR-135, FR-149, FR-196 to FR-199, NFR-003, NFR-016, NFR-017, NFR-026, NFR-027, NFR-031

## Context

The AI import reads EU pet passports (both models), vaccination booklets and prescriptions from photos and PDFs. The owner requires:
- **Amazon Bedrock only**, with EU-only processing (NFR-017) and a single EU processor named in the Privacy Policy. Gemini / Vertex AI were rejected (ADR-0005);
- the **model** selectable by configuration by an admin (F-042), with exact model IDs pinned in config and recorded on each import (FR-196 to FR-198);
- quotas and a spend cap (F-029);
- human confirmation before anything is saved;
- no veterinary advice.

Model vendors deprecate and replace models often, so changing the model must be a configuration operation, not a code change (NFR-027 is read here as "model portability within Bedrock").

## Options considered

| Option | Notes |
|---|---|
| Amazon Textract + rules | good OCR, but no semantic understanding of passport sections or handwriting into typed fields. Extra parsing code. Rejected |
| **Bedrock multimodal model through an `eu.` geographic inference profile, `Converse` API** | one call per page with structured JSON output via forced tool use. IAM auth, no secret, AWS GDPR DPA, processing kept inside EU regions. The `Converse` API is model-agnostic, so switching between Bedrock models (Amazon Nova Lite / Nova 2 Lite, Anthropic Claude Haiku 4.5, ...) is a model-ID change |
| A multi-provider registry (Bedrock + Gemini) | rejected with ADR-0005. No provider machinery is built |

## Decision

1. **One adapter, thin interface.** `services/api/src/imports/ai/` holds a single `BedrockExtractor` behind a small interface used only for testability (fakes in unit tests, recorded fixtures in contract tests):
   ```ts
   interface PageExtractor {
     extractPage(input: PageInput, opts: { modelId: string; timeoutMs: number; correlationId: string }): Promise<{ extraction: PageExtraction; usage: TokenUsage }>;
   }
   ```
   `PageExtraction` is the Zod schema in `packages/shared`. There is no provider id, no registry and no provider switch.
2. **Bedrock call**: `Converse` with a single forced tool whose input schema is the extraction JSON schema. Only **`eu.`-prefixed inference profile IDs** are accepted by the config validator. IAM allows `bedrock:InvokeModel` only on the EU inference profiles and on the underlying foundation models in EU regions, and denies `global.`/`us.`/`apac.` profiles and non-EU regions (architecture §17).
3. **Model catalogue in config.** The runtime config item `CONFIG#ai` (versioned, audited) holds:
   - `allowedModels[]`: the models an admin may pick, each with `{ modelId (exact, version-pinned eu. profile id), label, inputPricePerMTok, outputPricePerMTok, benchmarkId, benchmarkPassedAt }`. The deploy-time seed comes from `infra/config/<env>.ts` (`ai.allowedModels`, `ai.defaultModelId`);
   - `activeModelId` (must be in `allowedModels` and have a recorded NFR-026 benchmark pass);
   - optional `escalationModelId` (reserved, off);
   - the limits (≤ 10 files, ≤ 30 pages, ≤ 10 MB) within the FR-123 bounds, and the monthly spend cap.
   Aliases (`-latest`, unversioned ids) are refused.
4. **Pinned per import.** Each import records `{ processor: 'amazon-bedrock', region: 'eu', modelId, configVersion }` at submit (FR-198; the processor is a constant, recorded for the audit trail and the FR-199 safeguard). A running import keeps its model when the admin changes `activeModelId` (FR-196).
5. **Default model**: a **lite-class model** (Amazon Nova Lite or Nova 2 Lite through the `eu.` profile, after checking that its destination regions are EU-only), **subject to passing the NFR-026 benchmark**. Reason: at month-12 volume (8,000 pages) Haiku 4.5 costs about $68/month, against NFR-031 ($60 total for prod) and the default $10 cap; lite models cost about $4/month. If no lite model passes, the owner decides between raising the cap (and NFR-031) and accepting lower automation.
6. **Page-level processing**: all inputs are normalised to page images (≤ 1,568 px longest edge, ≤ 3.75 MB) and sent one page per call. This sidesteps per-model document-block limits and gives page-relative locations (FR-130).
7. **Safety** (NFR-016): fixed system prompt, document content treated as data, schema-only output, Zod re-validation, length caps, the owner section excluded (FR-129), no inferred values (FR-131), date order fixed to D/M/Y with low confidence when ambiguous (FR-135). No AI text is ever shown as advice.
8. **Activation gate**: a model can be made active only after a recorded NFR-026 benchmark pass (benchmark id in the config change, audited). Changing the active model does not change the processor (always AWS), so FR-199 re-acknowledgement is triggered only if the DISC-2 text itself changes (for example a model from a new vendor named in the notice); the product definition amendment of FR-199 is authoritative.

## Consequences

- Manual step in the AWS account: enable Bedrock model access for the models in `allowedModels` (Anthropic models need the use-case form). Check the service quotas (RPM/TPM) of the `eu.` profiles and request increases before launch. Since dev and prod share one account (ADR-0016), they share these quotas: dev keeps `extract-page` reserved concurrency at 2.
- The AWS GDPR DPA covers Bedrock. The Privacy Policy names "Amazon Web Services EMEA SARL (Amazon Bedrock, EU regions)" as the only AI processor.
- Contract tests for `BedrockExtractor` use recorded fixtures. The benchmark harness lives in `tools/ai-benchmark/` (built in slice 007, run in 011) and scores each candidate model ID.

## Amendment (2026-12-28, spec 008): approval rule and where the model list lives

- **Scope of the amendment**: decision item 3 is refined. The allowed-model list, its prices and the benchmark records (`benchmark: { reportRef, passedOn, synthetic? }`) are deploy config (`ai.allowedModels`, `infra/config/<env>.ts`), not part of `CONFIG#ai`. `CONFIG#ai` holds only the active model, the per-model settings, the monthly quota, the spend cap and the file limits.
- **Approval rule**: a model is approved only by a reviewed repository change that adds its benchmark record (the NFR-026 report path), deployed with the change that regenerates the IAM statements. `synthetic: true` records are accepted in dev only. The back office has no approve control.
- **Activation rule**: activating an approved model is a runtime admin action on `CONFIG#ai`. A switch to a model that is not approved is refused (`model_not_approved`), and nothing is written. The deploy default `ai.defaultModelId` is active, labelled "Not benchmarked yet", until `CONFIG#ai` is first saved.
- Requirement and design references: `specs/008-ai-governance-feedback/spec.md` (CL-05, CL-10, CL-14) and `docs/architecture/architecture.md` §10.2 (amendment of 2026-12-28).
