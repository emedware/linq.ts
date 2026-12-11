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
mkdir -p fixtures/consumer-smoke/vendor
rm -f fixtures/consumer-smoke/vendor/*.tgz
pnpm --filter @linq.ts/lq exec pnpm pack --pack-destination ../../fixtures/consumer-smoke/vendor
pnpm --filter @linq.ts/core exec pnpm pack --pack-destination ../../fixtures/consumer-smoke/vendor
pnpm --filter @linq.ts/knex exec pnpm pack --pack-destination ../../fixtures/consumer-smoke/vendor
ls fixtures/consumer-smoke/vendor

cd fixtures/consumer-smoke
rm -rf node_modules package-lock.json
npm install
npm run check
