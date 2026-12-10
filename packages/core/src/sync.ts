// Sync-only entry: thin table shells with a patchable write edge.
//
// `from(Array/Set)` returns a live thin `SyncMemTableShell` (table-always
// surface); any other non-string iterable returns a read-only
// `DirectQueryable` view. `doExecute` throws until a memory write feature
// plugin (narrow `mem-insert`/`mem-update`/`mem-delete`/`mem-merge` or the
// full `@linq.ts/core/mem` umbrella) installs handlers — reads work,
// writes fail loudly. Terminals run synchronously.

import type { MemHandle, SyncMemTableShell } from './mem-sync'
import { SyncMemStore } from './mem-sync'
import type { IterableRoot, SyncQueryable } from './query'
import { assertReadableQueryable } from './write-only-common'

export type { SyncMemTable, SyncMemTableShell } from './mem-sync'
export { SyncMemStore } from './mem-sync'
export type { SyncQueryable } from './query'
export { isTable } from './table-brand'
export type { WriteCommandOptions } from './write-only-common'
export { assertReadableQueryable, isWriteOnlyQueryable } from './write-only-common'
export { SyncWriteOnlyQueryable } from './write-only-sync'

/** Shared sync store shell (shells always; real CUD tables after a write plugin). */
export const syncStore = SyncMemStore.instance

/** Sync root: Array/Set yield a thin table shell, other iterables a read-only view. Queryables pass through (no double-wrap). */
export function from<Entry>(
	source: MemHandle<Entry> | Iterable<Entry> | SyncQueryable<Entry>
): SyncMemTableShell<Entry>
export function from<Entry>(source: Iterable<Entry> | SyncQueryable<Entry>): SyncQueryable<Entry>
export function from<Entry>(
	source: Iterable<Entry> | IterableRoot<Entry> | SyncQueryable<Entry>
): SyncMemTableShell<Entry> | SyncQueryable<Entry> {
	assertReadableQueryable(source, 'from')
	if (isQueryableLike(source)) return source as SyncQueryable<Entry>
	return SyncMemStore.instance.from(source as Iterable<Entry>) as SyncMemTableShell<Entry>
}

/** Queryable probe: where + select + toArray (structural, no instanceof). */
function isQueryableLike(source: unknown): boolean {
	return (
		source !== null &&
		typeof source === 'object' &&
		typeof (source as { where?: unknown }).where === 'function' &&
		typeof (source as { select?: unknown }).select === 'function' &&
		typeof (source as { toArray?: unknown }).toArray === 'function'
	)
}
