// Complete optional query methods: plugins own preparation and result construction.

import { freezeLambda } from './bindings'
import type { LxValue } from './lx-types'
import { runAggregateBy, runGroupBy, runToLookup } from './mem-group-impl'
import type { MemQueryContext } from './mem-query-context'
import type { SyncQueryable } from './query'
import { viewSourceOf } from './view-source'

export function queryGroupBy<Entry, Key extends LxValue, Result>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key,
	resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result,
	having?: (key: Key, entries: SyncQueryable<Entry>) => boolean
): SyncQueryable<Result> {
	const filter = having ? freezeLambda(having, this.bindings) : undefined
	const self = this
	function* grouped(): Generator<Result> {
		yield* runGroupBy(
			self.execute(),
			keySelector,
			resultSelector,
			filter,
			self.owner,
			self.bindings,
			(rows, owner, bindings) => self.spawn<Entry>(rows, [], owner, bindings)
		)
	}
	return self.spawn<Result>(
		{ [Symbol.iterator]: grouped },
		[],
		self.owner,
		self.bindings,
		viewSourceOf(this)?.dependencies ?? []
	)
}

export function queryCountBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key
): SyncQueryable<{ key: Key; count: number }> {
	return this.groupBy(keySelector as (entry: Entry) => LxValue, (key, g) => ({
		key: key as unknown as Key,
		count: g.count(),
	})) as unknown as SyncQueryable<{ key: Key; count: number }>
}

export function queryAggregateBy<Entry, Key, Acc>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key,
	seed: Acc,
	func: (acc: Acc, entry: Entry) => Acc
): SyncQueryable<{ key: Key; value: Acc }> {
	const self = this
	const iterable: Iterable<{ key: Key; value: Acc }> = {
		*[Symbol.iterator]() {
			yield* runAggregateBy(self.execute(), keySelector, seed, func)
		},
	}
	return this.spawn<{ key: Key; value: Acc }>(
		iterable,
		[],
		self.owner,
		self.bindings,
		viewSourceOf(this)?.dependencies ?? []
	)
}

export function queryToLookup<Entry, Key, Element = Entry>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key,
	elementSelector?: (entry: Entry) => Element
): Map<Key, Element[]> {
	return runToLookup(this.execute(), keySelector, elementSelector)
}
