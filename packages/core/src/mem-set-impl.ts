/**
 * `mem-set` leaf: flavor-neutral set-operation implementations.
 *
 * Pure generators over a materialized upstream + `other` side. Imports only
 * the neutral impl-common leaf, bindings, and pure query helpers — never
 * memory adapters.
 */
import { type Bindings, freezeLambda } from './bindings'
import { hasProbe, type IterableRoot, keySet, type SyncQueryable, toRows } from './mem-impl-common'
import { stableKey } from './query'

/** Stable per-row key projection, frozen against the caller's bindings. */
export function freezeKey<Entry, Key>(
	keySelector: (entry: Entry) => Key,
	bindings: Bindings
): (entry: Entry) => unknown {
	return freezeLambda(keySelector as (entry: Entry) => unknown, bindings) as (
		entry: Entry
	) => unknown
}

export function* runDistinct<Entry>(upstream: Iterable<Entry>): Generator<Entry, void, void> {
	const seen = new Set<string>()
	for (const row of upstream) {
		const k = stableKey(row)
		if (seen.has(k)) continue
		seen.add(k)
		yield row
	}
}

export function* runDistinctBy<Entry>(
	upstream: Iterable<Entry>,
	key: (entry: Entry) => unknown
): Generator<Entry, void, void> {
	const seen = new Set<string>()
	for (const row of upstream) {
		const k = stableKey(key(row))
		if (seen.has(k)) continue
		seen.add(k)
		yield row
	}
}

export function* runUnion<Entry>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): Generator<Entry, void, void> {
	const seen = new Set<string>()
	for (const row of [...upstream, ...toRows(other)]) {
		const k = stableKey(row)
		if (!seen.has(k)) {
			seen.add(k)
			yield row
		}
	}
}

export function* runUnionBy<Entry, Key>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): Generator<Entry, void, void> {
	const seenRows = new Set<string>()
	for (const row of upstream) {
		const hk = stableKey(keySelector(row))
		if (seenRows.has(hk)) continue
		seenRows.add(hk)
		yield row
	}
	for (const row of toRows(other)) {
		const hk = stableKey(keySelector(row))
		if (seenRows.has(hk)) continue
		seenRows.add(hk)
		yield row
	}
}

export function* runIntersect<Entry>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): Generator<Entry, void, void> {
	void hasProbe(other)
	const b = keySet(other)
	const seen = new Set<string>()
	for (const row of upstream) {
		const k = stableKey(row)
		if (b.has(k) && !seen.has(k)) {
			seen.add(k)
			yield row
		}
	}
}

export function* runIntersectBy<Entry, Key>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): Generator<Entry, void, void> {
	const innerKeys = new Set(toRows(other).map((r) => stableKey(keySelector(r))))
	const seen = new Set<string>()
	for (const row of upstream) {
		const hk = stableKey(keySelector(row))
		if (innerKeys.has(hk) && !seen.has(hk)) {
			seen.add(hk)
			yield row
		}
	}
}

export function* runExcept<Entry>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): Generator<Entry, void, void> {
	const b = keySet(other)
	const seen = new Set<string>()
	for (const row of upstream) {
		const k = stableKey(row)
		if (!b.has(k) && !seen.has(k)) {
			seen.add(k)
			yield row
		}
	}
}

export function* runExceptBy<Entry, Key>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Entry> | IterableRoot<Entry>,
	keySelector: (entry: Entry) => Key
): Generator<Entry, void, void> {
	const innerKeys = new Set(toRows(other).map((r) => stableKey(keySelector(r))))
	const seen = new Set<string>()
	for (const row of upstream) {
		const hk = stableKey(keySelector(row))
		if (!innerKeys.has(hk) && !seen.has(hk)) {
			seen.add(hk)
			yield row
		}
	}
}
