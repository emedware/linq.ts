# Proposal

## Why

Async transactions (`MemTransaction`, `AStore.transaction(targets,callback)`) are promise-based: `beginTransaction()->Promise`, `commit/rollback()->Promise`. Once sync CUD exists (`add-sync-cud`), sync-only consumers still cannot scope sync writes atomically without `await`. This change adds a sync transaction instantiation over the same generic `Async` axis so staged commit/rollback swaps copies in place synchronously.

## What Changes

- Generalize `Transaction/beginTransaction/beginScopedTransaction/commit/rollback/query` and `guardScopedQuery` over `Async extends boolean`, reusing the existing staged-copy map, aliasing (`stagingFor`), validation (`txEntries`), settlement, and scoped-read guards — no duplicated staging logic.
- `SyncMemTransaction`: `stagingFor` shared with async; `execute/executeReturning` return plain values; `commit()/rollback(): void`; `query()` returns guarded `SyncQuerySource`; sync iterators throw-on-settled via the same guard.
- `SyncAStore.transactionSync(targets, callback)`: same validation/binding/settlement as `runTransaction`, with `R | Promise<R>` callback normalized per flavor (sync transaction accepts sync callbacks; async path unchanged).
- `sync.ts` re-exports the sync store/transaction surface.

## Capabilities

### New Capabilities

- `sync-transaction`: Sync staged transactions (staged view, commit swaps, rollback discards, scoped reads) over the generic `Async` parameter.

### Modified Capabilities

(none — async transaction semantics are unchanged; sync is purely additive)

## Impact

`packages/core/src/{cud,store,mem,bound-table,sync}.ts`, docs-site transactions pages, sync transaction tests. Requires `add-sync-cud`. Out of scope: async changes, LQ (`add-sync-lq`), non-memory providers.

## Anti-duplication constraint

Reviewers MUST reject any `Sync*Transaction` copy of staging/commit/guard code. Sync transactions are a generic `Async=false` instantiation: one staged-copy implementation, one guard, one validation path.
