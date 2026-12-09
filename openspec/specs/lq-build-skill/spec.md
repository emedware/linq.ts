# lq-build-skill Specification

## Purpose

Agent skill documenting how to wire the `lq` build plugin per bundler and how to declare a global `lq` instead of importing `@linq.ts/lq`, including the fake-sync interface pattern over `@linq.ts/core/sync`.

## Requirements

### Requirement: Bundler wiring documentation

The skill SHALL document where/how to add `lqPlugin` for the supported bundlers (vite via `unplugin`, rollup, esbuild), covering `validate-only` (default) vs `compile` (opt-in) modes, the `tag` option for custom/global tag names, and that validation failures carry the same clause-index diagnostics as the runtime tag.

#### Scenario: Agent wires the plugin from the skill alone
- **WHEN** an agent with only the skill and a fresh bundler project follows its steps
- **THEN** `validate-only` fails the build on an invalid template naming clause and range variable, and `compile` emits method calls for an analyzable read while leaving a non-static template on the runtime tag.

### Requirement: Global `lq` declaration instead of import

The skill SHALL explain how to declare `lq` as a global (`declare global` typing plus `globalThis.lq` assignment or compile-only usage where no runtime import is needed), so compiled output references the tag without importing `@linq.ts/lq`, and SHALL note the import-boundary consequence (runtime entry stays parser-free when fully compiled).

#### Scenario: No runtime import in compiled output
- **WHEN** a project declares the global per the skill and compiles all templates
- **THEN** sources contain no `from '@linq.ts/lq'` import and the bundle contains no parser/desugar code.

### Requirement: Fake sync interface over core/sync

The skill SHALL show how to type the global as a sync `lq` surface (returning `SyncQueryable`/`SyncMemTable`-compatible results over `@linq.ts/core/sync` `from` roots) and how a sync insert command (`insert in ${target} from ...`) maps to sync CUD verbs, without requiring the async `lq` runtime.

#### Scenario: Sync insert typed without async runtime
- **WHEN** a consumer declares the fake sync interface and runs the documented insert pattern against two `Set` roots from `core/sync`
- **THEN** typechecking passes with no `@linq.ts/lq` runtime import and execution inserts exactly the selected rows synchronously.
