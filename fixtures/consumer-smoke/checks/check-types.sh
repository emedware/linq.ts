#!/usr/bin/env sh
# Typecheck all representative consumers against packed declarations.
# No path mappings, no skipLibCheck (each tsconfig sets skipLibCheck: false).
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
./node_modules/.bin/tsc --noEmit -p "$here/types/nodenext-esm/tsconfig.json"
echo "types: nodenext-esm ok"
./node_modules/.bin/tsc --noEmit -p "$here/types/nodenext-cjs/tsconfig.json"
echo "types: nodenext-cjs ok"
./node_modules/.bin/tsc --noEmit -p "$here/types/bundler/tsconfig.json"
echo "types: bundler ok"
echo "types: all representative consumers typecheck against packed declarations"
