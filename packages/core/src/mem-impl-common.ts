/**
 * Neutral leaf: shared readable-source helpers for memory feature leaves.
 *
 * Pure functions over iterables/queryables — no adapter imports. Feature
 * leaves (`mem-set-impl`, `mem-join-impl`, ...) import from here; `mem-linq`
 * re-exports for the remaining in-base consumers until their families extract.
 */
import { assertIterableRoot, type IterableRoot, type SyncQueryable, stableKey } from './query'
import { assertReadableQueryable } from './write-only-common'

export type { IterableRoot, SyncQueryable }

/**
 * Snapshot an `other` side into rows. `SyncQueryable` (which is itself
 * iterable) is probed via `toArray()` first — never spread directly, so its
 * pipeline runs instead of iterating op objects. Plain iterables yield fresh
 * iterators per pull; one-shot generators stream once (documented C# semantics).
 */
export function isSyncQueryable<Entry>(other: unknown): other is SyncQueryable<Entry> {
	// NOTE: Node 22+ added `Iterator.prototype.toArray`, so generators answer to
	// the `toArray` sniff but are plain one-shot iterables. `where` discriminates
	// a real sync pipeline from an iterable with a native `toArray`.
	return (
		other != null &&
		typeof (other as SyncQueryable<Entry>).toArray === 'function' &&
		typeof (other as SyncQueryable<Entry>).where === 'function'
	)
}

export function toRows<Entry>(other: SyncQueryable<Entry> | IterableRoot<Entry>): Entry[] {
	assertReadableQueryable(other, 'set operation other')
	if (isSyncQueryable<Entry>(other)) return other.toArray()
	assertIterableRoot(other as Iterable<Entry>, 'set operation other')
	return [...(other as Iterable<Entry>)]
}

/**
 * Validate an explicit secondary operand at composition time without
 * enumerating it: sync queryables and iterables pass; async queryables and
 * non-iterable oracles fail loudly (never materialized lazily).
 */
export function assertSyncOther(other: unknown, op: string): void {
	assertReadableQueryable(other, op)
	if (other == null || (typeof other !== 'object' && typeof other !== 'function')) {
		throw new Error(
			`${op}() requires an Iterable or SyncQueryable secondary input (not supported).`
		)
	}
	const anyOther = other as {
		[Symbol.iterator]?: unknown
		[Symbol.asyncIterator]?: unknown
		toArray?: unknown
	}
	if (typeof anyOther[Symbol.asyncIterator] === 'function') {
		throw new Error(
			`${op}() secondary async Queryable is not supported; pass rows or a SyncQueryable.`
		)
	}
	if (isSyncQueryable(other)) return
	if (typeof anyOther[Symbol.iterator] === 'function') return
	if (typeof anyOther.toArray === 'function') {
		throw new Error(
			`${op}() secondary async Queryable is not supported; pass rows or a SyncQueryable.`
		)
	}
	assertIterableRoot(other as Iterable<unknown>, op)
}

/**
 * Optional O(1) membership probe on a read-only root. A root MAY expose
 * `has(entry): boolean` (e.g. a wrapper around `Set`); set combinators consult
 * it before snapshotting the inner side.
 */
export type HasProbe<Entry> = { has(entry: Entry): boolean }
export function hasProbe<Entry>(
	other: SyncQueryable<Entry> | IterableRoot<Entry>
): HasProbe<Entry> | null {
	const cand = other as Partial<HasProbe<Entry>>
	if (other != null && typeof cand.has === 'function') return cand as HasProbe<Entry>
	return null
}

/** Snapshot `other` into a `stableKey` set for O(n+m) membership tests. */
export function keySet<Entry>(other: SyncQueryable<Entry> | IterableRoot<Entry>): Set<string> {
	return new Set(toRows(other).map(stableKey))
}

/** Structured clone with JSON fallback (row/snapshot cloning). */
export function structuredCloneSafe<T>(v: T): T {
	if (v !== null && typeof v === 'object') return JSON.parse(JSON.stringify(v)) as T
	return v
}
