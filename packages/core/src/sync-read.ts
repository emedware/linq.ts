/** Read-only root for compiled sync reads; normal `core/sync.from` remains a table factory. */
import { DirectQueryable } from './mem-linq'
import { assertIterableRoot, type SyncQueryable } from './query'
import { syncReadOwner } from './sync-read-owner'
import { assertReadableQueryable } from './write-only-common'

export function from<Entry>(source: Iterable<Entry> | SyncQueryable<Entry>): SyncQueryable<Entry> {
	assertReadableQueryable(source, 'from')
	if (
		source !== null &&
		typeof source === 'object' &&
		typeof (source as SyncQueryable<Entry>).where === 'function' &&
		typeof (source as SyncQueryable<Entry>).select === 'function' &&
		typeof (source as SyncQueryable<Entry>).toArray === 'function'
	)
		return source as SyncQueryable<Entry>
	const iterable = source as Iterable<Entry>
	assertIterableRoot(iterable, 'from')
	return new DirectQueryable(iterable, [], syncReadOwner.current ?? syncReadOwner)
}
