# Import fixtures (007 T009: CL-36, NFR-032)

All files are synthetic: fictitious chip numbers (`250269800000678`, `250269800000901`), fictitious owner, product and vet names.
No real or personal data, no malware file (the infected test file only exists through `eicarBytes()` in
`tests/acceptance/pets/helpers.ts`), and no Bedrock call is needed to produce or use them.

| File | What it is | Bytes | SHA-256 | Pages |
|---|---|---|---|---|
| `passport-legacy-identification.png` | Legacy EU passport identification page, fictitious chip 250269800000678 | 60600 | `1eda43b5df81c5e8146821d0327a3b17716d59c58a54ab3b44141a4462bcee05` | 1 |
| `passport-legacy-rabies.png` | Legacy EU passport rabies page: product, batch, date and valid until | 59809 | `9b9eef14559c3db839dfba2b33a04ae254094345b79c01f8458c49692d991426` | 1 |
| `owner-page.png` | Owner page with the fictitious strings of owner-strings.ts (must never reach a stored item or a log) | 47612 | `e32612d2a93392bb9f2c1da198de04fa8200fd2428cd07b0c05cc6df76469808` | 1 |
| `stamped-batch.png` | Other-vaccinations page with a rotated stamped batch line | 52808 | `d6fd3f76450b54a8d531176e14f3ea5fab2978f1e0b385d9363cb12ec7d2e26e` | 1 |
| `rabies-no-valid-until.png` | Rabies page where the "Valid until" cell is empty | 57927 | `c146d175c6a24391576ade1250b2bb2de87372de94b03c3fe8b63860c040c117` | 1 |
| `passport-2-identification.png` | Second legacy passport identification page, fictitious chip 250269800000901 | 60198 | `2317b9971bc6a9694a095462f107b7dcdcd4a3ae17c58cf466c9e67b06669819` | 1 |
| `handwritten-date.png` | Handwritten-style vaccination record with the ambiguous date 03/04/25 | 40286 | `9c3ecba84a061ba72a7d5899b98d1a09a9e02a76c68cbd8ba50740e9f6073ad6` | 1 |
| `prompt-injection.png` | Vaccination record carrying prompt-injection text; the fake extractor returns malformed output once | 47801 | `e470707fe56f8d65d0cb1ed35c63d3cc4d1070e078528f29ae2ebca85c844149` | 1 |
| `always-unavailable.png` | Page whose extraction always fails with ServiceUnavailable (4 attempts, then the page fails) | 34484 | `b3589ed0470b46ca57719db96c0b2b7ee2e654e70d35f57a046895fbc277b190` | 1 |
| `blurred-page.png` | Rabies page blurred (sigma 9): classified other_or_unreadable, no proposal | 118501 | `9aa5bcf4c5cd710958ab06b7d9a72595661a61cf7b6dfda45e018ed881a8cdf6` | 1 |
| `prescription-2p.pdf` | 2-page PDF prescription (one medication per page) | 2755 | `1d18a74c79c081e37728ac9ce5b805b6d577819d85f3d24a1090c6a2ff390368` | 2 |
| `pages-21.pdf` | 21-page PDF, one page over the 20-page limit (CL-02, D25) | 9813 | `d53eccce3d0f2e09f33204e08bfbc757e5b3538bea25789cdd0f96e7a9e8824c` | 21 |

`owner-strings.ts` holds the fictitious owner strings rendered on `owner-page.png`; no extraction fixture, stored item or
log line may contain them (CL-10, CL-32).

## How they were produced

```
npx tsx tools/imports/make-fixtures.ts
```

- PNG pages (800x1100): SVG templates (generic `sans-serif` text) rasterised with `sharp` (`blurred-page.png` is the rabies
  template blurred with sigma 9). `stamped-batch.png` rotates the batch line by -4 degrees; `handwritten-date.png` uses an
  italic cursive family.
- PDFs: `pdf-lib` with fixed creation and modification dates and no object streams, so the bytes are stable.
- The 31-page batch of the limit tests is not committed: `tools/imports/batch-builder.ts` builds it in memory.
- Text rendering depends on the fonts of the machine that runs the generator, so the bytes (and these hashes) can differ on
  another machine. Regenerate the files, `index.json` and this README together, never one of them alone.

## Fake extractor fixtures

`services/api/src/imports/ai/fixtures/index.json` maps each SHA-256 above to a `<file>.json` with the extraction the model
should return for every page (`FakePageExtractor`, keyed by SHA-256 + page). A page entry may carry a `script`:

- `{ "failures": { "kind": "ServiceUnavailable", "times": 4, "thenFail": true } }`: the extractor fails 4 times in a row
  (the first call and 3 retries); with `thenFail` the page then fails for good (no `extraction`).
- `{ "malformedOnce": true }`: the first call returns malformed output, the next call returns `extraction`.

A file whose SHA-256 is not in the index gives `other_or_unreadable`.
