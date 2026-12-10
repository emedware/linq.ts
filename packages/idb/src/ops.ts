import type { DbValue, JoinKind, SyncQueryable } from '@linq.ts/core/provide'
import { assertReadableQueryable } from '@linq.ts/core/provide'

export type IdbOp =
	| { kind: 'where'; run: (row: never) => boolean; parsed: DbValue }
	| { kind: 'select'; run: (row: never) => unknown }
	| { kind: 'selectScalar'; run: (row: never) => unknown }
	| { kind: 'order'; orders: { run: (row: never) => unknown; direction: 'asc' | 'desc' }[] }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }
	| { kind: 'distinct' }
	| { kind: 'distinctBy'; run: (row: never) => unknown }
	| { kind: 'defaultIfEmpty'; dft?: unknown; hasDefault: boolean }
	| {
			kind: 'set'
			op: 'union' | 'unionAll' | 'intersect' | 'except'
			rows: () => Promise<unknown[]>
	  }
	| {
			kind: 'setBy'
			op: 'union' | 'intersect' | 'except'
			rows: () => Promise<unknown[]>
			key: (row: never) => unknown
	  }
	| { kind: 'reverse' }
	| { kind: 'concat'; rows: () => Promise<unknown[]> }
	| {
			kind: 'join'
			inner: () => Promise<unknown[]>
			outerKey: (row: never) => unknown
			innerKey: (row: unknown) => unknown
			result: (outer: never, inner: unknown) => unknown
			mode: JoinKind
	  }
	| {
			kind: 'groupJoin'
			inner: () => Promise<unknown[]>
			outerKey: (row: never) => unknown
			innerKey: (row: unknown) => unknown
			result: (outer: never, group: SyncQueryable<unknown>) => unknown
	  }
	| {
			kind: 'groupBy'
			key: (row: never) => unknown
			result: (key: never, group: SyncQueryable<never>) => unknown
			having?: (key: never, group: SyncQueryable<never>) => boolean
	  }
	| {
			kind: 'aggregateBy'
			key: (row: never) => unknown
			seed: unknown
			func: (acc: never, row: never) => unknown
	  }
	| { kind: 'countBy'; key: (row: never) => unknown }
	| { kind: 'cast'; run: (row: never) => unknown }
	| { kind: 'ofType'; run: (row: never) => boolean }

/**
 * `true` when the op replaces the row shape: a `where` composed after one of
 * these addresses the NEW shape (projected/joined/grouped rows), so it must
 * be evaluated after the shape change — not as a store-row residual and not
 * as key-range input. Shape-preserving ops (`order`/`skip`/`take`/`distinct`/
 * `distinctBy`/`reverse`/`defaultIfEmpty`/`where`/`ofType`) return `false`.
 */
export function isShapeOp(op: IdbOp): boolean {
	switch (op.kind) {
		case 'select':
		case 'selectScalar':
		case 'cast':
		case 'join':
		case 'groupJoin':
		case 'groupBy':
		case 'aggregateBy':
		case 'countBy':
		case 'set':
		case 'setBy':
		case 'concat':
			return true
		default:
			return false
	}
}

export async function materializeOther(other: unknown): Promise<unknown[]> {
	assertReadableQueryable(other, 'set operation other')
	const q = other as { toArray?: unknown; syncQueryable?: SyncQueryable<unknown> }
	if (other != null && typeof q.toArray === 'function') {
		if (q.syncQueryable) return q.syncQueryable.toArray()
		if (typeof (other as Iterable<unknown>)[Symbol.iterator] !== 'function') {
			const arr = await (q.toArray as () => Promise<unknown[]>)()
			return [...(arr as Iterable<unknown>)]
		}
		return [...(other as Iterable<unknown>)]
	}
	if (other == null || typeof (other as Iterable<unknown>)[Symbol.iterator] !== 'function') {
		throw new Error(
			'IndexedDB set operation over an async Queryable is not supported: pass Entry[] or a provider root first'
		)
	}
	return [...(other as Iterable<unknown>)]
}
export function materializeOtherSync(other: unknown): unknown[] {
	assertReadableQueryable(other, 'join/groupJoin inner')
	const q = other as { toArray?: unknown }
	if (other != null && typeof q.toArray === 'function') {
		const maybe = (other as { syncQueryable?: SyncQueryable<unknown> }).syncQueryable
		if (maybe) return maybe.toArray()
		throw new Error(
			'IndexedDB join/groupJoin of an async Queryable is not supported: pass Inner[] or a sync source instead'
		)
	}
	if (other == null || typeof (other as Iterable<unknown>)[Symbol.iterator] !== 'function')
		throw new Error('join/groupJoin inner must be iterable')
	return [...(other as Iterable<unknown>)]
}
