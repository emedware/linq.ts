// Type-only plugin protocol. Feature implementations never import a query adapter.
import type { Bindings } from './bindings'
import type { ArrayOp } from './mem-linq'
import type { SyncQueryable } from './query'

export interface MemQueryContext<Entry> extends SyncQueryable<Entry> {
	readonly owner: object
	root: Iterable<Entry>
	ops: ArrayOp<Entry>[]
	bindings: Bindings
	/** @internal Raw view source link resolved lazily by watch. */
	readonly viewSource: unknown
	execute(): Iterable<Entry>
	freeze<T extends (row: never) => unknown>(run: T): T
	cloneWithOp(op: ArrayOp<Entry>): MemQueryContext<Entry>
	spawn<Output>(
		root: Iterable<Output>,
		ops?: ArrayOp<Output>[],
		owner?: object,
		bindings?: Bindings,
		source?: unknown
	): MemQueryContext<Output>
}
