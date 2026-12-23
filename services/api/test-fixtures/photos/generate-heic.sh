#!/usr/bin/env bash
# Builds gps.heic (synthetic, fake GPS). Needs libheif `heif-enc` + exiftool, or macOS `sips` + exiftool.
# Run on a Mac or in CI (apt-get install libheif-examples libimage-exiftool-perl). Output: ./gps.heic
set -euo pipefail
cd "$(dirname "$0")"
node generate.mjs >/dev/null            # makes plain.png (synthetic gradient)
if command -v heif-enc >/dev/null; then heif-enc -q 50 plain.png -o gps.heic
elif command -v sips >/dev/null; then sips -s format heic plain.png --out gps.heic
else echo "no HEIC encoder (heif-enc or sips)" >&2; exit 1; fi
command -v exiftool >/dev/null || { echo "exiftool missing" >&2; exit 1; }
exiftool -overwrite_original -GPSLatitude=48.8566 -GPSLatitudeRef=N -GPSLongitude=2.3522 -GPSLongitudeRef=E gps.heic
