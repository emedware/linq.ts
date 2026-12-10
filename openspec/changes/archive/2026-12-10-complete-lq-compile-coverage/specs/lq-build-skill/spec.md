# Spec Delta

## MODIFIED Requirements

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


