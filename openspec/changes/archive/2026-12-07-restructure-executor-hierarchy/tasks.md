# Tasks

## 1. Core executor base

- [x] 1.1 Rename `ACud` to `AExecutor` in `packages/core/src/cud.ts` (implements `Executor`, keeps `execute`/`executeReturning`/`check`/`doExecute`/`supportsWriteReturning`), keep `CUD` as a memberless deprecated alias, and verify `npx tsc --noEmit -p packages/core/tsconfig.json` passes
- [x] 1.2 Make `AStore extends AExecutor` in `packages/core/src/store.ts`, deleting its inlined `doExecute`/`execute`/`executeReturning`/`guard` duplicates, and verify core typecheck passes

## 2. Table binding collapse

- [x] 2.1 Retype `ATable` (`store: AStore<Handle>` public readonly ctor param, `owner: AExecutor<Handle>`) in `packages/core/src/table.ts`, remove `provenance`/`owningStore`/getters in `MemTable`/`KnexTable`/`IndexedDbTable`/`SheetsTable`, simplify `BoundTable`, and verify core typecheck + `npx biome check` on touched files pass
- [x] 2.2 Delete shadow-receiver scaffolding (`isShadowReceiver`, `__knexConn`, receiver-owner forwarding in `from`/`table`, scoped-transaction receiver sniffing) and verify core typecheck passes
- [x] 2.3 Update legacy ctors (`MemCrudSource`, `KnexCrudSource`, `IndexedDbCrudTarget`), LQ `StubTable`, `WriteTarget.owner` type, and public barrel exports (`Executor`, `AExecutor`), and verify core typecheck passes

## 3. Provider + consumer alignment

- [x] 3.1 Rebuild core (`npx tsdown -p packages/core`) so downstream `dist` exposes `Executor`, then typecheck knex/idb/sheets/lq (`npx tsc --noEmit` per package) and fix fallout, verifying all four pass
- [x] 3.2 Fix remaining call sites (knex `doExecute`/`execute` `ATable→WriteTarget` params, sheets/idb `owner` getters, `IndexedDbCrudTarget` super call, mem-crud foreign-owner cast) and verify provider typechecks pass

## 4. Integration verification

- [x] 4.1 Run core suite (`npx mocha --project @linq.ts/core`, 487 passing) and biome check on all touched files, verifying zero errors
- [x] 4.2 Run knex/idb/lq/sheets test suites and `pnpm check` gates (`check:imports`, `check:publish`), verifying everything passes
