#!/usr/bin/env sh
# Refresh the consumer-smoke fixture from library sources: rebuild + repack
# tarballs, reinstall the fixture from them, verify all packed-consumer
# checks. Run from repo root: sh fixtures/consumer-smoke/refresh.sh
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/core build
pnpm --filter @linq.ts/lq build
pnpm --filter @linq.ts/knex build
sh scripts/pack-fixture-vendor.sh fixtures/consumer-smoke packages/core packages/lq packages/knex

cd fixtures/consumer-smoke
rm -rf node_modules package-lock.json
npm install
npm run check
