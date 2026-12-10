# Tasks

## 1. Collection guidance and executable sources

- [x] 1.1 Add complete sync filter/project quickstart source with fixed input/output and no optional plugin or lq dependency; verify isolated execution returns a plain array and wire the same source into the collection quickstart snippet.
- [x] 1.2 Add deduplication, join and grouping recipes with narrow feature imports and fixed expected output, including a native deduplication equivalent; verify each in an isolated process and render them on /collections/cookbook.
- [x] 1.3 Add reconciliation, flattening and deterministic paging recipes, including mutation labels and a native flattening equivalent; verify exact outputs/source mutation expectations and render them in the cookbook.
- [x] 1.4 Add /collections/semantics covering laziness, repeated enumeration, generators, equality, ordering, sync/async and mutation; verify the illustrative examples execute with documented outcomes and link to shared operator references.
- [x] 1.5 Add /collections/imports with base/narrow/full-memory, sync/sync-read, async and runtime/compiled lq choices; produce reproducible fluent and compiled bundle reports with versioned build conditions and raw/minified/gzip sizes, verifying documented commands reproduce the report.

## 2. Data-store guidance

- [x] 2.1 Add /data-stores/quickstart with a complete local Knex/SQLite walkthrough for binding, report inspection and commit/rollback; verify deterministic execution and resource cleanup, reusing the parity CLI source if already available.
- [x] 2.2 Add /data-stores/execution documenting provider translation/client work, unsupported expressions, streaming, transaction boundaries and actual ORM capabilities; verify claims against existing provider tests/specs and executable inspection examples.
- [x] 2.3 Correct touched installation snippets and root/package README guidance to distinguish public core/lq from private local-tarball providers; verify every recommended setup command in its labeled environment and preserve current publication visibility.

## 3. Two paths in one site

- [x] 3.1 Add /collections and /data-stores landing pages and equal primary home links with the new positioning; verify both lead to complete first examples and lq remains optional.
- [x] 3.2 Update layout groups, search index and /install and /quickstart hubs to expose both paths and shared /core references; verify internal links/search results resolve and all existing guide URLs remain reachable.
- [x] 3.3 Add focused browser smoke coverage of both homepage-to-example journeys and review mobile/keyboard access; verify rendered snippets, headings and navigation in the production docs build without browser-API SSR regressions.

## 4. Shipped consumer skills

- [x] 4.1 Author core collection-recipes skill and packaged references with valid metadata, sync-first selection, narrow imports and example verification; verify its representative task from a clean installed package using only documented resources.
- [x] 4.2 Author core data-store-queries skill and packaged references covering availability, binding, inspection, writes and transactions, with optional package-qualified lq-build discovery; verify its SQLite example and every referenced local resource.
- [x] 4.3 Add a core packaging allow-list that includes existing required dist/README/license assets and the skills, plus README/manual discovery guidance; inspect a fresh tarball and verify exports, skill metadata and resources survive installation without repository paths.

## 5. Documentation checks and release integration

- [x] 5.1 Add check:docs to verify executable snippets or exact drift checks, expected outputs, route/search links and packaged skill references; verify deliberate example/resource/link failures produce specific nonzero errors.
- [x] 5.2 Moved to `add-packed-consumer-release-checks` (new task 3.3): clean-tarball command provided here as the standalone path; integration with the packed-consumer fixture and verify:release belongs to that change.

## 6. Final integration verification

- [x] 6.1 Run check:docs, clean packed skill/example checks, pnpm test, pnpm typecheck and pnpm check; verify examples use advertised exports and no publication or feature-isolation regressions occur.
- [x] 6.2 Run npx biome check . and the docs-site check/build commands, regenerate highlighting, and rerun browser journeys; verify the production site renders both paths correctly.
- [x] 6.3 Review and update apps/docs-site and root/package READMEs for all delivered behavior, skills, commands and measured claims; verify no stale private-provider installation instructions or broken dogfood links remain in touched guidance.

