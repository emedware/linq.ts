// Sync-only entry: in-memory roots with sync CUD, no promises.
//
// `from(...)` over an object collection (`Entry[] | Set<Entry>`) returns a
// writable `SyncMemTable` with sync verbs (`insert`/`update`/`delete`/...)
// delegating through the shared `SyncMemStore` (`Async=false`
// instantiation — same runners, guards, and clone discipline as async).
// Any other non-string iterable yields a read-only `SyncQuerySource`.
// Terminals (`toArray()`, `count()`, `first()`, ...) run synchronously.

import { type MemHandle, SyncMemStore, type SyncMemTable } from './mem'
import type { IterableRoot, SyncQuerySource } from './query'

export type { SyncMemTable } from './mem'
export { SyncMemStore } from './mem'
export type { SyncQuerySource } from './query'

/** Shared sync store behind `sync.from(...)` writable roots. */
export const syncStore = SyncMemStore.instance

/** Sync root: writable table for object collections, read-only source otherwise. */
export function from<Entry extends object>(source: MemHandle<Entry>): SyncMemTable<Entry>
export function from<Entry>(source: IterableRoot<Entry>): SyncQuerySource<Entry>
export function from<Entry extends object>(
	source: IterableRoot<Entry>
): SyncMemTable<Entry> | SyncQuerySource<Entry> {
	return SyncMemStore.instance.from(source as never) as
		| SyncMemTable<Entry & object>
		| SyncQuerySource<Entry>
}
