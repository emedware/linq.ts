#!/usr/bin/env sh
# Refresh the fixture from library sources: rebuild + repack tarballs,
# reinstall the fixture from them, verify build + bundles + tests.
# Run from repo root: sh fixtures/lq-sync/refresh.sh
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/core build
pnpm --filter @linq.ts/lq build
sh scripts/pack-fixture-vendor.sh fixtures/lq-sync packages/core packages/lq

cd fixtures/lq-sync
rm -rf node_modules package-lock.json
npm install
npm run build
npm run bundle
npm run sizes
npm run sizes -- --check
npm test
