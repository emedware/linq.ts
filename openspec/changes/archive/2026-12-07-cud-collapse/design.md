# Design

## Context

See proposal.md (Why). Current state: `ACud.execute/executeReturning` + polymorphic `doExecute(target, command, 'count'|'rows')`; `directCrud(provider)` builds an `overProto` Proxy view adding `DirectWrites`, `table()`/`store()` overrides, and `transaction()`; targets carry a `WRITE_TARGET_BINDING` so LQ can dispatch through the live transaction. Providers (`MemCrudProvider`, `KnexCrudProvider`, `IndexedDbProvider`, `GoogleSheetsProvider`) each re-implement `from`/`table`/`store`, owner plumbing, and shadow-receiver settlement paths. Consumers compose in userland (`directCrud(MemCrudProvider.instance)`), and `MemCrudSource`-style roots inherit query behavior while writes route through the executor.

## Goals / Non-Goals

**Goals:**
- Tables are concrete `ATable` subclasses with verbs as class members; stores are concrete `AStore` subclasses (`mem`, knex, idb, sheets). No read-only roots remain.
- One generic execution path per store; no Proxy, no `overProto`, no binding token, no dynamic members.
- `transaction(targets, callback)` on the store; LQ dispatches through the table's owning store.
- `WriteOnlyQuerySource` unchanged except: run-time-only exclusion, no static read/write type split.

**Non-Goals:**
- Changing CUD command semantics (match/patch cardinality, merge rules, returning modes) — behavior preserved, plumbing replaced.
- Generic id generation, cachedProvider, graphql provider (tracked in TODO.md, out of scope).
- Renaming `Queryable` (TODO proposes `QuerySource` → `Queryable` rename; deferred until after the butchering per TODO).

## Decisions

- **`AStore` owns `execute`/`executeReturning`/`transaction`; `ATable` owns verbs. Providers implement `abstract beginTransaction()` + dialect `doExecute` only.** The callback-style `transaction(targets, callback)` (validation of store-created tables, bound-root rejection, single scoped-transaction binding, commit/rollback settlement) is implemented once on `AStore` over the provider's `beginTransaction`. Alternative: keep verbs as a mixin applied per provider. Rejected: mixin reintroduces the dynamic-member problem per provider; a shared `ATable` base gives one verbs implementation over `this.ownerStore`.
- **Single generic `doExecute` (no `'count'|'rows'` overload dispatch).** Each store implements one path returning rows (or an internal result); `execute` derives the count. Alternative: keep overloads. Rejected: TODO explicitly bans polymorphic `doExecute`; the two modes differ only in shaping.
- **Concrete transaction-bound tables, not Proxy read-through.** `transaction()` validates named store-created tables (bound roots rejected — no nesting), opens one scoped transaction, and returns `ATable` instances bound to it (reads via scoped `query()`, writes via the live transaction). Settlement guard stays (concrete wrapper, not `guardScopedQuery` Proxy — e.g. a settled flag checked in `ATable` terminals or a thin non-Proxy delegating subclass). A bound root carries a marker (e.g. overridden identity/flag, not its type) so `transaction()` validation can distinguish it from a store-created table despite the shared `ATable` base.
- **LQ dispatch via table → store, not binding probe.** `getWriteBinding/requireWriteBinding` removed; LQ requires an `ATable` (or subclass) and calls `table.store.execute(...)`. Foreign/derived targets fail the `instanceof`/shape check with the existing explicit errors.
- **Terminology applied to public names**: `MemCrudProvider` → `mem` store object (class e.g. `MemStore`), `MemCrudSource` → `MemTable`, knex/idb/sheets equivalents (`KnexStore`/`KnexTable`, ...). `IndexedDbQueryProvider` alias and `DirectProvider/DirectTable/DirectStore/WithDirectTransaction` types removed.
- **Read-only roots removed; write-only stays run-time-only.** No `ReadonlyQuerySource`/read-only type split; verb misuse and write-only-as-source misuse both throw at run time. Alternative: keep a static read-only type. Rejected: user directive — nothing write-only for now, run-time errors only.
- **`./` exports `mem` + `from`; `./sync` is sync-only `from`; `./provide` unchanged; `./direct` removed.** `./direct` removal is a publish-fence change (`scripts/check-publish-fence.mjs` + package exports). Alternative: keep `./direct` as a deprecated re-export. Rejected: purpose is no-more-Proxy; a shim preserves the surface to be deleted.
- **Docs terminology sweep in the same change** (docs-site CUD/provider pages), code renames land with the collapse.

## Risks / Trade-offs

- [Risk] LQ + `write-only.ts` depend on the binding probe → Mitigation: migrate LQ lowering first in the task order; keep error messages identical so LQ tests only change imports.
- [Risk] Knex shadow-receiver/`__knexConn` paths and mem owner-shim logic are subtle → Mitigation: move that logic into `AStore.beginScopedTransaction` validation once (receiver is always the real source now); port knex/idb/sheets transaction tests unchanged before deleting old paths.
- [Risk] Public breaking change (removals + renames) → Mitigation: single breaking change with migration notes in docs (`directCrud(x).from()` → `x.from()`; `MemCrudProvider.instance` → `mem`); `skip_specs` is NOT set — spec deltas cover the surface.
- [Risk] `./sync` QueryableSync creation duplicates mem root logic → Mitigation: `ATable` split so the sync entry reuses the same table class over a sync runner.

## Migration Plan

1. Land `AStore`/`ATable` + mem source/table with native verbs alongside the old path; port mem + LQ-mem tests.
2. Port knex/idb/sheets sources/tables; port their tests + docs.
3. Delete `direct-crud.ts`, `overProto` (if orphaned), binding helpers, `./direct` export; run `pnpm test`, `npx biome check .`, publish-fence check; update docs-site.
4. Rollback: revert the change (single collapse, no phased rollout — specs are rewritten, not additive).

## Open Questions

- None that change the approach. Naming details (`Queryable` vs `QuerySource` rename, `mem` singleton shape) are settled during implementation per TODO ("after it gets butchered").
