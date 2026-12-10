# lq-build-skill Specification

## Purpose

Agent skill documenting how to wire the `lq` build plugin per bundler and how to declare a global `lq` instead of importing `@linq.ts/lq`, including the fake-sync interface pattern over `@linq.ts/core/sync`.

## Requirements

### Requirement: Bundler wiring documentation

The skill SHALL document where/how to add `lqPlugin` for the supported bundlers (vite via `unplugin`, rollup, esbuild), covering `validate-only` (default) vs `compile` (opt-in) modes, the `tag` option for custom/global tag names, and that validation failures carry the same clause-index diagnostics as the runtime tag. It SHALL state that every language-valid template compiles and compile mode never preserves a recognized template as runtime fallback.

#### Scenario: Agent wires the plugin from the skill alone
- **WHEN** an agent with only the skill and a fresh bundler project follows its steps
- **THEN** `validate-only` fails the build on an invalid template naming clause and range variable, and `compile` emits method calls for every language-valid template without leaving a runtime tag; a language-invalid template fails with the shared diagnostic.

### Requirement: Global `lq` declaration instead of import

The skill SHALL explain how to declare `lq` as a global (compile-only `declare global` typing without a runtime value; an explicit runtime tag only for validate-only/runtime use), so sources can reference the tag while compiled output contains no tag call or import from the runtime `@linq.ts/lq` entry, and SHALL note the import-boundary consequence (runtime entry stays parser-free when fully compiled).

#### Scenario: No runtime import in compiled output
- **WHEN** a project declares the global per the skill and compiles all templates
- **THEN** sources contain no `from '@linq.ts/lq'` import and the bundle contains no parser/desugar code.

#### Scenario: Compile-only consumer has no fallback setup
- **WHEN** an agent follows the compile-only instructions for a former compiler-gap shape
- **THEN** the example builds and runs without assigning globalThis.lq or shipping the runtime parser.

### Requirement: Fake sync interface over core/sync

The skill SHALL show how to type the global as a sync `lq` surface (returning `SyncQueryable`/`SyncMemTable`-compatible results over `@linq.ts/core/sync` `from` roots) and how a sync insert command (`insert in ${target} from ...`) maps to sync CUD verbs, without requiring the async `lq` runtime.

#### Scenario: Sync insert typed without async runtime
- **WHEN** a consumer declares the fake sync interface and runs the documented insert pattern against two `Set` roots from `core/sync`
- **THEN** typechecking passes with no `@linq.ts/lq` runtime import and execution inserts exactly the selected rows synchronously.
