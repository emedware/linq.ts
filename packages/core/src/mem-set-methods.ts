// Complete optional query methods: plugins own preparation and result construction.
import type { MemQueryContext } from './mem-query-context'
import {
	runExcept,
	runExceptBy,
	runIntersect,
	runIntersectBy,
	runUnion,
	runUnionBy,
} from './mem-set-impl'
import type { IterableRoot, SyncQueryable } from './query'
import { assertReadableQueryable } from './write-only-common'

export function queryDistinct<Entry>(this: MemQueryContext<Entry>): SyncQueryable<Entry> {
	return this.cloneWithOp({ kind: 'distinct' })
}

export function queryDistinctBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	return this.cloneWithOp({
		kind: 'distinctBy',
		key: this.freeze(keySelector as unknown as (row: never) => unknown) as (
			entry: Entry
		) => unknown,
	})
}

export function queryUnion<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'union')
	return this.spawn<Entry>(runUnion(this.execute(), other))
}

export function queryUnionBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'unionBy')
	const key = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => unknown
	return this.spawn<Entry>(runUnionBy(this.execute(), other, key))
}

export function queryIntersect<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'intersect')
	return this.spawn<Entry>(runIntersect(this.execute(), other))
}

export function queryIntersectBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'intersectBy')
	const key = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => unknown
	return this.spawn<Entry>(runIntersectBy(this.execute(), other, key))
}

export function queryExcept<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'except')
	return this.spawn<Entry>(runExcept(this.execute(), other))
}

export function queryExceptBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'exceptBy')
	const key = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => unknown
	return this.spawn<Entry>(runExceptBy(this.execute(), other, key))
}
