// Sync-only entry: in-memory roots with sync CUD, no promises.
//
// `from(...)` over an object collection (`Entry[] | Set<Entry>`) returns a
// writable `SyncMemTable` with sync verbs (`insert`/`update`/`delete`/...)
// delegating through the shared `SyncMemStore` (`Async=false`
// instantiation — same runners, guards, and clone discipline as async).
// Any other non-string iterable yields a read-only `SyncQueryable`.
// Terminals (`toArray()`, `count()`, `first()`, ...) run synchronously.

import { type MemHandle, SyncMemStore, type SyncMemTable } from './mem-sync'
import type { IterableRoot, SyncQueryable } from './query'

export type { SyncMemTable } from './mem-sync'
export { fromScalar, SyncMemStore } from './mem-sync'
export type { SyncQueryable } from './query'
export { isTable } from './table'
export type { WriteCommandOptions } from './write-only-common'
export { assertReadableQueryable, isWriteOnlyQueryable } from './write-only-common'
export { SyncWriteOnlyQueryable, writeOptionsSync } from './write-only-sync'

/** Shared sync store behind `sync.from(...)` writable roots. */
export const syncStore = SyncMemStore.instance

/** Sync root: writable table for object collections, read-only source otherwise.
 * Scalar tables via `fromScalar` (mem/sync shared in `mem.ts`). */
export function from<Entry>(source: MemHandle<Entry>): SyncMemTable<Entry & object>
export function from<Entry>(source: never): SyncMemTable<Entry & object> | SyncQueryable<Entry>
// implementation signature covers all overloads
export function from(
	source: MemHandle<unknown> | Iterable<unknown>
): SyncMemTable<object> | SyncQueryable<never>
export function from<Entry extends object>(
	source: MemHandle<never> | IterableRoot<Entry>
): SyncMemTable<Entry> | SyncQueryable<Entry> {
	return SyncMemStore.instance.from(source as never) as SyncMemTable<Entry> | SyncQueryable<Entry>
}
