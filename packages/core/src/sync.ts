// Sync-only entry: in-memory roots without promises.
//
// `from(...)` here returns a `SyncQuerySource` over the live iterable —
// terminals (`toArray()`, `count()`, `first()`, ...) run synchronously.
// No store, no verbs, no async surface: for sync-only consumers that never
// touch `await`. Async consumers use `./` (`mem.from(...)`) instead.

import { DirectQuerySource } from './mem-linq'
import type { IterableRoot, SyncQuerySource } from './query'
import { assertIterableRoot } from './query'
import { assertReadableSource } from './write-only'

export type { SyncQuerySource } from './query'

/** Sync-only root over any non-string `Iterable` (Array, Set, generator). */
export function from<Entry>(source: IterableRoot<Entry>): SyncQuerySource<Entry> {
	assertReadableSource(source, 'from')
	assertIterableRoot(source as Iterable<Entry>, 'from')
	return new DirectQuerySource(source as Iterable<Entry>, [])
}
