#!/usr/bin/env bash
# Builds a "scanned" stress set: each clean PDF becomes an image-only PDF that is
# low-resolution, grey, slightly rotated, noisy and JPEG-compressed, like a fax or phone scan.
# No text layer survives, so the model has to read pixels.
set -euo pipefail
cd "$(dirname "$0")/.."
# Two tiers: "scan" (150 dpi office scanner) and "fax" (100 dpi, heavy noise, bad JPEG).
tier=${1:-scan}
if [ "$tier" = fax ]; then dpi=100; noise=0.35; q=38; else dpi=150; noise=0.15; q=60; fi
src=data/docs; out=data/docs-$tier; tmp=$(mktemp -d)
rm -rf "$out"; mkdir -p "$out"
i=0
for pdf in "$src"/*.pdf; do
  name=$(basename "$pdf" .pdf)
  pdftoppm -r "$dpi" -gray -png -singlefile "$pdf" "$tmp/$name"
  # Deterministic per-file rotation between -1.8 and +1.8 degrees.
  rot=$(awk -v i="$i" 'BEGIN{ printf "%.1f", ((i*37)%37)/10 - 1.8 }')
  magick "$tmp/$name.png" -background white -rotate "$rot" \
    -attenuate "$noise" +noise Gaussian -blur 0x0.6 -level 8%,92% \
    -quality "$q" "$tmp/$name.jpg"
  magick "$tmp/$name.jpg" -density "$dpi" "$out/$name.pdf"
  i=$((i+1))
done
rm -rf "$tmp"
echo "Wrote $(ls "$out" | wc -l) scanned PDFs to $out"
