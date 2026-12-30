// Complete optional query methods: plugins own preparation and result construction.
import { assertSyncOther } from './mem-impl-common'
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
import { VIEW_LINK, type ViewSourceLink } from './view-link'

function setSource(self: { viewSource: unknown }, other: unknown): ViewSourceLink {
	return { [VIEW_LINK]: true, source: self.viewSource, extra: [other] }
}
function lazy<Entry>(
	self: { execute(): Iterable<Entry> },
	run: (upstream: Iterable<Entry>) => Iterable<Entry>
): Iterable<Entry> {
	return {
		*[Symbol.iterator]() {
			yield* run(self.execute())
		},
	}
}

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
	assertSyncOther(other, 'union')
	const source = setSource(this, other)
	return this.spawn<Entry>(
		lazy(this, (up) => runUnion(up, other)),
		[],
		this.owner,
		this.bindings,
		source
	)
}

export function queryUnionBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	assertSyncOther(other, 'unionBy')
	const key = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => unknown
	const source = setSource(this, other)
	return this.spawn<Entry>(
		lazy(this, (up) => runUnionBy(up, other, key)),
		[],
		this.owner,
		this.bindings,
		source
	)
}

export function queryIntersect<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertSyncOther(other, 'intersect')
	const source = setSource(this, other)
	return this.spawn<Entry>(
		lazy(this, (up) => runIntersect(up, other)),
		[],
		this.owner,
		this.bindings,
		source
	)
}

export function queryIntersectBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	assertSyncOther(other, 'intersectBy')
	const key = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => unknown
	const source = setSource(this, other)
	return this.spawn<Entry>(
		lazy(this, (up) => runIntersectBy(up, other, key)),
		[],
		this.owner,
		this.bindings,
		source
	)
}

export function queryExcept<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertSyncOther(other, 'except')
	const source = setSource(this, other)
	return this.spawn<Entry>(
		lazy(this, (up) => runExcept(up, other)),
		[],
		this.owner,
		this.bindings,
		source
	)
}

export function queryExceptBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<Entry> {
	assertSyncOther(other, 'exceptBy')
	const key = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => unknown
	const source = setSource(this, other)
	return this.spawn<Entry>(
		lazy(this, (up) => runExceptBy(up, other, key)),
		[],
		this.owner,
		this.bindings,
		source
	)
}
