# Design

## Context

See `add-sync-cud` design for the generic `Async` axis. Async transactions stage copies per handle (`MemTransaction.staged`), alias live handles (`stagingFor`), validate named targets (`txEntries`), guard scoped reads (`guardScopedQuery` with async/sync iterator checks), and settle via promise `commit/rollback`. `runTransaction` binds `BoundTable`s and settles automatically. All of this is effect-free except commit/rollback timing and callback awaiting.

## Goals / Non-Goals

Goals: generic `Transaction<Handle, Async>`, sync transaction class, sync `transaction()` helper, sync iterator guards — one staging implementation. Non-goals: async changes, LQ, non-memory providers.

## Decisions

### Generic transaction, shared staging map

`MemTransaction` internals (`staged`, `stagingFor`, `commit` swap, `rollback` clear) are already synchronous except for their `Promise` wrappers; parameterize the class so `Async=false` exposes `void` commit/rollback and plain `execute/query` while sharing every line of staging logic. `guardScopedQuery` already handles `Symbol.iterator`; keep one guard covering both iterator flavors.

### Sync transaction helper mirrors runTransaction

One `runTransaction` implementation parameterized by callback flavor: sync callbacks run to completion or throw (no `await` needed); async path unchanged. Validation, binding, `AggregateError` on rollback failure, and bound-root lifetime stay shared. `BoundTable` gains the `Async` parameter but keeps single dispatch (`get executor()` returns the live scoped transaction).

## Risks / Trade-offs

- Sync callbacks that return promises are user error — document that sync `transaction()` does not await; a returned promise is treated as a value and committed.
- Nested sync transactions reject like async (bound roots are not targets).

## Migration Plan

Additive, requires `add-sync-cud`. Docs-site transaction pages gain sync examples.
