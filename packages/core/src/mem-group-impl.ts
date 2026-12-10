/**
 * `mem-group` leaf: flavor-neutral grouping implementations.
 *
 * Pure functions over a materialized upstream. `spawn` builds inner group
 * views (provided by the caller so this leaf never imports adapters).
 */
import type { Bindings } from './bindings'
import { freezeLambda } from './bindings'
import type { LxValue } from './lx-types'
import { structuredCloneSafe } from './mem-impl-common'
import type { SyncQueryable } from './query'
import { buildLookup, stableKey } from './query'

export type GroupSpawn<Entry> = (
	rows: Entry[],
	owner: object,
	bindings: Bindings
) => SyncQueryable<Entry>

export function* runGroupBy<Entry, Key extends LxValue, Result>(
	upstream: Iterable<Entry>,
	keySelector: (entry: Entry) => Key,
	resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result,
	having: ((key: Key, entries: SyncQueryable<Entry>) => boolean) | undefined,
	owner: object,
	bindings: Bindings,
	spawn: GroupSpawn<Entry>
): Generator<Result, void, void> {
	const groups = new Map<string, { key: Key; entries: Entry[] }>()
	for (const entry of upstream) {
		const key = keySelector(entry)
		const h = stableKey(key)
		const g = groups.get(h) ?? { key, entries: [] as Entry[] }
		g.entries.push(entry)
		groups.set(h, g)
	}
	for (const { key, entries } of groups.values()) {
		const group = spawn(entries, owner, bindings)
		if (!having || having(key, group)) yield resultSelector(key, group)
	}
}

export function freezeGroupKey<Entry, Key>(
	keySelector: (entry: Entry) => Key,
	bindings: Bindings
): (entry: Entry) => Key {
	return freezeLambda(keySelector as (entry: Entry) => unknown, bindings) as (entry: Entry) => Key
}

export function runAggregateBy<Entry, Key, Acc>(
	upstream: Iterable<Entry>,
	keySelector: (entry: Entry) => Key,
	seed: Acc,
	func: (acc: Acc, entry: Entry) => Acc,
	cloneSeed: (seed: Acc) => Acc = structuredCloneSafe as (seed: Acc) => Acc
): { key: Key; value: Acc }[] {
	const groups = new Map<string, { key: Key; acc: Acc }>()
	for (const row of upstream) {
		const key = keySelector(row)
		const h = stableKey(key)
		const g = groups.get(h)
		if (g) g.acc = func(g.acc, row)
		else groups.set(h, { key, acc: func(cloneSeed(seed), row) })
	}
	return [...groups.values()].map((g) => ({ key: g.key, value: g.acc }))
}

export function runToLookup<Entry, Key, Element>(
	upstream: Iterable<Entry>,
	keySelector: (entry: Entry) => Key,
	elementSelector: ((entry: Entry) => Element) | undefined
): Map<Key, Element[]> {
	return buildLookup(upstream, keySelector, elementSelector)
}
