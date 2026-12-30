// Complete optional query methods: plugins own preparation and result construction.

import { normalizeJoinMode } from './join-spec'
import { assertSyncOther } from './mem-impl-common'
import { runGroupJoin, runJoin } from './mem-join-impl'
import type { MemQueryContext } from './mem-query-context'
import type { IterableRoot, SyncQueryable } from './query'
import { VIEW_LINK, type ViewSourceLink } from './view-link'

function joinSource(self: { viewSource: unknown }, inner: unknown): ViewSourceLink {
	return { [VIEW_LINK]: true, source: self.viewSource, extra: [inner] }
}

export function queryJoin<Entry, Inner, Key, Result>(
	this: MemQueryContext<Entry>,
	inner: SyncQueryable<Inner> | IterableRoot<Inner>,
	outerKey: (entry: Entry) => Key,
	innerKey: (inner: Inner) => Key,
	result: (outer: Entry, inner: Inner | null) => Result,
	modeOrOptions?: import('./join-spec').JoinMode
): SyncQueryable<Result> {
	assertSyncOther(inner, 'join')
	const { mode: kind } = normalizeJoinMode(modeOrOptions)

	const self = this
	const joined: Iterable<Result> = {
		*[Symbol.iterator](): Generator<Result, void, void> {
			yield* runJoin(
				self.execute(),
				inner,
				outerKey as (entry: Entry) => unknown,
				innerKey as (inner: Inner) => unknown,
				result,
				kind === 'left'
			)
		},
	}
	return self.spawn<Result>(joined, [], self.owner, self.bindings, joinSource(this, inner))
}

export function queryGroupJoin<Entry, Inner, Key, Result>(
	this: MemQueryContext<Entry>,
	inner: SyncQueryable<Inner> | IterableRoot<Inner>,
	outerKey: (entry: Entry) => Key,
	innerKey: (inner: Inner) => Key,
	result: (outer: Entry, group: SyncQueryable<Inner>) => Result
): SyncQueryable<Result> {
	assertSyncOther(inner, 'groupJoin')

	const self = this
	const gen: Iterable<Result> = {
		*[Symbol.iterator](): Generator<Result, void, void> {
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
		},
	}
	return self.spawn<Result>(gen, [], self.owner, self.bindings, joinSource(this, inner))
}
