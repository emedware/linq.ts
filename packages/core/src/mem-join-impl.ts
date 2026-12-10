/**
 * `mem-join` leaf: flavor-neutral local join/groupJoin implementations.
 *
 * Pure generators over a materialized upstream + inner side. `spawn` builds
 * inner group views (provided by the caller so this leaf never imports
 * adapters). Cross-provider joins stay in base (`join-seam`).
 */
import type { Bindings } from './bindings'
import { type IterableRoot, type SyncQueryable, toRows } from './mem-impl-common'
import { stableKey } from './query'

export function* runJoin<Entry, Inner, Key, Result>(
	upstream: Iterable<Entry>,
	inner: SyncQueryable<Inner> | IterableRoot<Inner>,
	outerKey: (entry: Entry) => Key,
	innerKey: (inner: Inner) => Key,
	result: (outer: Entry, inner: Inner | null) => Result,
	left: boolean
): Generator<Result, void, void> {
	const innerRows = toRows(inner)
	const index = new Map<string, Inner[]>()
	for (const row of innerRows) {
		const k = stableKey(innerKey(row))
		const g = index.get(k) ?? []
		g.push(row)
		index.set(k, g)
	}
	for (const o of upstream) {
		const ms = index.get(stableKey(outerKey(o))) ?? []
		if (ms.length > 0) {
			for (const m of ms) yield result(o, m)
		} else if (left) yield result(o, null)
	}
}

export function* runGroupJoin<Entry, Inner, Key, Result>(
	upstream: Iterable<Entry>,
	inner: SyncQueryable<Inner> | IterableRoot<Inner>,
	outerKey: (entry: Entry) => Key,
	innerKey: (inner: Inner) => Key,
	result: (outer: Entry, group: SyncQueryable<Inner>) => Result,
	owner: object,
	bindings: Bindings,
	spawn: (rows: Inner[], owner: object, bindings: Bindings) => SyncQueryable<Inner>
): Generator<Result, void, void> {
	const innerRows = toRows(inner)
	const index = new Map<string, Inner[]>()
	for (const row of innerRows) {
		const k = stableKey(innerKey(row))
		const g = index.get(k) ?? []
		g.push(row)
		index.set(k, g)
	}
	for (const o of upstream) {
		const grp = index.get(stableKey(outerKey(o))) ?? []
		yield result(o, spawn(grp, owner, bindings))
	}
}
