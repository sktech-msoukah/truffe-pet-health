# Dev synthetic model approval (008, CL-10, NFR-026)

Date: 2026-12-28. Scope: **dev only**. Task: T007.

## What a synthetic record is

Slice 008 makes "approved model" a recorded fact in the deploy config: `ai.allowedModels[].benchmark`
(`reportRef`, `passedOn`, `synthetic`). The admin can switch the active model only to a model that has such a record.
Nobody can approve a model from the back office.

The dev config carries a **synthetic** record for Nova Lite (`eu.amazon.nova-lite-v1:0`) and Nova 2 Lite
(`eu.amazon.nova-2-lite-v1:0`), pointing to this file, with `passedOn: 2026-12-28` and `synthetic: true`. Haiku has no
record, so the "model not approved" refusal (400 `model_not_approved`) can be tested in dev.

A synthetic record is a **stand-in so the governance flow (switch, pinning, audit) can be exercised in dev**. It is not
evidence that the model passed the NFR-026 benchmark: no 30-document benchmark was run, and no accuracy, safety or
cost result is claimed.

## Why prod refuses it

The prod config schema (`infra/config/schema.ts`) fails the synth when any `ai.allowedModels[].benchmark.synthetic` is
`true`. Prod has no benchmark record today, so in prod only the default model (`eu.amazon.nova-lite-v1:0`, 007 CD-1) is
usable until a real record exists. This keeps NFR-026 ("pass before activation") enforceable in code.

## What replaces it

Slice 011 runs the real NFR-026 benchmark (needs the 30-document set, product question 3), writes the report, and
adds real records (`synthetic: false`, real `reportRef` and date) to the prod config in a reviewed change.

## Prod limits (CD-3), to confirm before the first prod deploy

| Key                          | dev                 | prod                                    |
| ---------------------------- | ------------------- | --------------------------------------- |
| `ai.spendCapDefaultMicroUsd` | 200,000 (USD 0.20)  | 10,000,000 (USD 10)                     |
| `ai.spendCapMaxMicroUsd`     | 200,000             | 20,000,000 (USD 20)                     |
| `ai.spendGuardMicroUsd`      | 250,000 (unchanged) | **25,000,000** (raised from 10,000,000) |
| `imports.monthlyImportQuota` | 500                 | 20                                      |

The prod guard rises from USD 10 to USD 25 so that guard >= 1.25 x cap maximum (CL-05) and imports in progress finish
at the cap. **The owner must confirm these prod limits before the first prod deploy of 008** (CD-3, OQ-7). Worst case
monthly Bedrock spend in prod: the cap set by the admin (<= USD 20) plus in-flight overshoot (<= USD 5).
