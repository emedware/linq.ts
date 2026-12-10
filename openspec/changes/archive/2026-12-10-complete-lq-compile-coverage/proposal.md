# Proposal

## Why

Compile mode already fails instead of silently preserving recognized lq templates, but runtime-valid queries still fail because lowering is incomplete. Consumers need one language acceptance boundary: language-valid templates compile in both flavors, while language errors retain the shared diagnostics.

## What Changes

- Complete lowering for live outer scopes across member-from chains, scalar continuation joins, left joins after continuations and every other shape admitted by shared language validation, including accepted ordering continuations.
- Remove compiler-only shape rejections and stub-dependent acceptance differences without shrinking the language, adding runtime parser fallback or implicitly materializing data.
- Preserve binding snapshots, evaluation order, deferred execution, provider routing, sync feature isolation and parser-free emitted helpers.
- Add a validation-to-compilation coverage matrix and real plugin/bundle regressions so valid templates cannot silently remain in output.
- Correct stale compiler specs, README/build-skill guidance and docs-site claims; document the existing continuation-spec conflicts without broadening or shrinking the shared language in this compiler change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lq-build-plugin`: Require complete compilation of language-valid templates, remove documented compiler-only exceptions, and retain shared diagnostics and parser-free output.
- `lq-build-skill`: Document complete language coverage and no runtime fallback, with accurate compile-only global setup and execution-time limits.

## Impact

packages/lq structural analysis, emission, plugin validation and regression tests; memory/Knex execution tests and packed sync fixture; packages/lq README and shipped build skill; apps/docs-site compiler/syntax guidance. Runtime provider/data errors remain execution-time errors, and unrelated TypeScript, bundler and infrastructure failures remain possible. No new language clauses, provider capabilities, publication changes or manual materialization requirement are introduced.
