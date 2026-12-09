# Handoff — compress / de-duplicate / slim-sync-bundle

## 1. History (this session, in order)

**a) `mem-linq.ts` switch → lambda dictionary**
- `DirectQueryable.execute()` 15-case `switch (op.kind)` → `arrayOpHandlers` dict.
- Then inlined all `*Stage` generator helpers **into** the dict as `*where/*skip/...` methods.
- `execute()` now destructures `{ kind, ...payload }` + dispatches.
- `first()/single()/last()` call `arrayOpHandlers.where(...)` directly.
- Types: `ArrayOpHandler<Entry, Kind>` = `(upstream, Omit<Extract<...>> ) => Iterable`.

**b) `1 → 6` switch compressions** (same pattern everywhere):
1. `knex/src/index.ts:runKnexCommand` → `knexCommandHandlers` (6× one-line delegations).
2. `idb/src/cud.ts:runIdbCommand` → `idbCommandHandlers` + hoisted `runIdbUpsert` / `runIdbDeleteFrom` helpers. Note: `deleteFrom` version now passes `result` through instead of hardcoding `'rows'`.
3. `core/src/mem-sync.ts:runArrayDirectSync` + `runSetDirectSync` → `arrayDirectHandlers` / `setDirectHandlers` (Set variant threads `scan` closure as extra arg).
4. `idb/source.ts` + `sheets/source.ts:executePipeline` (~20 cases each) → shared `pipelineHandlers` + `applyPipelineOps(rows, ops, shouldApplyWhere?)` + `setHandlers`/`setByHandlers` sub-dicts for `set`/`setBy`. Only behavioral delta: idb `leadingWheres` residual via `shouldApplyWhere` predicate.
5. `idb/src/eval.ts:evalDbValue` (30+ cases) → `dbOperatorImpls: Record<string, (vals)=>unknown>`.
6. `knex/src/engine.ts:rebuildOperator` → `operatorRebuilders` + curried `binaryRebuilder(op)`.
- Handler typing lesson: per-kind `Extract<>` mapped types fight inference at dispatch; settled on `Record<Kind, (...args:any...)>` — still exhaustive over `Kind`, bodies narrow internally.

**c) `zip` saga** (reverted)

**d) `idFct` mixin (in `core/src/utils.ts`)**
- Reworked to delegate-preserving form: `idFct(parent, methods, getDelegate, adapt?)` → methods keep `Pick<Adapted, Method>` signatures, not `any`.
- Applied to `SyncMemTable` (10 extras) + `MemTable` (9 extras, `adapt: result as unknown` for sync→async view).
- Each table keeps own members on `*Base` + public `delegate` getter (protected `queryable()` can't cross the mixin boundary).
- Centralized in `core/src/query.ts`: `syncExtrasMethods`, `SyncMemTableExtras`, `MemTableExtras` (hand-written, not inferred — inferred mapped type broke `interface extends` identity on `selectMany`).
- Open question left: `idFct` only pays off at 3+ consumers; plain inheritance (`MemoryExtrasTable` base) would be leaner runtime. See §3.

**e) `write-only.ts` stub collapse (~100 methods → prototype loop)**
- Each stub is now `declare name: Iface['name']` (erased, zero bytes). Critical: plain `name!: ...` emits `defineProperty` field initializers under `useDefineForClassFields` which **shadow** the prototype stubs with `undefined` (caused 36 test failures; `declare` fixed it).
- `asyncStubs` (53) / `syncStubs` (async minus `selectMany` + 9 sync extras) + `installUnsupportedStubs(proto, names)` — one call per class. `then`/iterators/`count`/`toArray` keep real bodies.
- Tests enumerate every stub (`write-only.test.ts:197`, `sync-cud.test.ts`) — all passing.

**f) Pipeline sharing → `core/src/pipeline.ts` (new)**
- `PipelineOp`, `PipelineHandler`, `applyPipelineOrders`, `setHandlers`/`setByHandlers`, `pipelineHandlers`. Exported via `provide.ts`.
- idb/sheets keep only thin typed `applyPipelineOps` wrappers.

**g) Bundle-leak fix (the big win)**
- Symptom: `fixtures/lq-sync` reported `ASYNC MARKER PRESENT: joinPending/WriteOnlyQueryable` + bundle grew to 78k/39k.
- Root causes found by bisect:
  1. `mem-linq.ts` + `mem.ts` imported `assertReadableQueryable` from `./write-only` (async module) → repointed to `./write-only-common`.
  2. `emit-sync.ts` imported 6 helpers from `./emit` (which instantiates async `WriteOnlyQueryable`) → moved to new `lq/src/emit-common.ts` (sync-safe only), `emit.ts` re-exports them.
  3. `emit-sync`/`emit-common` imported `@linq.ts/core` full barrel → pointed at `@linq.ts/core/sync`; widened `sync.ts` entry to re-export `SyncWriteOnlyQueryable`, `writeOptionsSync`, `assertReadableQueryable`, `isWriteOnlyQueryable`, `isTable`, `WriteCommandOptions`.
- Split `write-only.ts` → `write-only-common.ts` (guards/traps/installer) + `write-only.ts` (async) + `write-only-sync.ts` (sync).
- Result: `bundle.js` **72547 B** (gzip 18576), `bundle.min.js` **30389 B** (gzip 8130) — both under ceilings AND below original diet baseline, zero markers, fixture tests 5/5.
- Validation: `tsc` clean, `biome` clean, core 168 / idb 27 / knex 122 / sheets 37 / lq 129 passing. Note: cross-package tests need a core `dist` rebuild first (stale-dist false failures seen twice).

## 2. Remaining lambda-dictionary / repetitive-member hacks — status 2026-12-09

- **DONE `AQueryTable`** (`core/table.ts`): 56 hand-written `return this.source().x(...)`
  one-liners → property-style `declare x: (...) => ...;` (erased, zero bytes)
  + `aQueryTableReadMethods` list + `installForwardingStubs(AQueryTable.prototype, …)`
  (new helper in `core/utils.ts`; same shape as `installUnsupportedStubs` but
  delegates instead of throwing). `source()` widened protected→public so the
  module-level installer can reach it. `abstract` was tried first — rejected:
  it pushes implementation burden onto all 8 subclasses
  (`BoundTable`/`MemTableBase`/idb/knex/sheets tables/`StubTable`).
  `KnexTable`'s 3 `override join/groupJoin/selectMany` methods became
  property-style arrows (TS2425: methods can't override property declares).
  Bundle: `bundle.js` 72547→71689, `bundle.min.js` 30389→28557 (gzip 8128→7833).
  Suites: core 168 / lq 129 / idb 27 / knex 122 / sheets 37, fixture 5/5.
- **`isShapeOp`** (`idb/ops.ts`, `sheets/ops.ts`): fallthrough switch → `Set.has`. Trivial.
- **`DbOperator.getResultType`** (`core/lx-types.ts`): grouped fallthroughs returning type literals → `Record<op, DbType['kind']>` + keep dynamic cases (`+`, `??`, `?:`) as small lambdas.
- **`toDbValue`** (`core/nodes.ts`): recursive, structurally different per case — **leave as switch** (dict adds indirection, no compression).
- **`keyrange.ts` leaf switch**: mutates shared `lower`/`upper` closure — convertible but reads worse; skip unless bundling demands it.
- **`decode.ts` columnType switch**: 3 branches, too small to matter.
- **`KnexTable` join/groupJoin/selectMany overrides**: genuine signature widening (table-name strings) — leave handwritten.
- **`idFct` itself**: consider deleting in favor of one abstract `MemoryExtrasTable extends AQueryTable` holding the 10 methods once (`this.source().append(...)` etc.). Both tables extend it; `MemTable`'s async view is type-only (runtime object is already the sync pipeline). Deletes: `idFct`, both method arrays, both `delegate` getters, both `Mixed` consts. Keep the `*Extras` types (free, documentary).

## 3. Other splits that might help (bundle-size)

- ~~**CUD split off the sync edge** (`mem-sync.ts` planners/appliers/handler dicts/`run*Direct*`/`SyncMemTable`/verb wiring → `mem-cud.ts`; slim `mem-sync.ts` to leaf helpers + readable `from`; sync `from` yields `DirectQueryable` views; `mem-cud` side-effect import restores writes; fixture `lq` plugin auto-splices the opt-in for write templates)~~ **DONE (sync-read-entry, 2026-12-09):** read-only default `bundle.js` **39721 B** (gzip 10732), `bundle.min.js` **15706 B** (gzip 4595), down from 74214 / 18097 (33012 / 8403 min); `+mem-cud` variant keeps the full-sync numbers (`bundle-cud.js` 72824 / 18940, `bundle-cud.min.js` 28980 / 8015). Core 168 / lq 131 / idb 27 / knex 122 / sheets 37, fixture 6/6.
- **`mem-linq.ts`: split `DirectQueryable` vs `MemQueryable`.** Biggest structural pin left: both classes live in one module, so the sync chunk retains the whole async `MemQueryable` class (42 hits in fixture bundle — currently dead-but-present; terser can't drop it because `range/repeat/empty` reference it and `export *` barrels keep them reachable). Split into `direct-queryable.ts` + `mem-queryable.ts`.
- **`mem.ts`: split `MemTable`/`MemStore`/`MemTransaction` vs sync re-exports.** `export const mem = MemStore.instance` is a top-level side effect pinning `mem.ts` whenever the module loads. Either `/*#__PURE__*/` it or move the singleton into its own module.
- **`table.ts` / `store.ts` / `cud.ts`**: `AStore`/`BoundTable`/`Transaction` are async-flavored but imported by sync graph via types only today — verify no value import creeps in (would re-pin).
- **`query.ts`**: already leaf (types + pure fns). Keep it that way — never add runtime classes here.
- **`pipeline.ts`**: fine as-is (pure table, no side effects).
- **lq `desugar.ts`/`parser.ts`**: compile-time only, never bundled — no action, just don't import them from runtime paths (`emit*` are clean now; keep it that way).

## 4. Strings (yours to handle — pointers only)

- Biggest remaining raw bytes in sync bundle are error-message strings: `assertReadableQueryable` message (~300 chars, inlined at every call site ~15×?), `throwWriteOnlyUnsupported` templates, `partialToDbValue`/`snapshotToDbValue` diagnostics, `normalizeWriteOptions` messages.
- `compareBy`/`stableKey` fine. `syncExtrasMethods` + stub name lists are ~1KB total and load-bearing (they ARE the error args) — don't touch.
- `report-sizes.mjs` ceilings have ~10% headroom now; if strings get deduped, lower them and record in `fixtures/lq-sync/README.md` (currently still cites old numbers).

## 5. Other wins visible

- `compareValues2` (idb) vs `compare2` (sheets) vs `compareValues` (keyrange): three identical ~6-line comparators — share one from core (probably `query.ts` or `pipeline.ts`).
- `normalizeWriteOptions` duplicated validation shape in `writeOptions`/`writeOptionsSync` — already shared; nothing to do.
- `applyPipelineOrders` duplicated `thenBy` cast shape — already shared.
- `docs-site` snippet tests (`snippets.gen.ts`) embed stale code samples mentioning removed APIs — `pnpm check` passes now but samples rot fast; consider generating them from tests.
- `DIST` hygiene: fixture `vendor/*.tgz` + `package-lock.json` are build artifacts that keep getting dirty (`git status` noise) — consider gitignoring `vendor/` + lockfile and regenerating in CI via `refresh.sh`.
