// Complete optional query methods: plugins own preparation and result construction.

import { isSyncQueryable } from './mem-impl-common'
import type { MemQueryContext } from './mem-query-context'
import { runChunk, runConcatAfter, runZip } from './mem-sequence-impl'
import {
	assertIterableRoot,
	type IterableRoot,
	normalizeRequiredPredicate,
	type Predicate,
	type SyncQueryable,
	validateIndexArg,
} from './query'
import { assertReadableQueryable } from './write-only-common'

export function queryConcat<Entry>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): SyncQueryable<Entry> {
	assertReadableQueryable(other, 'concat')

	if (isSyncQueryable<Entry>(other)) {
		return this.spawn<Entry>(runConcatAfter(this.execute(), other.toArray()))
	}
	assertIterableRoot(other as Iterable<Entry>, 'concat other')
	return this.spawn<Entry>(runConcatAfter(this.execute(), other as Iterable<Entry>))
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
	return this.spawn<Entry[]>(runChunk(this.execute(), size))
}

export function queryZip<Entry, Other, Result>(
	this: MemQueryContext<Entry>,
	other: SyncQueryable<Other> | IterableRoot<Other>,
	selector: (a: Entry, b: Other) => Result
): SyncQueryable<Result> {
	assertReadableQueryable(other, 'zip')
	return this.spawn<Result>(runZip(this.execute(), other, selector))
}

export function queryDefaultIfEmpty<Entry>(
	this: MemQueryContext<Entry>,
	dft?: Entry
): SyncQueryable<Entry> {
	return this.cloneWithOp({ kind: 'defaultIfEmpty', dft, hasDefault: dft !== undefined })
}
