#!/usr/bin/env sh
# Refresh the fixture from library sources: rebuild + repack tarballs,
# reinstall the fixture from them, verify the build. Run from repo root:
#   sh fixtures/sheets-fe/refresh.sh [--dev]
# --dev also starts `npm run dev` in the fixture afterwards.
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/google-sheets build
pnpm --filter @linq.ts/core build
pnpm --filter @linq.ts/idb build
sh scripts/pack-fixture-vendor.sh fixtures/sheets-fe packages/core packages/google-sheets packages/idb

cd fixtures/sheets-fe
rm -rf node_modules package-lock.json
npm install
npm run build

if [ "${1:-}" = "--dev" ]; then
  npm run dev
fi
