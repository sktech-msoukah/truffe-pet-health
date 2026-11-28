# 0005. Google Gemini as the alternative AI provider (Vertex AI EU preferred; paid Gemini API only under EU processing)

- **Status**: Rejected (owner decision 2026-11-28). Nothing in the Decision section below is implemented; it is kept as the record of the option that was considered. See ADR-0004 for the Bedrock-only design.
- **Date**: 2026-11-28
- **Requirements**: FR-196, FR-197, FR-199, NFR-013, NFR-017, NFR-026, NFR-027, A-10

## Context

The user explicitly asked that the import can switch to Google Gemini by configuration. The binding conditions are: only the paid tier or Vertex AI EU (the free tier uses data for product improvement), no training on the data, and EU processing (NFR-017: "all AI processing MUST stay in the EU/EEA"; FR-196: "allowed only under a paid contract with EU-region processing and no use of data for training").

## Options considered

| Option | EU processing | Training use | Credentials | Notes |
|---|---|---|---|---|
| Gemini API free tier | no guarantee | **yes** (product improvement) | API key | **rejected** |
| Gemini API paid tier | no contractual EU data-residency guarantee for processing at the time of writing (to verify with Google's current terms) | no | API key | allowed only if the operator records evidence of EU processing; otherwise it fails NFR-017 |
| **Vertex AI Gemini in an EU location** (for example `europe-west9` Paris or `europe-west1`), regional endpoint, not the `global` endpoint | yes (data residency for the regional endpoint) | no (Google Cloud terms + DPA) | **Workload Identity Federation from AWS: no long-lived key** | preferred |

Indicative cost per 4-page import: Gemini 2.5 Flash-Lite ≈ $0.0025, a Gemini 3 Flash class model ≈ $0.015 (list prices, to verify for Vertex EU). Fixed cost: $0 with WIF, or $0.40/month for a Secrets Manager secret if the API key is used.

## Decision

1. Implement `VertexGeminiProvider` (slice 008) against a **regional EU endpoint**, with `responseMimeType: application/json` + `responseSchema`, the same page input and the same Zod validation as Bedrock.
2. **Credentials**: GCP **Workload Identity Federation** with an AWS provider bound to the `extract-page` Lambda role ARN. `google-auth-library` `ExternalAccountClient` exchanges the AWS role credentials for a short-lived Google access token. The federation config (non-secret) lives in SSM `/truffe-pet-health/<env>/ai/vertex/wif-config`. No Google key is stored anywhere.
3. `GeminiApiProvider` (API key) is **optional and disabled by default**. If enabled, the key lives in **Secrets Manager** `truffe-pet-health/<env>/ai/gemini-api-key` (created only when `ai.geminiApiEnabled=true`), is read at cold start through Powertools Parameters (5-minute cache), and is never logged or sent to the client. The admin UI refuses to activate it unless an "EU processing and no-training contract evidence" reference is recorded (audited), so FR-196 and NFR-017 hold.
4. Activation of any Gemini model requires an NFR-026 benchmark pass and triggers the DISC-2 re-acknowledgement for users who have not seen Google named (FR-199). The Privacy Policy lists Google as a processor only while it is active or was used.
5. Egress: the Lambda calls Google over the public internet (TLS). No VPC or NAT is needed.

## Consequences

- One more external processor to document (DPA with Google Cloud, record of processing). This is an owner task at activation time.
- The boundary policy may need nothing new for WIF (the exchange uses a signed `sts:GetCallerIdentity` request, which no IAM permission gates). This is to be confirmed in slice 008, because the boundary denies `sts:AssumeRole`.
- If Google offers contractual EU processing for the paid Gemini API later, enable that adapter with the evidence reference. No architecture change is needed.

## Owner decision (2026-11-28)

The owner decided to keep **only Amazon Bedrock** (EU cross-region inference) "to keep it simple and compliant". No Gemini / Vertex AI / AI Studio integration is built. The operator-configurable choice remains at the level of the **Bedrock model** (pinned model IDs in config), not the provider.
