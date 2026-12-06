#!/usr/bin/env bash
# Builds the app/installer icons from Charles's AAA-2 monogram (build/monogram.svg, the master mark).
# Black mark on a white rounded tile so it reads on both dark and light taskbars. Needs rsvg-convert + ImageMagick.
set -euo pipefail
cd "$(dirname "$0")/../build"
tmp=$(mktemp -d)
rsvg-convert -w 2048 -h 2048 monogram.svg -o "$tmp/m.png"
convert "$tmp/m.png" -trim +repage -resize 800x800 "$tmp/mt.png"
convert -size 1024x1024 xc:none -fill white -draw "roundrectangle 24,24 1000,1000 200,200" "$tmp/tile.png"
convert "$tmp/tile.png" "$tmp/mt.png" -gravity center -composite PNG32:icon.png
convert icon.png -define icon:auto-resize=256,128,64,48,32,24,16 icon.ico
python3 -c "from PIL import Image; Image.open('icon.png').convert('RGBA').save('icon.icns', sizes=[(s, s) for s in (16, 32, 64, 128, 256, 512, 1024)])"
for e in ico icns png; do cp "icon.$e" "document.$e"; done
rm -rf "$tmp"
echo "icon.png + icon.ico written from monogram.svg"
