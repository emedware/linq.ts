#!/usr/bin/env sh
# Refresh the sqlite-cli fixture: rebuild + repack core/lq tarballs, reinstall
# the fixture from them, verify the credential-free report. Run from repo root:
#   sh fixtures/sqlite-cli/refresh.sh
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/core build
pnpm --filter @linq.ts/lq build
mkdir -p fixtures/sqlite-cli/vendor
rm -f fixtures/sqlite-cli/vendor/*.tgz
pnpm --filter @linq.ts/lq exec pnpm pack --pack-destination ../../fixtures/sqlite-cli/vendor
pnpm --filter @linq.ts/core exec pnpm pack --pack-destination ../../fixtures/sqlite-cli/vendor
ls fixtures/sqlite-cli/vendor

cd fixtures/sqlite-cli
rm -rf node_modules package-lock.json
npm install
npm run report
