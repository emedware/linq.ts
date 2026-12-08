#!/usr/bin/env sh
# Refresh the fixture from library sources: rebuild + repack tarballs,
# reinstall the fixture from them, verify build + bundles + tests.
# Run from repo root: sh fixtures/lq-sync/refresh.sh
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/lq build
pnpm --filter @linq.ts/core build
mkdir -p fixtures/lq-sync/vendor
pnpm --filter @linq.ts/lq exec pnpm pack --pack-destination ../../fixtures/lq-sync/vendor
pnpm --filter @linq.ts/core exec pnpm pack --pack-destination ../../fixtures/lq-sync/vendor
ls fixtures/lq-sync/vendor

cd fixtures/lq-sync
rm -rf node_modules package-lock.json
npm install
npm run build
npm run bundle
npm run sizes
npm run sizes -- --check
npm test
