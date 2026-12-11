#!/usr/bin/env sh
# Refresh the fixture from library sources: rebuild + repack tarballs,
# reinstall the fixture from them, verify the build. Run from repo root:
#   sh fixtures/idb-browser/refresh.sh [--dev]
# --dev also starts `npm run dev` in the fixture afterwards.
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm --filter @linq.ts/idb build
pnpm --filter @linq.ts/core build
mkdir -p fixtures/idb-browser/vendor
rm -f fixtures/idb-browser/vendor/*.tgz
pnpm --filter @linq.ts/idb exec pnpm pack --pack-destination ../../fixtures/idb-browser/vendor
pnpm --filter @linq.ts/core exec pnpm pack --pack-destination ../../fixtures/idb-browser/vendor
ls fixtures/idb-browser/vendor

cd fixtures/idb-browser
rm -rf node_modules package-lock.json
npm install
npm run build

if [ "${1:-}" = "--dev" ]; then
  npm run dev
fi
