// Complete optional query methods: plugins own preparation and result construction.

import { normalizeJoinMode } from './join-spec'
import { runGroupJoin, runJoin } from './mem-join-impl'
import type { MemQueryContext } from './mem-query-context'
import type { IterableRoot, SyncQueryable } from './query'
import { assertReadableQueryable } from './write-only-common'

export function queryJoin<Entry, Inner, Key, Result>(
	this: MemQueryContext<Entry>,
	inner: SyncQueryable<Inner> | IterableRoot<Inner>,
	outerKey: (entry: Entry) => Key,
	innerKey: (inner: Inner) => Key,
	result: (outer: Entry, inner: Inner | null) => Result,
	modeOrOptions?: import('./join-spec').JoinMode
): SyncQueryable<Result> {
	assertReadableQueryable(inner, 'join')
	const { mode: kind } = normalizeJoinMode(modeOrOptions)

	const self = this
	function* joined(): Generator<Result> {
		yield* runJoin(
			self.execute(),
			inner,
			outerKey as (entry: Entry) => unknown,
			innerKey as (inner: Inner) => unknown,
			result,
			kind === 'left'
		)
	}
	return self.spawn<Result>(joined())
}

export function queryGroupJoin<Entry, Inner, Key, Result>(
	this: MemQueryContext<Entry>,
	inner: SyncQueryable<Inner> | IterableRoot<Inner>,
	outerKey: (entry: Entry) => Key,
	innerKey: (inner: Inner) => Key,
	result: (outer: Entry, group: SyncQueryable<Inner>) => Result
): SyncQueryable<Result> {
	assertReadableQueryable(inner, 'groupJoin')

	const self = this
	function* gen(): Generator<Result> {
		yield* runGroupJoin(
			self.execute(),
			inner,
			outerKey as (entry: Entry) => unknown,
			innerKey as (inner: Inner) => unknown,
			result,
			self.owner,
			self.bindings,
			(rows, owner, bindings) => self.spawn<Inner>(rows, [], owner, bindings)
		)
	}
	return self.spawn<Result>(gen())
}
