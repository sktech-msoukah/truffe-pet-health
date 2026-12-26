"""Regenerates the binary fixtures of the documents vault tests (006 T009).

    pip install pillow pillow-heif pikepdf
    python tests/fixtures/documents/generate.py

Everything is synthetic (OQ-8): a gradient image and a blank page, no real or personal data.
"""
from pathlib import Path

import pikepdf
from PIL import Image
from pillow_heif import register_heif_opener

register_heif_opener()
out = Path(__file__).resolve().parent

# sample.heic: 96x64 gradient, EXIF with Orientation 1 and fake GPS (public city-centre coordinates).
img = Image.new("RGB", (96, 64))
img.putdata([(x * 255 // 95, y * 255 // 63, 128) for y in range(64) for x in range(96)])
exif = Image.Exif()
exif[0x0112] = 1
gps = exif.get_ifd(0x8825)
gps[1], gps[2] = "N", (48.0, 51.0, 24.0)
gps[3], gps[4] = "E", (2.0, 21.0, 7.0)
img.save(out / "sample.heic", format="HEIF", quality=60, exif=exif)

# password-protected.pdf: one blank page, user password required to open (RC4/AES via qpdf).
pdf = pikepdf.new()
pdf.add_blank_page(page_size=(200, 200))
pdf.save(
    out / "password-protected.pdf",
    encryption=pikepdf.Encryption(user="truffe-fixture", owner="truffe-fixture-owner", R=6),
)
