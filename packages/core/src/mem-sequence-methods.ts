// Complete optional query methods: plugins own preparation and result construction.

import { assertSyncOther, isSyncQueryable } from './mem-impl-common'
import type { MemQueryContext } from './mem-query-context'
import { runChunk, runConcatAfter, runZip } from './mem-sequence-impl'
import {
	type IterableRoot,
	normalizeRequiredPredicate,
	type Predicate,
	type SyncQueryable,
	validateIndexArg,
} from './query'
import { VIEW_LINK, type ViewSourceLink } from './view-link'

function otherSource(self: { viewSource: unknown }, other: unknown): ViewSourceLink {
	return { [VIEW_LINK]: true, source: self.viewSource, extra: [other] }
}

export function queryConcat<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertSyncOther(other, 'concat')
	const self = this
	const iterable: Iterable<Entry> = {
		*[Symbol.iterator]() {
			const rows = isSyncQueryable<Entry>(other) ? other.toArray() : (other as Iterable<Entry>)
			yield* runConcatAfter(self.execute(), rows)
		},
	}
	return self.spawn<Entry>(iterable, [], undefined, undefined, otherSource(this, other))
}

export function queryAppend<Entry>(
	this: MemQueryContext<Entry>,
	entry: Entry
): SyncQueryable<Entry> {
	return this.cloneWithOp({ kind: 'append', entry })
}

export function queryPrepend<Entry>(
	this: MemQueryContext<Entry>,
	entry: Entry
): SyncQueryable<Entry> {
	return this.cloneWithOp({ kind: 'prepend', entry })
}

export function queryReverse<Entry>(this: MemQueryContext<Entry>): SyncQueryable<Entry> {
	return this.cloneWithOp({ kind: 'reverse' })
}

export function querySkipWhile<Entry>(
	this: MemQueryContext<Entry>,
	predicate: Predicate<Entry>
): SyncQueryable<Entry> {
	return this.cloneWithOp({
		kind: 'skipWhile',
		predicate: this.freeze(
			normalizeRequiredPredicate(predicate, 'skipWhile') as (row: never) => boolean
		) as (entry: Entry) => boolean,
	})
}

export function queryTakeWhile<Entry>(
	this: MemQueryContext<Entry>,
	predicate: Predicate<Entry>
): SyncQueryable<Entry> {
	return this.cloneWithOp({
		kind: 'takeWhile',
		predicate: this.freeze(
			normalizeRequiredPredicate(predicate, 'takeWhile') as (row: never) => boolean
		) as (entry: Entry) => boolean,
	})
}

export function querySkipLast<Entry>(
	this: MemQueryContext<Entry>,
	n: number
): SyncQueryable<Entry> {
	validateIndexArg('skipLast', n)
	return this.cloneWithOp({ kind: 'skipLast', n })
}

export function queryTakeLast<Entry>(
	this: MemQueryContext<Entry>,
	n: number
): SyncQueryable<Entry> {
	validateIndexArg('takeLast', n)
	return this.cloneWithOp({ kind: 'takeLast', n })
}

export function queryChunk<Entry>(
	this: MemQueryContext<Entry>,
	size: number
): SyncQueryable<Entry[]> {
	const self = this
	const iterable: Iterable<Entry[]> = {
		*[Symbol.iterator]() {
			yield* runChunk(self.execute(), size)
		},
	}
	return this.spawn<Entry[]>(iterable)
}

export function queryZip<Entry, Other, Result>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Other> | IterableRoot<Other>,
	selector: (a: Entry, b: Other) => Result
): SyncQueryable<Result> {
	assertSyncOther(other, 'zip')
	const self = this
	const iterable: Iterable<Result> = {
		*[Symbol.iterator]() {
			yield* runZip(self.execute(), other, selector)
		},
	}
	return self.spawn<Result>(iterable, [], undefined, undefined, otherSource(this, other))
}

export function queryDefaultIfEmpty<Entry>(
	this: MemQueryContext<Entry>,
	dft?: Entry
): SyncQueryable<Entry> {
	return this.cloneWithOp({ kind: 'defaultIfEmpty', dft, hasDefault: dft !== undefined })
}
