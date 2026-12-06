#!/bin/bash
# usage: render.sh CURL_SIGN "frames" outpng
set -e
cd "$(dirname "$0")/../../../.."
cp tools/headless/punch-gen.test.ts.txt packages/engine/test/zz-gen-punch.test.ts
CURL_SIGN=$1 npx vitest run packages/engine/test/zz-gen-punch.test.ts >/dev/null 2>&1 || true
rm -f packages/engine/test/zz-gen-punch.test.ts
cp /home/claude/work/punch.json packages/engine/tools/headless/www/media/punch.json
cd packages/engine/tools/headless
rm -f www/uploads/f*.png
sed -i 's/width="640" height="360"/width="1280" height="720"/' run-check.mjs
HASH="$2" timeout 1700 node run-check.mjs e2e-punch.ts 1600000 > /tmp/punch-out.txt 2>&1 || true
sed -i 's/width="1280" height="720"/width="640" height="360"/' run-check.mjs
head -c 300 /tmp/punch-out.txt
