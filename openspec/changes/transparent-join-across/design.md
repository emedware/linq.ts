# Design

## Context

`join()` is declared on `QueryableShape` (`core/src/query.ts`), forwarded by `AQueryTable` (`core/src/table.ts`, `installForwardingStubs` over `aQueryTableReadMethods`), and implemented per provider (`KnexQueryable.join`, `DirectQueryable.join`, `MemQueryable.join`). `manage-cross-source-joins` added a same-context guard to the Knex path (reject before SQL) and a standalone `joinAcrossDetailed` runner in `core/src/join-across.ts`. The mem-cud precedent shows the patch-in pattern: `import '@linq.ts/core/mem-cud'` runs `installSyncMemCud` once at import; the default bundle carries no CUD machinery (bundle-size fixtures assert marker absence).

## Goals / Non-Goals

**Goals:** Transparent cross-context `join()` with zero bundle cost unless opted in; policy layering global → store → per-join with sizes confined to the per-join box by types.

**Non-Goals:** Changing same-context native SQL emission; new pushdown strategies (inline stays in its own change); altering terminal laziness beyond deferring strategy choice.

## Decisions

1. **Resolver seam as a module-level hook, not a parameter.** `join()` cross-context path calls `resolveCrossSource(...)` — default a stub throwing "no join-across configured" naming the entry import. The join-across entry replaces it with the real runner on import (idempotent flag, `installSyncMemCud` precedent). Alternative (constructor-injected resolver) rejected: every provider constructor and test would change.
2. **Split policy vs request types.** `JoinAcrossPolicy` (`strategy`, `allowTransfer`, `limits`, `onMetrics` sink) lives at global + `AStore` slot; `JoinAcrossRequest` extends it with `mode`, `match`, `known/estimated*`. The `join()` trailing parameter takes the request type; global/store setters take the policy type. The compiler enforces your sizes-never-global rule.
3. **Store policy slot on `AStore`.** New optional field (plain object, no methods) holding `JoinAcrossPolicy`; transactions inherit the parent store's snapshot at `beginTransaction`. Alternative (separate provider config object) rejected: ownership checks already flow through `owner`/`store`, so policy rides the same identity.
4. **Knex pushdown behind the same entry.** `__joinPushdownKind`/`__fetchByScalarKeys` move from unconditional prototype methods to installed-by-entry patches (same `installForwardingStubs`-style loop or direct assignment guarded by an installed flag). Same-context joins never consult them, so removal is safe.
5. **Lazy dispatch at terminal time.** Cross-context `join()` returns a deferred `Queryable` capturing both pipelines + merged options; strategy selection (needs sizes or a bounded first read) runs on first terminal, not at composition. This preserves the deferred-execution contract (`array-deferred-execution` spec).

## Risks / Trade-offs

- **Silent behavior change for existing reject-dependents.** Tests asserting the cross-context throw break → Mitigation: keep the stub error when the entry is absent; migration note in docs-site.
- **Double-read of the small side** (size probe + transfer read) → Mitigation: reuse `knownOuterSize`/`knownInnerSize`/array lengths (no probe); only unknown-size remotes pay a bounded first read, counted against `maxOuterRows`/`maxInnerRows`.
- **Bundler keeps the entry via transitive import.** A barrel re-exporting the entry defeats tree-shaking → Mitigation: separate subpath export (`@linq.ts/core/join-across`), never re-exported from the index; bundle fixture asserts marker absence like CUD markers.

## Migration Plan

Land `manage-cross-source-joins` first (it owns the runner). Then: stub seam + types → store slot → trailing param → entry patch → Knex pushdown move → docs + bundle fixture. Rollback per step (each is additive except the guard reversal, which flips throw to dispatch only when the resolver is installed).

## Open Questions

- Entry naming: `@linq.ts/core/join-across` subpath vs `configureJoinAcross` from the index (index import would defeat tree-shaking — subpath preferred, confirm against `tsdown` config).
- `bound-table.ts` transaction-bound roots: inherit policy snapshot or live reference? (Snapshot preferred; confirm no test needs live policy mutation mid-transaction.)
