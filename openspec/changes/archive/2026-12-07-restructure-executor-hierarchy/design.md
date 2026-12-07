# Design

## Context

See proposal.md (Why). Current state in the working tree (uncommitted cleanup on top of `cud-collapse`):

- `cud.ts` has both `Executor<Handle>` (new, `execute`/`executeReturning`/`supportsWriteReturning`/`owner`) and `CUD<Handle> extends Executor<Handle>` (keeps only a redeclared `owner`), plus `ACud` (abstract base implementing `CUD` with `execute`/`executeReturning`/`check`/`doExecute` overloads).
- `store.ts`: `AStore<Handle> implements Executor<Handle>` with its own inlined `doExecute`/`execute`/`executeReturning`/`guard` — largely duplicating `ACud`.
- `table.ts`: `ATable.owner: Executor<Handle>`, `store: Executor<Handle>` (just widened); subclasses hold `private readonly owningStore` + optional `provenance` with `get store()` / `get owner()` pairs.
- `bound-table.ts`: `BoundTable` re-exposes `base.owner`/`base.store`, overrides `executor` with the live `ScopedTransaction`.
- Dead code: `isShadowReceiver` paths in `mem.ts`/`knex/src/index.ts`, `__knexConn` getter, composed-view owner forwarding in `from()`/`table()` factories, `*_beginScopedTransaction` receiver sniffing.

`skip_specs: true` (pure type-level restructure, no behavior change — requirements in `cud-array`, `cud-knex`, `provider-indexeddb`, `provider-google-sheets`, `direct-transactions` are unaffected).

## Goals / Non-Goals

**Goals:** one executor abstraction (`Executor` interface + `AExecutor` base), stores extend it, tables bind to it directly, transactions are executors.

**Non-Goals:** `CUD` removal (kept as alias to avoid churning every import in this change); query-shape `owner: object` on read-only sources (out of scope — only `WriteTarget.owner` narrows); version-field work in `add-versioned-cud`.

## Decisions

1. **`ACud` → `AExecutor`, implements `Executor` directly.** `CUD` stays as `interface CUD<Handle> extends Executor<Handle>` (deprecated alias, no members) so existing imports keep compiling; removal is a follow-up. Alternative (delete `CUD` now) rejected: ~30 import sites across providers/tests/docs for zero behavior gain.
2. **`AStore extends AExecutor`, drops its inlined `execute`/`executeReturning`/`guard`.** `AExecutor` owns the `doExecute` `count|rows` overload split + `check` (owner-identity + `assertWriteAllowed`); `AStore` keeps only `transaction()`/`beginTransaction` and the `supportsWriteReturning() { return true }` default override point. Alternative (keep both bases) is the status quo noise this change removes.
3. **`ATable.store: AStore<Handle>` as a public readonly constructor param; `owner: AExecutor<Handle>`.** Plain tables pass their store as both (`owner` returns the store, which is itself an executor). Removes `owningStore`/`provenance`/getters in all four tables. `IndexedDbCrudTarget`/`KnexCrudSource` legacy ctors keep their signatures but ignore/forward the owner arg.
4. **`BoundTable` keeps `base.owner`, swaps only dispatch.** `get executor()` returns the live `ScopedTransaction` (already typed as `Executor` via `Transaction extends CUD extends Executor`); `store` returns `base.store`. No cast needed after `CUD.owner` narrows to `Executor`.
5. **Delete shadow-receiver scaffolding wholesale** (`isShadowReceiver`, `__knexConn`, receiver-owner forwarding in `from`/`table`, `ownerOverride` staying only as the transaction's stored parent owner). Verified dead: only `store.from`/`table(...)` construct tables, always with the store as receiver.
6. **`WriteTarget.owner: Executor<Handle>`, `QueryShape.owner` stays `object`.** Read-only sources keep the opaque token; only write targets narrow. `guardScopedQuery`/`MemQuerySource.from(source, owner)` accept the executor (it is an object).

## Risks / Trade-offs

- [Risk] Cross-package `dist` staleness: providers typecheck against `packages/core/dist`, so a src-only rename breaks them until `core` rebuilds → Mitigation: task order builds core first, then typechecks dependents.
- [Risk] Legacy test ctors (`new MemCrudSource(rows, owner)`, `new IndexedDbCrudTarget(config, name, ops, owner)`) pass foreign owners → Mitigation: keep params, type as the store class; foreign-owner test casts to the store type.
- [Risk] LQ `StubTable.owner` must satisfy `Executor` → Mitigation: assign `stubStore as Executor<unknown>` in ctor (validation-only, never executes).

## Migration Plan

Single breaking change with the `cud-collapse` migration notes: `ACud` → `AExecutor`, `CUD` import still works (alias). Rollback: revert the change dir + working tree (no data migration).
