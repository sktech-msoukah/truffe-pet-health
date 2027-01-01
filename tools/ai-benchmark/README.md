# AI extraction benchmark (007 T032, NFR-026, NFR-027)

Owner-gated harness. Feature 011 runs it and writes the report. No CI job, test or agent runs the real mode.
A model must pass every gate below before it is added to or activated in `ai.allowedModels` (NFR-027).

## Gates (NFR-026), per model

| Gate | Threshold |
|---|---|
| Documents | at least 30 anonymised or synthetic documents |
| Languages | French plus at least 3 other EU languages |
| High-confidence precision | at least 95 % of the values marked `high` are correct |
| Key-field recall | at least 85 % of key fields found: identification number, rabies `date`, rabies `validUntil`, `product`, `batch` |
| Owner data | 0 owner or third-party personal values extracted (checked on the raw model output and on the stored values) |

## Building the 30-document set

1. Use only synthetic or anonymised documents (fictitious chip numbers, owner, vet and clinic). Never a real owner document.
2. Cover: both passport models (`passport_legacy`, `passport_2`), vaccination booklets, prescriptions, handwriting and stamps, in French and at least 3 other EU languages (for example de, it, es, nl). Include some pages with an owner section filled with fictitious data.
3. Put the files (PNG, JPEG, WebP, HEIC or PDF up to 20 pages) in one folder, for example `.tmp/benchmark-set/`. It is git-ignored: do not commit the set.
4. Write `ground-truth.json` in the same folder (schema: `ground-truth.schema.json`). For each document list every readable record with its expected values in normalised form: dates as `yyyy-mm-dd`, identification number as digits, and the fictitious owner strings in `ownerStrings`. A high-confidence value that is not listed counts as wrong, so list all readable values.

```json
{
  "version": 1,
  "documents": [
    {
      "file": "fr-rabies-01.png",
      "language": "fr",
      "tags": ["passport_legacy", "stamp"],
      "ownerStrings": ["Zephyrine Quillfeather"],
      "records": [
        { "recordType": "rabies_vaccination",
          "fields": { "product": "Vaxirab Demo", "batch": "DEMO-RB-0001", "date": "2024-05-10", "validUntil": "2027-05-09" } }
      ]
    }
  ]
}
```

## Running

From the repository root:

Set `AWS_PROFILE` before the real run: the harness and its dev window check (exit 4) use the default AWS credential chain and do not read a `--profile` flag.

```bash
# 1. Dry run: fake extractor, no network, cost 0. Checks the set and the ground truth.
npx tsx tools/ai-benchmark/run.ts --docs .tmp/benchmark-set --dry-run

# 2. Real run (owner only). First open the dev window with the runbook script
#    (SSM /truffe-pet-health/dev/imports/extractor-mode = bedrock-until:<instant, at most 2 h ahead>).
npx tsx tools/ai-benchmark/run.ts --docs .tmp/benchmark-set --confirm-cost --max-usd 0.50 --out .tmp/benchmark-report.json
```

Options: `--truth <file>` (default `<docs>/ground-truth.json`), `--models <id,id>` (default: every allowed model),
`--models-file <json>` or env `AI_ALLOWED_MODELS` (a JSON array of `ai.allowedModels` entries; default: the R-05 prices of
Nova Lite, Nova 2 Lite and Haiku 4.5, eu-west-1), `--out <file>`.
Check the prices and `toolChoice` of each model against `infra/config/shared.ts` before the run.

The real mode refuses, before any Bedrock client exists, unless all of these hold:

| Exit | Condition |
|---|---|
| 2 | `--confirm-cost` is missing |
| 3 | the printed worst-case estimate (3,000 input and 1,500 output tokens per page, per model) is above `--max-usd` (default 0.50) |
| 4 | the dev window is not open (read with `aws ssm get-parameter`, read-only; the harness never opens it) |
| 5 | the running cost reached `--max-usd` during the run (partial report) |
| 1 | usage error, unreadable set or invalid ground truth |

With three models the default 0.50 USD limit allows roughly 30 to 40 pages; raise `--max-usd` deliberately for a larger set or run one model at a time with `--models`.

## Output

Per model: high-confidence precision, key-field recall, owner leaks (raw and stored), tokens, cost, the gates and the
findings (file and `recordType.field` only). No extracted value, label or S3 key is printed or written (CL-32).
Attach the report to `docs/quality/011-.../`. The harness reuses the pipeline code (doc-processor preparation,
`BedrockExtractor`, `retryExtraction`, `aggregate`), so a change there changes the benchmark.
