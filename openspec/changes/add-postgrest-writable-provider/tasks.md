# Tasks

## 0. Entry-point separation

- [ ] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Writable roots and write compilation

- [ ] 1.1 Add `PostgrestTable extends ATable` + `store()` root and `doExecute` skeleton (owner checks, `assertWriteAllowed`, declared-keys requirement, caller-doc cloning), leaving `from()` read-only. Verify type/ownership tests: derived roots verb-free, cross-context targets reject before I/O, unkeyed writes reject naming the key declaration.
- [ ] 1.2 Implement write-request compilation: bulk/single insert, key-filtered patch update, key-filtered delete, upsert via `resolution=merge-duplicates` + `on_conflict`, reusing read filter grammar/escaping/URL encoding and fresh-header transport. Verify stubbed-fetch tests asserting exact method/path/headers/body per command incl. whole-table guard rejections with zero fetches.

## 2. Returning, counts, and transaction limits

- [ ] 2.1 Implement representation-based returning/counts (insert/update/upsert post-image; delete pre-image via key-filtered pre-read, documented non-atomic) with explicit rejection where representation/count cannot be proven. Verify stubbed-fetch tests for returning snapshots, count derivation, and denied-representation errors.
- [ ] 2.2 Implement `deleteFrom`/`mergeFrom` single-request mappings with explicit pre-I/O rejection for unmappable predicates/sources, and `beginTransaction`/`beginScopedTransaction` explicit rejection naming per-request atomicity. Verify tests: supported shapes issue one request, unsupported shapes and transaction begins send zero requests.
- [ ] 2.3 Extend request-plan inspection with write intent (still credential-free) and typed write error propagation (status/code preserved, cancellation, no auto-retry). Verify tests: auth/500 failures propagate without fabricated counts, abort stops execution, inspection shows write plan without secrets.

## 3. Live fixture, entry, and docs

- [ ] 3.1 Add live PostgREST fixture coverage (pinned version, writable roles/RLS, low page caps) for round-trips, bulk atomic failure, upsert, returning, and auth failures, reusing the read-provider fixture. Verify live suite passes when fixture env is set and reports pending otherwise.
- [ ] 3.2 Update package README + docs-site PostgREST pages/nav/`search.ts` (writable roots, key declarations, per-request atomicity + transaction rejection, capability matrix). Verify `pnpm check:docs` and documented examples compile.

## 4. Final integration verification

- [ ] 4.1 Run `pnpm build`, `pnpm typecheck`, focused postgrest tests plus full `pnpm test`, non-mutating `npx biome check .`, `pnpm check`; verify every new spec scenario and read-provider regressions, recording env-dependent live checks.
- [ ] 4.2 Run `openspec validate add-postgrest-writable-provider --strict`; reconcile artifacts with implementation before marking complete.

## Workflow follow-up

- `add-postgrest-cache-adapter` provides atomic multi-operation batches via server RPC; do not add transaction emulation here.
- Archive after project review requirements are satisfied.

## Entry-point conformance (add-provider-entrypoint-separation)

- [ ] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
