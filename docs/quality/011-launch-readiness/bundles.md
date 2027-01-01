# Lambda bundles (T023, FU9-07, CL-25)

Measured with `node infra/scripts/bundle-report.mjs` (esbuild minified ESM, SDK and native modules external, no source maps; slightly above the CDK figures of the 009 notes). Budget 1.0 MB per API `index.mjs` (reports 1.5 MB).

| function | before MB | after MB | budget |
|---|---|---|---|
| doc-processor | 3.114 | 2.817 | 1 |
| account | 1.492 | 1.210 | 1 |
| imports | 1.471 | 1.242 | 1 |
| travel | 1.235 | 0.937 | 1 |
| rules | 1.221 | 0.924 | 1 |
| reminders | 1.221 | 0.923 | 1 |
| records | 1.219 | 0.955 | 1 |
| contacts | 1.110 | 0.813 | 1 |
| admin | 1.068 | 0.786 | 1 |
| reports | 1.054 | 1.055 | 1.5 |
| identity | 1.040 | 0.758 | 1 |
| pets | 1.033 | 0.736 | 1 |
| documents | 1.017 | 0.753 | 1 |
| feedback | 1.007 | 0.710 | 1 |
| platform | 0.650 | 0.650 | 1 |

Changes: classification/title helpers moved to `records/title-text.ts` (per-namespace JSON instead of the whole i18n index); `reminders/dose-plan.ts` breaks the `materialise.ts` to `doses.ts` cycle; `shared/i18n/langs.ts` leaf for language codes (auth schema no longer bundles the catalogues); email and imports templates import only their namespace. Still over 1.0 MB: imports (libphonenumber, zod, luxon), account (archiver), doc-processor (libheif, native image function, not an API route bundle). Cold starts are measured on dev (T058).
