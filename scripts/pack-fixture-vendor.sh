#!/usr/bin/env sh
# Pack workspace packages into a fixture's vendor/ dir under STABLE,
# version-free filenames (linq.ts-core.tgz, ...).
# Usage: sh scripts/pack-fixture-vendor.sh <fixture-dir> <pkg-dir>...
# Example: sh scripts/pack-fixture-vendor.sh fixtures/sheets-fe packages/core packages/google-sheets
set -eu
if [ "$#" -lt 2 ]; then
  echo "usage: $0 <fixture-dir> <pkg-dir>..." >&2
  exit 1
fi
FIXTURE="$1"
shift
mkdir -p "$FIXTURE/vendor"
rm -f "$FIXTURE"/vendor/*.tgz
for PKG in "$@"; do
  # Pack to a temp dir so the versioned filename never leaks into vendor/.
  DEST="$(mktemp -d)"
  PKG_ABS="$(cd "$PKG" && pwd)"
  PKG_BASENAME="$(basename "$PKG")"
  FIXTURE_ABS="$(cd "$FIXTURE" && pwd)"
  # --filter <pkg-dir> runs in the workspace root so relative
  # --pack-destination resolves against the package dir, not ROOT.
  pnpm --filter "./$PKG" exec pnpm pack --pack-destination "$DEST"
  # pnpm pack emits exactly one versioned tgz (name-version.tgz).
  TGZ="$(ls "$DEST"/*.tgz)"
  STABLE="linq.ts-${PKG_BASENAME}.tgz"
  mv "$TGZ" "$FIXTURE_ABS/vendor/$STABLE"
  rmdir "$DEST"
  # Sanity:packing must stay self-contained (workspace:* rewritten by pnpm).
  if tar -xOf "$FIXTURE_ABS/vendor/$STABLE" package/package.json | grep -q 'workspace:'; then
    echo "pack-fixture-vendor: $STABLE still references workspace:*" >&2
    exit 1
  fi
done
ls "$FIXTURE/vendor"
