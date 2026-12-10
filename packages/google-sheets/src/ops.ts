// Deferred op list shared by read roots and writable table roots.
import type { JoinKind, SyncQueryable } from '@linq.ts/core/provide'

export type SheetsOp =
	| { kind: 'where'; run: (row: never) => boolean }
	| { kind: 'select'; run: (row: never) => unknown }
	| { kind: 'selectScalar'; run: (row: never) => unknown }
	| { kind: 'order'; orders: { run: (row: never) => unknown; direction: 'asc' | 'desc' }[] }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }
	| { kind: 'distinct' }
	| { kind: 'distinctBy'; run: (row: never) => unknown }
	| { kind: 'defaultIfEmpty'; dft?: unknown; hasDefault: boolean }
	| { kind: 'reverse' }
	| { kind: 'cast'; run: (row: never) => unknown }
	| { kind: 'ofType'; run: (row: never) => boolean }
	| { kind: 'concat'; rows: () => Promise<unknown[]> }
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
	| {
			kind: 'join'
			inner: () => Promise<unknown[]>
			outerKey: (row: never) => unknown
			innerKey: (row: unknown) => unknown
			result: (o: never, i: unknown) => unknown
			mode: JoinKind
	  }
	| {
			kind: 'groupJoin'
			inner: () => Promise<unknown[]>
			outerKey: (row: never) => unknown
			innerKey: (row: unknown) => unknown
			result: (o: never, g: SyncQueryable<unknown>) => unknown
	  }
	| {
			kind: 'groupBy'
			key: (row: never) => unknown
			result: (k: never, g: SyncQueryable<never>) => unknown
			having?: (key: never, group: SyncQueryable<never>) => boolean
	  }
	| {
			kind: 'aggregateBy'
			key: (row: never) => unknown
			seed: unknown
			func: (a: never, r: never) => unknown
	  }
	| { kind: 'countBy'; key: (row: never) => unknown }

export function isShapeOp(op: SheetsOp): boolean {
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
	const q = other as { toArray?: unknown; syncQueryable?: SyncQueryable<unknown> }
	if (other != null && typeof q.toArray === 'function') {
		if (q.syncQueryable) return q.syncQueryable.toArray()
		if (typeof (other as Iterable<unknown>)[Symbol.iterator] !== 'function')
			return [...(await (q.toArray as () => Promise<unknown[]>)())]
		return [...(other as Iterable<unknown>)]
	}
	if (other == null || typeof (other as Iterable<unknown>)[Symbol.iterator] !== 'function')
		throw new Error(
			'Sheets set operation over an async Queryable is not supported: pass Entry[] or a provider root first'
		)
	return [...(other as Iterable<unknown>)]
}
