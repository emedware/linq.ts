/**
 * `mem-sequence` leaf: flavor-neutral sequence-operation implementations.
 *
 * Pure generators/transforms over a materialized upstream. Imports only the
 * neutral impl-common leaf, bindings, and pure query helpers — never memory
 * adapters.
 */
import { type IterableRoot, type SyncQueryable, toRows } from './mem-impl-common'
import { stableKey } from './query'
import { assertReadableQueryable } from './write-only-common'

export function* runSkipWhile<Entry>(
	upstream: Iterable<Entry>,
	predicate: (entry: Entry) => boolean
): Generator<Entry, void, void> {
	let skipping = true
	for (const row of upstream) {
		if (skipping && predicate(row)) continue
		skipping = false
		yield row
	}
}

export function* runTakeWhile<Entry>(
	upstream: Iterable<Entry>,
	predicate: (entry: Entry) => boolean
): Generator<Entry, void, void> {
	for (const row of upstream) {
		if (!predicate(row)) return
		yield row
	}
}

export function* runReverse<Entry>(upstream: Iterable<Entry>): Generator<Entry, void, void> {
	const buf = [...upstream]
	for (let i = buf.length - 1; i >= 0; i--) yield buf[i]
}

export function* runSkipLast<Entry>(
	upstream: Iterable<Entry>,
	n: number
): Generator<Entry, void, void> {
	if (n <= 0) {
		yield* upstream
		return
	}
	const buf: Entry[] = []
	for (const row of upstream) {
		buf.push(row)
		if (buf.length > n) yield buf.shift() as Entry
	}
}

export function* runTakeLast<Entry>(
	upstream: Iterable<Entry>,
	n: number
): Generator<Entry, void, void> {
	if (n <= 0) return
	const buf: Entry[] = []
	for (const row of upstream) {
		buf.push(row)
		if (buf.length > n) buf.shift()
	}
	yield* buf
}

export function* runAppend<Entry>(
	upstream: Iterable<Entry>,
	entry: Entry
): Generator<Entry, void, void> {
	yield* upstream
	yield entry
}

export function* runPrepend<Entry>(
	upstream: Iterable<Entry>,
	entry: Entry
): Generator<Entry, void, void> {
	yield entry
	yield* upstream
}

export function* runConcatAfter<Entry>(
	upstream: Iterable<Entry>,
	other: Iterable<Entry>
): Generator<Entry, void, void> {
	yield* upstream
	yield* other
}

export function* runDefaultIfEmpty<Entry>(
	upstream: Iterable<Entry>,
	dft: Entry | undefined,
	hasDefault: boolean
): Generator<Entry, void, void> {
	let empty = true
	for (const row of upstream) {
		empty = false
		yield row
	}
	if (empty && hasDefault) yield dft as Entry
}

export function runChunk<Entry>(upstream: Iterable<Entry>, size: number): Entry[][] {
	if (!Number.isInteger(size) || size <= 0)
		throw new Error(`chunk(size) requires a positive integer, got ${size}`)
	const out: Entry[][] = []
	let cur: Entry[] = []
	for (const row of upstream) {
		cur.push(row)
		if (cur.length === size) {
			out.push(cur)
			cur = []
		}
	}
	if (cur.length > 0) out.push(cur)
	return out
}

export function runZip<Entry, Other, Result>(
	upstream: Iterable<Entry>,
	other: SyncQueryable<Other> | IterableRoot<Other>,
	selector: (a: Entry, b: Other) => Result
): Result[] {
	const b = toRows(other)
	const out: Result[] = []
	const it = upstream[Symbol.iterator]()
	for (const y of b) {
		const n = it.next()
		if (n.done) break
		out.push(selector(n.value, y))
	}
	return out
}

export function assertSequenceOther(source: unknown, op: string): void {
	assertReadableQueryable(source, op)
}

export { stableKey }
