/**
 * Retired module (see `mem-sync.ts` and the narrow `mem-insert` /
 * `mem-update` / `mem-delete` / `mem-merge` plugins or the full `mem`
 * umbrella): the thin shell already carries the verb surface and `doExecute`
 * dispatches through installed handlers. Kept so back-compat imports stop
 * cleanly; the public `mem-cud` subpath is removed (task 4.1 done).
 *
 * @deprecated Import narrow write plugins or `@linq.ts/core/mem` instead.
 */
import type { WriteCommand } from './cud'
import { memWriteSync, missingWriteFeatureError } from './mem-features'
import { runDirectInsert as runDirectInsertImpl } from './mem-insert-impl'
import type { MemHandle, SyncMemStoreShell, SyncMemTableShell } from './mem-sync'

export type { MemHandle, SyncMemStoreShell } from './mem-sync'
export { SyncMemStore } from './mem-sync'
export type { SyncQueryable } from './query'
export type { WriteCommandOptions } from './write-only-common'
export { SyncWriteOnlyQueryable, writeOptionsSync } from './write-only-sync'

/** `SyncMemStore` CUD shell as seen from the write edge (patched instance type). */
export type SyncMemStorePatched = SyncMemStoreShell

// Shared mutation helpers live in the neutral `mem-mutate-common` leaf.
// Narrow write/transaction feature installers (`mem-insert`, `mem-update`,
// `mem-delete`, `mem-merge`, `mem-transaction` — or the full `mem` umbrella)
// enable the verbs whose handlers they register. This module keeps the
// historically shared sync dispatch (`runDirect`/`runDirectSync`,
// insert-only `runDirectInsert`) plus the shared planner/applier/helper
// re-exports for provider/test code still importing them from here.
import './mem-insert'
import './mem-update'
import './mem-delete'
import './mem-merge'

export {
	applyArrayDeleteFrom,
	applyArrayMerge,
	applySetDeleteFrom,
	applySetMerge,
	assertScalarInsertable,
	assertSingle,
	materializeMergeSourceSync,
	planDeleteFrom,
	planMerge,
	resolvePatch,
} from './mem-mutate-common'
/** Insert-only dispatch: no merge/deleteFrom planner in the closure. */
export function runDirectInsert<Target extends object>(
	target: MemHandle<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'insert' }>
): readonly Target[] {
	return runDirectInsertImpl(target, command)
}

/** Sync dispatch to the array or Set runner based on the backing collection. */
export function runDirect<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): readonly Target[] {
	const handler = memWriteSync(command.kind) as unknown as
		| ((target: MemHandle<Target>, command: WriteCommand<Target, Source>) => readonly Target[])
		| undefined
	if (handler === undefined) throw missingWriteFeatureError(`sync ${command.kind}`, command.kind)
	return handler(target, command)
}
/**
 * Sync dispatch over the same runners as async (no duplicated matching,
 * patch, clone, plan, or guard logic): `mergeFrom`/`deleteFrom` use the
 * sync materialization edge; all other commands already run synchronously.
 */
export function runDirectSync<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): readonly Target[] {
	return runDirect(target, command)
}

/**
 * Retired writable table (see `SyncMemTableShell` in `mem-sync.ts`): the
 * thin shell already carries the full CUD verb surface, so no separate class
 * is needed. Kept as a deprecated alias for the transition; resolve the
 * public name from the normal sync API instead of this module.
 *
 * @deprecated Import `SyncMemTable` from `@linq.ts/core/sync` (type-only).
 */
export type SyncMemTable<Entry> = SyncMemTableShell<Entry>

/**
 * Retired wiring (no-op): table shells handle `doExecute` dispatch through
 * installed write handlers, so no prototype patching is needed. Kept so
 * back-compat imports stop cleanly while the public `mem-cud` subpath
 * still exists; it will be removed with the subpath.
 *
 * @deprecated Import narrow write plugins or `@linq.ts/core/mem` instead.
 */
export function installSyncMemCud(): void {}
