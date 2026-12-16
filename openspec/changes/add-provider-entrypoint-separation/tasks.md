# Tasks

## 1. Shared client and server entries

- [ ] 1.1 Extract generic fetch synchronization transport into core/cache-http and server handler helpers into core/cache-http-server, keeping protocol contracts in core/cache-sync. Verify HTTP behavior and reset/refusal mapping with existing transport tests and isolated imports. Document all runtime targets.
- [ ] 1.2 Add neutral shared transport/type leaves where direct providers currently own reusable HTTP utilities. Verify client runtime and declaration graphs exclude provider classes, parsers, drivers, and server types.

## 2. Current exports and compatibility

- [ ] 2.1 Add canonical Knex/cache-server exports and preserve the published Knex/cache server-only compatibility alias with deprecation guidance. Verify packed ESM/CJS/types and current published API availability, and update server examples to the canonical path.
- [ ] 2.2 Verify the current IDB cache imports no remote provider implementation, and expose any browser helper through client-only entries. Verify a generic fetch transport works with the cached store without a Knex import. Document the intentional local LINQ dependencies.

## 3. Adapter conformance

- [ ] 3.1 Integrate canonical entry mapping with planned MongoDB, PostgREST, Sheets, MySQL, writable-provider, DuckDB, and auto-sync changes. Verify their exports against the reference matrix as they land, without requiring unrelated adapter implementation to finish this change. Preserve checkable references in their tasks/specs.
- [ ] 3.2 Implement common packed-consumer boundary checks for direct-only, sync-client-only, and server-only imports. Verify ESM/CJS loading without tree shaking, NodeNext/Bundler client types without skipLibCheck, and browser bundle module exclusion. Add a negative fixture proving a server re-export fails the check.
- [ ] 3.3 Add runnable sync-client-only examples using injected fetch and no remote LINQ provider instance, including Sheets when available. Verify actual imports and transport operations in packed fixtures. Update apps/docs-site and READMEs with import paths and runtime requirements.

## 4. Final verification

- [ ] 4.1 Run build/typecheck, focused transport/consumer tests, relevant existing provider/cache regressions, and packed export checks. Verify compatibility aliases, optional entries, and declared dependency requirements.
- [ ] 4.2 Run non-mutating Biome check, pnpm check, docs-site checks/build, and openspec validate add-provider-entrypoint-separation --strict. Verify all modified planned changes validate and their entry names match the shared design.
