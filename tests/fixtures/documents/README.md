# Document vault fixtures (006 T009: FR-114, FR-119, NFR-021)

All files are synthetic (OQ-8): no real or personal data. Total size is about 2 KB.

| File | What it is | Used by |
|---|---|---|
| `sample.heic` | 96x64 gradient HEIC (HEVC via x265) with EXIF Orientation 1 and fake GPS (public city-centre coordinates 48 51 24 N / 2 21 7 E) | `vault-image.test.ts` (HEIC to JPEG, no metadata left) |
| `password-protected.pdf` | One blank page, encrypted with a user password (AES-256, R=6). Password: `truffe-fixture` (only to prove that the right password opens it; the pipeline never accepts one) | `pdf.test.ts` (`password_protected`) |
| `generate.py` | Reproducible generator of both files | n/a |

## Regenerate

```
pip install pillow pillow-heif pikepdf      # pillow-heif wheels bundle libheif with the x265 encoder
python tests/fixtures/documents/generate.py
```

`sharp` cannot write HEIC (its prebuilt libvips has no HEVC encoder), and `pdf-lib` cannot encrypt,
hence Python for these two files. Every other fixture (PDFs of 1, 3, 20 and 21 pages, JPEG with GPS EXIF,
truncated JPEG, zip named `.pdf`) is built in memory at test time. Regenerated files differ byte for byte
(random encryption salt, encoder), which is harmless.
