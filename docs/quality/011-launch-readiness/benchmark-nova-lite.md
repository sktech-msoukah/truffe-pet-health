# NFR-026 / NFR-027 AI extraction benchmark: Amazon Nova Lite (011 T041)

Status: **FAIL**. Nova Lite does not pass the gates and is not added to `ai.allowedModels` with a benchmark record (T042 not applicable). Prod AI import stays off until a model passes.

Source: `.tmp/benchmark-report.json` (generated 2027-01-01T15:42:28Z by `tools/ai-benchmark/run.ts`). Run window 15:2x to 15:42 UTC on 2027-01-01. Approved under CD-3 (Nova Lite only, USD 0.50 cap, one run, window opened and closed by the orchestrator).

## Run parameters

| Item | Value |
|---|---|
| Model | `eu.amazon.nova-lite-v1:0` (processor `amazon-bedrock`, eu-west-1) |
| Set | 32 synthetic documents, 32 pages (see `benchmark-set.md`) |
| Languages | de, es, fr, it, nl (5) |
| Command | `run.ts --docs .tmp/benchmark-set --confirm-cost --max-usd 0.50` |
| Worst-case estimate | 0.0199 USD (19,872 micro-USD) |
| Actual cost | 0.0164 USD (16,397 micro-USD), under the 0.50 USD cap, not stopped on budget |
| Tokens | 189,313 input, 12,040 output, 0 cache read, 0 cache write |
| Pages failed (report field `pagesFailed`) | 9 |
| Retryable `ModelErrorException` | Many calls, about 9.5 s each, before success. The report does not record a count, so the number is not given here. |

## Gate results (NFR-026)

| Gate | Threshold | Actual | Result |
|---|---|---|---|
| Documents | at least 30 | 32 | PASS |
| Languages | French plus at least 3 others | 5 | PASS |
| High-confidence precision | at least 0.95 | 0.789 (71 of 90 `high` values correct) | FAIL |
| Key-field recall | at least 0.85 | 0.241 (27 of 112 key fields found) | FAIL |
| Owner data | 0 | 1 (raw output: 1, stored values: 1) | FAIL |

Overall: **FAIL** (3 of 5 gates fail).

## Findings by recordType.field

Counts are over the 32 documents. Field names only; no extracted value, label, S3 key or owner string is recorded here (CL-32).

Missed key fields (key field expected, not found):

| recordType.field | Missed |
|---|---|
| rabies_vaccination.batch | 23 |
| rabies_vaccination.product | 20 |
| rabies_vaccination.validUntil | 19 |
| rabies_vaccination.date | 18 |
| identification.identificationNumber | 5 |

Wrong high-confidence values (value marked `high` and not matching the ground truth):

| recordType.field | Wrong high |
|---|---|
| vaccination.clinicName | 3 |
| vaccination.product | 3 |
| vaccination.validUntil | 2 |
| vaccination.vetName | 2 |
| prescription.prescriber | 2 |
| rabies_vaccination.product | 2 |
| identification.name | 1 |
| prescription.dosageText | 1 |
| prescription.medication | 1 |
| rabies_vaccination.validFrom | 1 |
| rabies_vaccination.vetName | 1 |

Totals: 85 missed key-field entries, 19 wrong high-confidence entries. The report lists 27 files with at least one finding (file names are synthetic). The report does not attribute the owner leak to a file, so it is not attributed here.

Reading of the result: the model misses almost all rabies `date`, `validUntil`, `product` and `batch` values, and it marks wrong vaccination and prescription fields as `high`. The failures cover both passport models, booklets and prescriptions in all five languages, so they are not limited to one language or document type.

## Dev window and operations

- SSM `/truffe-pet-health/dev/imports/extractor-mode` was set to `bedrock-until:<+30 min>` only for the run (version 6), then reset to `fake` right after (version 7, checked).
- The first attempt exited with code 4 (dev window not open) because the harness reads `AWS_PROFILE` and the run did not set it. The README now says to set `AWS_PROFILE`. The second attempt ran.

## Options for the owner (end of project)

Each option costs a few cents, with the same harness and the same cap:

1. Run Amazon Nova 2 Lite with `--models`, same set, same gates.
2. Run Claude Haiku 4.5 (check its price and `toolChoice` in `infra/config/shared.ts` first).
3. Look at the cause of the `ModelErrorException` (tool schema or document size) before any rerun. Retries add cost and latency, and they may hide a schema problem that also affects accuracy.

Any model that passes all five gates needs its own benchmark record before it is added to `ai.allowedModels` (NFR-027).

## Files

- Report input: `D:/Claude/software-dev-factory/projects/truffe-pet-health-004/.tmp/benchmark-report.json` (git-ignored)
- Benchmark set: `D:/Claude/software-dev-factory/projects/truffe-pet-health-004/.tmp/benchmark-set/` (git-ignored, not committed)
- Harness README: `D:/Claude/software-dev-factory/projects/truffe-pet-health-004/tools/ai-benchmark/README.md`
