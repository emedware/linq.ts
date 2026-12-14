#!/usr/bin/env sh
# Refresh the sqlite-cli fixture: rebuild + repack core/lq tarballs, reinstall
# the fixture from them, verify the credential-free report. Run from repo root:
#   sh fixtures/sqlite-cli/refresh.sh
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/core build
pnpm --filter @linq.ts/lq build
sh scripts/pack-fixture-vendor.sh fixtures/sqlite-cli packages/core packages/lq

cd fixtures/sqlite-cli
rm -rf node_modules package-lock.json
npm install
npm run report
