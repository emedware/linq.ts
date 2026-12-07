import type { LxValue } from './lx-types'
import {
	asPredicate,
	assertIterableRoot,
	buildDictionary,
	buildHashSet,
	buildLookup,
	compareBy,
	type IndexedPredicate,
	InvalidOperationException,
	type IterableRoot,
	type JoinKind,
	normalizeIndexedPredicate,
	normalizeOptionalPredicate,
	normalizeRequiredPredicate,
	type Ordering,
	type Predicate,
	type QuerySource,
	type SyncQuerySource,
	stableKey,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	validateIndexArg,
} from './query'
import { assertReadableSource } from './write-only'

export { assertIterableRoot, type IterableRoot, stableKey } from './query'

/**
 * Default owner token for free in-memory roots (`from()`/`range`/`repeat`/`empty`).
 * Overwritten by `mem.ts` once `MemStore` loads so every free factory
 * shares provenance with the shared memory provider without a module cycle.
 */
export let defaultMemOwner: object = {}
/** @internal Bound by `mem.ts` at module load; not part of the public API. */
export function setDefaultMemOwner(owner: object): void {
	defaultMemOwner = owner
}

type ArrayOp<Entry> =
	| { kind: 'where'; predicate: (entry: Entry) => boolean }
	| { kind: 'whereIndexed'; predicate: (entry: Entry, index: number) => boolean }
	| { kind: 'order'; orders: Ordering<Entry>[] }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }
	| { kind: 'distinct' }
	| { kind: 'distinctBy'; key: (entry: Entry) => unknown }
	| { kind: 'skipWhile'; predicate: (entry: Entry) => boolean }
	| { kind: 'takeWhile'; predicate: (entry: Entry) => boolean }
	| { kind: 'reverse' }
	| { kind: 'append'; entry: Entry }
	| { kind: 'prepend'; entry: Entry }
	| { kind: 'skipLast'; n: number }
	| { kind: 'takeLast'; n: number }
	| { kind: 'concatAfter'; other: Iterable<Entry> }
	| { kind: 'mapIndexed'; selector: (entry: Entry, index: number) => unknown }
	| { kind: 'defaultIfEmpty'; dft?: Entry; hasDefault: boolean }

function validateSkipTake(name: 'skip' | 'take', n: number): void {
	if (!Number.isInteger(n) || n < 0) {
		throw new Error(`${name}(n) requires a non-negative integer, got ${n}`)
	}
}

function* whereStage<Entry>(
	source: Iterable<Entry>,
	predicate: (entry: Entry) => boolean
): Generator<Entry> {
	for (const row of source) {
		if (predicate(row)) {
			yield row
		}
	}
}

function* skipStage<Entry>(source: Iterable<Entry>, n: number): Generator<Entry> {
	let skipped = 0
	for (const row of source) {
		if (skipped < n) {
			skipped++
			continue
		}
		yield row
	}
}

function* takeStage<Entry>(source: Iterable<Entry>, n: number): Generator<Entry> {
	if (n <= 0) {
		return
	}
	// Pull exactly min(n, available): check the cap before pulling so
	// `where.take(1)` invokes the predicate once, not twice (no probe pull).
	const it = source[Symbol.iterator]()
	let taken = 0
	while (taken < n) {
		const next = it.next()
		if (next.done) {
			return
		}
		yield next.value
		taken++
	}
}

function* distinctStage<Entry>(source: Iterable<Entry>): Generator<Entry> {
	const seen = new Set<string>()
	for (const row of source) {
		const k = stableKey(row)
		if (seen.has(k)) {
			continue
		}
		seen.add(k)
		yield row
	}
}

function* orderStage<Entry>(source: Iterable<Entry>, orders: Ordering<Entry>[]): Generator<Entry> {
	const buffered = [...source]
	buffered.sort((a, b) => compareBy(a, b, orders))
	yield* buffered
}

function* whereIndexedStage<Entry>(
	source: Iterable<Entry>,
	predicate: (entry: Entry, index: number) => boolean
): Generator<Entry> {
	let i = 0
	for (const row of source) {
		if (predicate(row, i)) yield row
		i++
	}
}

function* mapIndexedStage<Entry, Output>(
	source: Iterable<Entry>,
	selector: (entry: Entry, index: number) => Output
): Generator<Output> {
	let i = 0
	for (const row of source) {
		yield selector(row, i)
		i++
	}
}

function* distinctByStage<Entry>(
	source: Iterable<Entry>,
	key: (entry: Entry) => unknown
): Generator<Entry> {
	const seen = new Set<string>()
	for (const row of source) {
		const k = stableKey(key(row))
		if (seen.has(k)) continue
		seen.add(k)
		yield row
	}
}

function* defaultIfEmptyStage<Entry>(
	source: Iterable<Entry>,
	dft: Entry | undefined,
	hasDefault: boolean
): Generator<Entry> {
	let empty = true
	for (const row of source) {
		empty = false
		yield row
	}
	if (empty && hasDefault) yield dft as Entry
}

function* skipWhileStage<Entry>(
	source: Iterable<Entry>,
	predicate: (entry: Entry) => boolean
): Generator<Entry> {
	let skipping = true
	for (const row of source) {
		if (skipping && predicate(row)) continue
		skipping = false
		yield row
	}
}

function* takeWhileStage<Entry>(
	source: Iterable<Entry>,
	predicate: (entry: Entry) => boolean
): Generator<Entry> {
	for (const row of source) {
		if (!predicate(row)) return
		yield row
	}
}

function* reverseStage<Entry>(source: Iterable<Entry>): Generator<Entry> {
	const buf = [...source]
	for (let i = buf.length - 1; i >= 0; i--) yield buf[i]
}

function* skipLastStage<Entry>(source: Iterable<Entry>, n: number): Generator<Entry> {
	if (n <= 0) {
		yield* source
		return
	}
	const buf: Entry[] = []
	for (const row of source) {
		buf.push(row)
		if (buf.length > n) yield buf.shift() as Entry
	}
}

function* takeLastStage<Entry>(source: Iterable<Entry>, n: number): Generator<Entry> {
	if (n <= 0) return
	const buf: Entry[] = []
	for (const row of source) {
		buf.push(row)
		if (buf.length > n) buf.shift()
	}
	yield* buf
}

function* concatStage<Entry>(source: Iterable<Entry>, other: Iterable<Entry>): Generator<Entry> {
	yield* source
	yield* other
}

/**
 * Snapshot an `other` side into rows. `SyncQuerySource` (which is itself
 * iterable) is probed via `toArray()` first — never spread directly, so its
 * pipeline runs instead of iterating op objects. Plain iterables yield fresh
 * iterators per pull; one-shot generators stream once (documented C# semantics).
 */
function isSyncSource<Entry>(other: unknown): other is SyncQuerySource<Entry> {
	// NOTE: Node 22+ added `Iterator.prototype.toArray`, so generators answer to
	// the `toArray` sniff but are plain one-shot iterables. `where` discriminates
	// a real sync pipeline from an iterable with a native `toArray`.
	return (
		other != null &&
		typeof (other as SyncQuerySource<Entry>).toArray === 'function' &&
		typeof (other as SyncQuerySource<Entry>).where === 'function'
	)
}

/** A promise-returning query source (async providers): `toArray` fn AND no sync iterator. */
function isAsyncSource<Entry>(other: unknown): other is QuerySource<Entry> {
	return (
		other != null &&
		typeof (other as QuerySource<Entry>).toArray === 'function' &&
		typeof (other as Iterable<Entry>)[Symbol.iterator] !== 'function'
	)
}

function toRows<Entry>(other: SyncQuerySource<Entry> | IterableRoot<Entry>): Entry[] {
	assertReadableSource(other, 'set operation other')
	if (isSyncSource<Entry>(other)) return other.toArray()
	assertIterableRoot(other as Iterable<Entry>, 'set operation other')
	return [...(other as Iterable<Entry>)]
}

/**
 * Optional O(1) membership probe on a read-only root. A root MAY expose
 * `has(entry): boolean` (e.g. a wrapper around `Set`); set combinators consult
 * it before snapshotting the inner side.
 *
 * NOTE: a native `Set<Entry>.has` is reference-equality, but set ops use
 * value-equality (`stableKey`). So even on the probe path we snapshot
 * `toRows(other)` into key space once — the win is a single O(m) snapshot with
 * O(1) per-outer-row tests, instead of an O(n) scan per outer row.
 */
type HasProbe<Entry> = { has(entry: Entry): boolean }
function hasProbe<Entry>(
	other: SyncQuerySource<Entry> | IterableRoot<Entry>
): HasProbe<Entry> | null {
	const cand = other as Partial<HasProbe<Entry>>
	if (other != null && typeof cand.has === 'function') return cand as HasProbe<Entry>
	return null
}

/**
 * Snapshot `other` into a `stableKey` set for O(n+m) membership tests.
 * When `other` exposes `has` (and no custom comparer overrides equality), the
 * inner side is still pulled once — `Set`/re-iterable roots stream directly.
 */
function keySet<Entry>(other: SyncQuerySource<Entry> | IterableRoot<Entry>): Set<string> {
	return new Set(toRows(other).map(stableKey))
}

/**
 * In-memory query root over any re-iterable `Iterable`.
 *
 * One-shot semantics (C# parity): a one-shot generator root streams on the first
 * terminal pull; a second terminal pull yields `[]` — the root is NOT memoized.
 * `range/repeat/empty` are re-iterable by construction (fresh iterator per pull).
 */
export class DirectQuerySource<Entry> implements SyncQuerySource<Entry> {
	readonly owner: object
	constructor(
		private root: Iterable<Entry>,
		private ops: ArrayOp<Entry>[] = [],
		owner?: object
	) {
		this.owner = owner ?? defaultMemOwner
	}
	/** The in-memory root, for provider introspection/CUD discrimination. */
	get rootRef(): Iterable<Entry> {
		return this.root
	}
	*[Symbol.iterator](): Generator<Entry, void, void> {
		yield* this.execute()
	}
	private cloneWithOp(op: ArrayOp<Entry>): DirectQuerySource<Entry> {
		return new DirectQuerySource<Entry>(this.root, [...this.ops, op], this.owner)
	}
	private execute(): Iterable<Entry> {
		let current: Iterable<Entry> = this.root
		for (const op of this.ops) {
			const upstream = current
			switch (op.kind) {
				case 'where':
					current = whereStage(upstream, op.predicate)
					break
				case 'skip':
					current = skipStage(upstream, op.n)
					break
				case 'take':
					current = takeStage(upstream, op.n)
					break
				case 'distinct':
					current = distinctStage(upstream)
					break
				case 'order':
					current = orderStage(upstream, op.orders)
					break
				case 'whereIndexed':
					current = whereIndexedStage(upstream, op.predicate)
					break
				case 'distinctBy':
					current = distinctByStage(upstream, op.key)
					break
				case 'defaultIfEmpty':
					current = defaultIfEmptyStage(upstream, op.dft, op.hasDefault)
					break
				case 'skipWhile':
					current = skipWhileStage(upstream, op.predicate)
					break
				case 'takeWhile':
					current = takeWhileStage(upstream, op.predicate)
					break
				case 'reverse':
					current = reverseStage(upstream)
					break
				case 'append':
					current = concatStage(upstream, [op.entry])
					break
				case 'prepend':
					current = concatStage([op.entry], upstream)
					break
				case 'skipLast':
					current = skipLastStage(upstream, op.n)
					break
				case 'takeLast':
					current = takeLastStage(upstream, op.n)
					break
				case 'concatAfter':
					current = concatStage(upstream, op.other)
					break
				case 'mapIndexed':
					current = mapIndexedStage(upstream, op.selector as (entry: Entry, index: number) => Entry)
					break
			}
		}
		return current
	}
	where(predicate: Predicate<Entry>): SyncQuerySource<Entry> {
		return this.cloneWithOp({
			kind: 'where',
			predicate: normalizeRequiredPredicate(predicate, 'where'),
		})
	}
	whereIndexed(predicate: IndexedPredicate<Entry>): SyncQuerySource<Entry> {
		return this.cloneWithOp({
			kind: 'whereIndexed',
			predicate: normalizeIndexedPredicate(predicate, 'whereIndexed'),
		})
	}
	select<Output>(selector: (entry: Entry) => Output): SyncQuerySource<Output> {
		const upstream = this.execute()
		function* mapped(): Generator<Output> {
			for (const row of upstream) yield selector(row)
		}
		return new DirectQuerySource<Output>(mapped(), [], this.owner)
	}
	selectIndexed<Output>(
		selector: (entry: Entry, index: number) => Output
	): SyncQuerySource<Output> {
		return new DirectQuerySource<Output>(mapIndexedStage(this.execute(), selector), [], this.owner)
	}
	toArray(): Entry[] {
		return [...this.execute()]
	}
	first(predicate?: Predicate<Entry>): Entry {
		const filter = normalizeOptionalPredicate(predicate, 'first')
		const src = filter ? whereStage(this.execute(), filter) : this.execute()
		for (const row of src) return row
		return throwEmpty('first')
	}
	firstOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Entry | null {
		try {
			const filter = asPredicate(normalizeOptionalPredicate(predicate, 'firstOrDefault'))
			return filter ? this.first(filter) : this.first()
		} catch {
			return dft ?? null
		}
	}
	single(predicate?: Predicate<Entry>): Entry {
		const filter = normalizeOptionalPredicate(predicate, 'single')
		const src = filter ? whereStage(this.execute(), filter) : this.execute()
		let found = false
		let val: Entry = undefined as unknown as Entry
		for (const row of src) {
			if (found) throwMoreThanOne('single')
			found = true
			val = row
		}
		if (!found) throwEmpty('single')
		return val
	}
	singleOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Entry | null {
		try {
			const filter = asPredicate(normalizeOptionalPredicate(predicate, 'singleOrDefault'))
			return filter ? this.single(filter) : this.single()
		} catch (e) {
			if (e instanceof InvalidOperationException && e.message.includes('more than one')) throw e
			return dft ?? null
		}
	}
	last(predicate?: Predicate<Entry>): Entry {
		const filter = normalizeOptionalPredicate(predicate, 'last')
		const src = filter ? whereStage(this.execute(), filter) : this.execute()
		let found = false
		let val: Entry = undefined as unknown as Entry
		for (const row of src) {
			found = true
			val = row
		}
		if (!found) throwEmpty('last')
		return val
	}
	lastOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Entry | null {
		try {
			const filter = asPredicate(normalizeOptionalPredicate(predicate, 'lastOrDefault'))
			return filter ? this.last(filter) : this.last()
		} catch {
			return dft ?? null
		}
	}
	elementAt(index: number): Entry {
		validateIndexArg('elementAt', index)
		let i = 0
		for (const row of this.execute()) {
			if (i === index) return row
			i++
		}
		return throwOutOfRange(index)
	}
	elementAtOrDefault(index: number, dft?: Entry | null): Entry | null {
		try {
			return this.elementAt(index)
		} catch {
			return dft ?? null
		}
	}
	any(predicate?: Predicate<Entry>): boolean {
		const filter = normalizeOptionalPredicate(predicate, 'any')
		for (const row of this.execute()) {
			if (!filter || filter(row)) return true
		}
		return false
	}
	all(predicate: Predicate<Entry>): boolean {
		const filter = normalizeRequiredPredicate(predicate, 'all')
		for (const row of this.execute()) {
			if (!filter(row)) return false
		}
		return true
	}
	contains(value: Entry): boolean {
		const k = stableKey(value)
		for (const row of this.execute()) {
			if (stableKey(row) === k) return true
		}
		return false
	}
	sequenceEqual(other: SyncQuerySource<Entry> | IterableRoot<Entry>): boolean {
		const a = [...this.execute()]
		const b = toRows(other)
		if (a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) if (stableKey(a[i]) !== stableKey(b[i])) return false
		return true
	}
	concat(other: SyncQuerySource<Entry> | IterableRoot<Entry>): SyncQuerySource<Entry> {
		// Stays lazy: `other` is yielded at pull time (one-shot `other` consumed once).
		// Static guard: a write-only source is ineligible even though its rows
		// could be pulled lazily — composition must never consume a command.
		assertReadableSource(other, 'concat')
		if (isSyncSource<Entry>(other)) {
			return this.cloneWithOp({
				kind: 'concatAfter',
				other: other.toArray(),
			})
		}
		assertIterableRoot(other as Iterable<Entry>, 'concat other')
		return this.cloneWithOp({ kind: 'concatAfter', other: other as Iterable<Entry> })
	}
	union(other: SyncQuerySource<Entry> | IterableRoot<Entry>): SyncQuerySource<Entry> {
		const self = this
		function* gen(): Generator<Entry> {
			const seen = new Set<string>()
			for (const row of [...self.execute(), ...toRows(other)]) {
				const k = stableKey(row)
				if (!seen.has(k)) {
					seen.add(k)
					yield row
				}
			}
		}
		return new DirectQuerySource<Entry>(gen(), [], this.owner)
	}
	unionBy<Key>(
		other: SyncQuerySource<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): SyncQuerySource<Entry> {
		const self = this
		function* gen(): Generator<Entry> {
			const seenRows = new Set<string>()
			// Outer rows first (deduped).
			for (const row of self.execute()) {
				const hk = stableKey(keySelector(row))
				if (seenRows.has(hk)) continue
				seenRows.add(hk)
				yield row
			}
			// Then inner rows whose key hasn't been seen.
			for (const row of toRows(other)) {
				const hk = stableKey(keySelector(row))
				if (seenRows.has(hk)) continue
				seenRows.add(hk)
				yield row
			}
		}
		return new DirectQuerySource<Entry>(gen(), [], this.owner)
	}
	intersect(other: SyncQuerySource<Entry> | IterableRoot<Entry>): SyncQuerySource<Entry> {
		const self = this
		function* gen(): Generator<Entry> {
			// `has`-probe path: when the inner side exposes `has`, `keySet` builds
			// the snapshot from a single pull of it (documented in the probe test);
			// membership is then O(1) per outer row instead of an O(n) scan.
			void hasProbe(other)
			const b = keySet(other)
			const seen = new Set<string>()
			for (const row of self.execute()) {
				const k = stableKey(row)
				if (b.has(k) && !seen.has(k)) {
					seen.add(k)
					yield row
				}
			}
		}
		return new DirectQuerySource<Entry>(gen(), [], this.owner)
	}
	intersectBy<Key>(
		other: SyncQuerySource<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): SyncQuerySource<Entry> {
		const self = this
		function* gen(): Generator<Entry> {
			// `has`-probe path: hash inner keys once, probe O(1)
			// per outer row instead of scanning (native `Set.has` alone would be
			// reference-equality; `stableKey` space keeps value-equality).
			const innerKeys = new Set(toRows(other).map((r) => stableKey(keySelector(r))))
			const seen = new Set<string>()
			for (const row of self.execute()) {
				const hk = stableKey(keySelector(row))
				if (innerKeys.has(hk) && !seen.has(hk)) {
					seen.add(hk)
					yield row
				}
			}
		}
		return new DirectQuerySource<Entry>(gen(), [], this.owner)
	}
	except(other: SyncQuerySource<Entry> | IterableRoot<Entry>): SyncQuerySource<Entry> {
		const self = this
		function* gen(): Generator<Entry> {
			const b = keySet(other)
			const seen = new Set<string>()
			for (const row of self.execute()) {
				const k = stableKey(row)
				if (!b.has(k) && !seen.has(k)) {
					seen.add(k)
					yield row
				}
			}
		}
		return new DirectQuerySource<Entry>(gen(), [], this.owner)
	}
	exceptBy<Key>(
		other: SyncQuerySource<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): SyncQuerySource<Entry> {
		const self = this
		function* gen(): Generator<Entry> {
			// `has`-probe path: hash inner keys once, probe O(1)
			// per outer row instead of scanning (native `Set.has` alone would be
			// reference-equality; `stableKey` space keeps value-equality).
			const innerKeys = new Set(toRows(other).map((r) => stableKey(keySelector(r))))
			const seen = new Set<string>()
			for (const row of self.execute()) {
				const hk = stableKey(keySelector(row))
				if (!innerKeys.has(hk) && !seen.has(hk)) {
					seen.add(hk)
					yield row
				}
			}
		}
		return new DirectQuerySource<Entry>(gen(), [], this.owner)
	}
	distinctBy<Key>(keySelector: (entry: Entry) => Key): SyncQuerySource<Entry> {
		return this.cloneWithOp({
			kind: 'distinctBy',
			key: keySelector as (entry: Entry) => unknown,
		})
	}
	reverse(): SyncQuerySource<Entry> {
		return this.cloneWithOp({ kind: 'reverse' })
	}
	append(entry: Entry): SyncQuerySource<Entry> {
		return this.cloneWithOp({ kind: 'append', entry })
	}
	prepend(entry: Entry): SyncQuerySource<Entry> {
		return this.cloneWithOp({ kind: 'prepend', entry })
	}
	skipWhile(predicate: Predicate<Entry>): SyncQuerySource<Entry> {
		return this.cloneWithOp({
			kind: 'skipWhile',
			predicate: normalizeRequiredPredicate(predicate, 'skipWhile'),
		})
	}
	takeWhile(predicate: Predicate<Entry>): SyncQuerySource<Entry> {
		return this.cloneWithOp({
			kind: 'takeWhile',
			predicate: normalizeRequiredPredicate(predicate, 'takeWhile'),
		})
	}
	skipLast(n: number): SyncQuerySource<Entry> {
		validateIndexArg('skipLast', n)
		return this.cloneWithOp({ kind: 'skipLast', n })
	}
	takeLast(n: number): SyncQuerySource<Entry> {
		validateIndexArg('takeLast', n)
		return this.cloneWithOp({ kind: 'takeLast', n })
	}
	chunk(size: number): SyncQuerySource<Entry[]> {
		if (!Number.isInteger(size) || size <= 0)
			throw new Error(`chunk(size) requires a positive integer, got ${size}`)
		const out: Entry[][] = []
		let cur: Entry[] = []
		for (const row of this.execute()) {
			cur.push(row)
			if (cur.length === size) {
				out.push(cur)
				cur = []
			}
		}
		if (cur.length > 0) out.push(cur)
		return new DirectQuerySource<Entry[]>(out, [], this.owner)
	}
	zip<Other, Result>(
		other: SyncQuerySource<Other> | IterableRoot<Other>,
		selector: (a: Entry, b: Other) => Result
	): SyncQuerySource<Result> {
		const b = toRows(other)
		const out: Result[] = []
		const it = this.execute()[Symbol.iterator]()
		for (const y of b) {
			const n = it.next()
			if (n.done) break
			out.push(selector(n.value, y))
		}
		return new DirectQuerySource<Result>(out, [], this.owner)
	}
	/**
	 * Sync-only (`SyncQuerySource`): in-memory flat-map over a nested collection
	 * per row (`x.tags`). No relational form — the ORM equivalent is `join`
	 * (correlated) or `groupJoin` (grouped). Reach it via `syncSource`, or
	 * materialize first.
	 */
	selectMany<Output>(
		selector: (entry: Entry) => SyncQuerySource<Output> | Output[] | Iterable<Output>
	): SyncQuerySource<Output> {
		function* flat(self: DirectQuerySource<Entry>): Generator<Output> {
			for (const row of self.execute()) {
				const inner = selector(row)
				// Callback-produced sources are validated when yielded: a
				// write-only command must not flow into the flattened stream.
				assertReadableSource(inner, 'selectMany')
				const it: Iterable<Output> =
					inner instanceof DirectQuerySource ? inner.toArray() : (inner as Iterable<Output>)
				yield* it
			}
		}
		return new DirectQuerySource<Output>(flat(this), [], this.owner)
	}
	groupJoin<Inner, Key, Result>(
		inner: SyncQuerySource<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQuerySource<Inner>) => Result
	): SyncQuerySource<Result> {
		assertReadableSource(inner, 'groupJoin')
		const self = this
		function* gen(): Generator<Result> {
			const innerRows = toRows(inner)
			const index = new Map<string, Inner[]>()
			for (const row of innerRows) {
				const k = stableKey(innerKey(row))
				const g = index.get(k) ?? []
				g.push(row)
				index.set(k, g)
			}
			for (const o of self.execute()) {
				const grp = index.get(stableKey(outerKey(o))) ?? []
				yield result(o, new DirectQuerySource<Inner>(grp, [], self.owner))
			}
		}
		return new DirectQuerySource<Result>(gen(), [], this.owner)
	}
	orderBy(selector: (entry: Entry) => any): SyncQuerySource<Entry> {
		const kept = this.ops.filter((op) => op.kind !== 'order')
		return new DirectQuerySource<Entry>(
			this.root,
			[...kept, { kind: 'order', orders: [{ selector, direction: 'asc' }] }],
			this.owner
		)
	}
	orderByDescending(selector: (entry: Entry) => any): SyncQuerySource<Entry> {
		const kept = this.ops.filter((op) => op.kind !== 'order')
		return new DirectQuerySource<Entry>(
			this.root,
			[...kept, { kind: 'order', orders: [{ selector, direction: 'desc' }] }],
			this.owner
		)
	}
	thenBy(selector: (entry: Entry) => any): SyncQuerySource<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new DirectQuerySource<Entry>(
				this.root,
				[
					...this.ops.slice(0, -1),
					{ kind: 'order', orders: [...last.orders, { selector, direction: 'asc' }] },
				],
				this.owner
			)
		return this.cloneWithOp({ kind: 'order', orders: [{ selector, direction: 'asc' }] })
	}
	thenByDescending(selector: (entry: Entry) => any): SyncQuerySource<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new DirectQuerySource<Entry>(
				this.root,
				[
					...this.ops.slice(0, -1),
					{ kind: 'order', orders: [...last.orders, { selector, direction: 'desc' }] },
				],
				this.owner
			)
		return this.cloneWithOp({ kind: 'order', orders: [{ selector, direction: 'desc' }] })
	}
	skip(n: number): SyncQuerySource<Entry> {
		validateSkipTake('skip', n)
		return this.cloneWithOp({ kind: 'skip', n })
	}
	take(n: number): SyncQuerySource<Entry> {
		validateSkipTake('take', n)
		return this.cloneWithOp({ kind: 'take', n })
	}
	distinct(): SyncQuerySource<Entry> {
		return this.cloneWithOp({ kind: 'distinct' })
	}
	join<Inner, Key, Result>(
		inner: SyncQuerySource<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		mode: JoinKind = 'inner'
	): SyncQuerySource<Result> {
		assertReadableSource(inner, 'join')
		const self = this
		function* joined(): Generator<Result> {
			const innerRows = toRows(inner)
			const index = new Map<string, Inner[]>()
			for (const row of innerRows) {
				const k = stableKey(innerKey(row))
				const g = index.get(k) ?? []
				g.push(row)
				index.set(k, g)
			}
			for (const o of self.execute()) {
				const ms = index.get(stableKey(outerKey(o))) ?? []
				if (ms.length > 0) {
					for (const m of ms) yield result(o, m)
				} else if (mode === 'left') yield result(o, null)
			}
		}
		return new DirectQuerySource<Result>(joined(), [], this.owner)
	}
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SyncQuerySource<Entry>) => Result
	): SyncQuerySource<Result> {
		const upstream = this.execute()
		const self = this
		function* grouped(): Generator<Result> {
			const groups = new Map<string, { key: Key; entries: Entry[] }>()
			for (const entry of upstream) {
				const key = keySelector(entry)
				const h = stableKey(key)
				const g = groups.get(h) ?? { key, entries: [] as Entry[] }
				g.entries.push(entry)
				groups.set(h, g)
			}
			for (const { key, entries } of groups.values())
				yield resultSelector(key, new DirectQuerySource<Entry>(entries, [], self.owner))
		}
		return new DirectQuerySource<Result>(grouped(), [], this.owner)
	}
	aggregateBy<Key, Acc>(
		keySelector: (entry: Entry) => Key,
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc
	): SyncQuerySource<{ key: Key; value: Acc }> {
		const groups = new Map<string, { key: Key; acc: Acc }>()
		for (const row of this.execute()) {
			const key = keySelector(row)
			const h = stableKey(key)
			const g = groups.get(h)
			if (g) g.acc = func(g.acc, row)
			else groups.set(h, { key, acc: func(structuredCloneSafe(seed), row) })
		}
		return new DirectQuerySource<{ key: Key; value: Acc }>(
			[...groups.values()].map((g) => ({ key: g.key, value: g.acc })),
			[],
			this.owner
		)
	}
	defaultIfEmpty(dft?: Entry): SyncQuerySource<Entry> {
		return this.cloneWithOp({ kind: 'defaultIfEmpty', dft, hasDefault: dft !== undefined })
	}
	order(): SyncQuerySource<Entry> {
		return this.orderBy((x) => x as unknown as any)
	}
	orderDescending(): SyncQuerySource<Entry> {
		return this.orderByDescending((x) => x as unknown as any)
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): SyncQuerySource<{ key: Key; count: number }> {
		return this.groupBy(keySelector as (entry: Entry) => LxValue, (key, g) => ({
			key: key as unknown as Key,
			count: g.count(),
		})) as unknown as SyncQuerySource<{ key: Key; count: number }>
	}
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Map<Key, Element> {
		return buildDictionary(this.execute(), keySelector, elementSelector)
	}
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Map<Key, Element[]> {
		return buildLookup(this.execute(), keySelector, elementSelector)
	}
	toHashSet(): Set<Entry> {
		return buildHashSet(this.execute())
	}
	toList(): Entry[] {
		return this.toArray()
	}
	cast<Output>(fn: (entry: Entry) => Output): SyncQuerySource<Output> {
		return this.select(fn)
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): SyncQuerySource<Output> {
		return this.where(guard as unknown as Predicate<Entry>) as unknown as SyncQuerySource<Output>
	}
	average(): number
	average(selector: (entry: Entry) => number): number
	average(selector?: (entry: Entry) => number): number {
		return this.avg(selector as (entry: Entry) => number)
	}
	private rootLength(): number | null {
		if (this.ops.length > 0) return null
		if (Array.isArray(this.root)) return this.root.length
		if (typeof (this.root as Set<Entry>).size === 'number') return (this.root as Set<Entry>).size
		return null
	}
	count(predicate?: Predicate<Entry>): number {
		const filter = normalizeOptionalPredicate(predicate, 'count')
		if (!filter) {
			const fast = this.rootLength()
			if (fast !== null) return fast
		}
		let total = 0
		for (const row of this.execute()) if (!filter || filter(row)) total++
		return total
	}
	longCount(predicate?: Predicate<Entry>): number {
		const filter = asPredicate(normalizeOptionalPredicate(predicate, 'longCount'))
		return filter ? this.count(filter) : this.count()
	}
	sum(): number
	sum(selector: (entry: Entry) => number): number
	sum(selector?: (entry: Entry) => number): number {
		const sel = selector ?? ((row: Entry) => row as unknown as number)
		let total = 0
		for (const row of this.execute()) total += sel(row)
		return total
	}
	avg(): number
	avg(selector: (entry: Entry) => number): number
	avg(selector?: (entry: Entry) => number): number {
		const sel = selector ?? ((row: Entry) => row as unknown as number)
		let total = 0
		let n = 0
		for (const row of this.execute()) {
			total += sel(row)
			n++
		}
		if (n === 0) throwEmpty('avg')
		return total / n
	}
	min(): number
	min(selector: (entry: Entry) => number): number
	min(selector?: (entry: Entry) => number): number {
		const sel = selector ?? ((row: Entry) => row as unknown as number)
		let best: number | null = null
		for (const row of this.execute()) {
			const v = sel(row)
			if (best === null || v < best) best = v
		}
		if (best === null) throwEmpty('min')
		return best
	}
	max(): number
	max(selector: (entry: Entry) => number): number
	max(selector?: (entry: Entry) => number): number {
		const sel = selector ?? ((row: Entry) => row as unknown as number)
		let best: number | null = null
		for (const row of this.execute()) {
			const v = sel(row)
			if (best === null || v > best) best = v
		}
		if (best === null) throwEmpty('max')
		return best
	}
	minBy<Key>(keySelector: (entry: Entry) => Key): Entry | null {
		let best: Entry | null = null
		let bestK: Key | null = null
		for (const row of this.execute()) {
			const k = keySelector(row)
			if (
				best === null ||
				(k as unknown as number | string) < (bestK as unknown as number | string)
			) {
				best = row
				bestK = k
			}
		}
		return best
	}
	maxBy<Key>(keySelector: (entry: Entry) => Key): Entry | null {
		let best: Entry | null = null
		let bestK: Key | null = null
		for (const row of this.execute()) {
			const k = keySelector(row)
			if (
				best === null ||
				(k as unknown as number | string) > (bestK as unknown as number | string)
			) {
				best = row
				bestK = k
			}
		}
		return best
	}
	aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc,
		resultSelector?: (acc: Acc) => any
	): any {
		let acc = seed
		for (const row of this.execute()) acc = func(acc, row)
		return resultSelector ? resultSelector(acc) : acc
	}
}
function structuredCloneSafe<T>(v: T): T {
	if (v !== null && typeof v === 'object') return JSON.parse(JSON.stringify(v)) as T
	return v
}

export class MemQuerySource<Entry> implements QuerySource<Entry> {
	protected static fromDirect<Entry>(source: SyncQuerySource<Entry>): MemQuerySource<Entry> {
		return new MemQuerySource(source)
	}
	static from<Entry>(source: IterableRoot<Entry>, owner?: object): MemQuerySource<Entry> {
		assertReadableSource(source, 'from')
		assertIterableRoot(source as Iterable<Entry>, 'from')
		return new MemQuerySource(new DirectQuerySource(source as Iterable<Entry>, [], owner))
	}
	/** Single owner store: delegated from the wrapped sync pipeline. */
	protected constructor(protected directSource: SyncQuerySource<Entry>) {}
	get owner(): object {
		return this.directSource.owner
	}
	get syncSource(): SyncQuerySource<Entry> {
		return this.directSource
	}
	where(p: Predicate<Entry>): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.where(p))
	}
	select<Output>(s: (entry: Entry) => Output): QuerySource<Output> {
		return new MemQuerySource(this.directSource.select(s))
	}
	toArray(): Promise<Entry[]> {
		return Promise.resolve(this.directSource.toArray())
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		for (const row of this.directSource.toArray()) yield row
	}
	first(p?: Predicate<Entry>): Promise<Entry> {
		return Promise.resolve(this.directSource.first(p))
	}
	firstOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Promise<Entry | null> {
		return Promise.resolve(this.directSource.firstOrDefault(p, d))
	}
	single(p?: Predicate<Entry>): Promise<Entry> {
		return Promise.resolve(this.directSource.single(p))
	}
	singleOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Promise<Entry | null> {
		return Promise.resolve(this.directSource.singleOrDefault(p, d))
	}
	last(p?: Predicate<Entry>): Promise<Entry> {
		return Promise.resolve(this.directSource.last(p))
	}
	lastOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Promise<Entry | null> {
		return Promise.resolve(this.directSource.lastOrDefault(p, d))
	}
	elementAt(i: number): Promise<Entry> {
		return Promise.resolve(this.directSource.elementAt(i))
	}
	elementAtOrDefault(i: number, d?: Entry | null): Promise<Entry | null> {
		return Promise.resolve(this.directSource.elementAtOrDefault(i, d))
	}
	any(p?: Predicate<Entry>): Promise<boolean> {
		return Promise.resolve(this.directSource.any(p))
	}
	all(p: Predicate<Entry>): Promise<boolean> {
		return Promise.resolve(this.directSource.all(p))
	}
	contains(v: Entry): Promise<boolean> {
		return Promise.resolve(this.directSource.contains(v))
	}
	sequenceEqual(o: QuerySource<Entry> | IterableRoot<Entry>): Promise<boolean> {
		assertReadableSource(o, 'sequenceEqual')
		// Async source: `toArray()` is a promise — but NOT a Node-22-generator-style
		// iterable with a native `toArray` (those aren't query sources; see `isSyncSource`).
		if (isAsyncSource(o))
			return ((o as QuerySource<Entry>).toArray() as Promise<Entry[]>).then((rows) =>
				this.directSource.sequenceEqual(rows as IterableRoot<Entry>)
			)
		// Sync query sources expose SyncQuerySource (direct `toArray()` rows).
		if (isSyncSource<Entry>(o)) {
			const rows: Entry[] = (o as SyncQuerySource<Entry>).toArray()
			return Promise.resolve(this.directSource.sequenceEqual(rows))
		}
		return Promise.resolve(this.directSource.sequenceEqual(o as IterableRoot<Entry>))
	}
	concat(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.concat(rows))
	}
	union(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.union(rows))
	}
	unionBy<Key>(
		o: QuerySource<Entry> | IterableRoot<Entry>,
		k: (entry: Entry) => Key
	): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.unionBy(rows, k))
	}
	intersect(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.intersect(rows))
	}
	intersectBy<Key>(
		o: QuerySource<Entry> | IterableRoot<Entry>,
		k: (entry: Entry) => Key
	): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.intersectBy(rows, k))
	}
	except(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.except(rows))
	}
	exceptBy<Key>(
		o: QuerySource<Entry> | IterableRoot<Entry>,
		k: (entry: Entry) => Key
	): QuerySource<Entry> {
		return this.fromOther(o, (rows) => this.directSource.exceptBy(rows, k))
	}
	reverse(): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.reverse())
	}
	distinctBy<Key>(k: (entry: Entry) => Key): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.distinctBy(k))
	}
	zip<Other, Result>(
		o: QuerySource<Other> | IterableRoot<Other>,
		s: (a: Entry, b: Other) => Result
	): QuerySource<Result> {
		assertReadableSource(o, 'zip')
		// Sync sources (DirectQuerySource / MemQuerySource via `syncSource`); anything
		// else with a `toArray` fn that ISN'T a sync source is an async source — reject.
		// (Node 22 generators have a native `toArray` but no `where`: plain iterables.)
		if (isSyncSource(o)) {
			const maybeDirect = o as unknown as DirectQuerySource<Other>
			return new MemQuerySource((this.directSource as DirectQuerySource<Entry>).zip(maybeDirect, s))
		}
		const maybeSync = (o as unknown as { syncSource?: SyncQuerySource<Other> }).syncSource
		if (maybeSync)
			return new MemQuerySource((this.directSource as DirectQuerySource<Entry>).zip(maybeSync, s))
		if (isAsyncSource(o)) {
			throw new Error(
				'Array zip of an async QuerySource is not supported: pass Other[] or a SubQuerySource instead'
			)
		}
		return new MemQuerySource(
			(this.directSource as DirectQuerySource<Entry>).zip(o as IterableRoot<Other>, s)
		)
	}
	selectMany<Output>(
		s: (entry: Entry) => QuerySource<Output> | Output[] | Iterable<Output>
	): QuerySource<Output> {
		const mapped = (row: Entry): SyncQuerySource<Output> | Output[] | Iterable<Output> => {
			const r = s(row)
			assertReadableSource(r, 'selectMany')
			// Sync sources (incl. DirectQuerySource) pass through; async sources with a
			// promise `toArray` reject. (Node 22 iterables with a native `toArray` but
			// no `where` are plain iterables, not sources.)
			if (isSyncSource<Output>(r)) return r
			if (
				r != null &&
				typeof (r as QuerySource<Output>).toArray === 'function' &&
				isAsyncSource<Output>(r)
			) {
				if ((r as unknown as { syncSource?: SyncQuerySource<Output> }).syncSource)
					return (r as unknown as { syncSource: SyncQuerySource<Output> }).syncSource
				throw new Error(
					'Array selectMany of an async QuerySource is not supported: pass Output[] or a SubQuerySource instead'
				)
			}
			return r as Output[] | Iterable<Output>
		}
		return new MemQuerySource(
			(this.directSource as DirectQuerySource<Entry>).selectMany(
				mapped as (entry: Entry) => SyncQuerySource<Output> | Output[] | Iterable<Output>
			)
		)
	}
	groupJoin<Inner, Key, Result>(
		inner: QuerySource<Inner> | IterableRoot<Inner>,
		ok: (entry: Entry) => Key,
		ik: (inner: Inner) => Key,
		r: (outer: Entry, group: SyncQuerySource<Inner>) => Result
	): QuerySource<Result> {
		assertReadableSource(inner, 'groupJoin')
		// MemQuerySource inners passthrough via `syncSource`; DirectQuerySource IS sync;
		// async sources (promise toArray, not iterable w/ native toArray) reject.
		if (isSyncSource(inner))
			return new MemQuerySource(
				(this.directSource as DirectQuerySource<Entry>).groupJoin(
					inner as unknown as DirectQuerySource<Inner>,
					ok,
					ik,
					r
				)
			)
		const maybeSync = (inner as unknown as { syncSource?: SyncQuerySource<Inner> }).syncSource
		if (maybeSync)
			return new MemQuerySource(
				(this.directSource as DirectQuerySource<Entry>).groupJoin(maybeSync, ok, ik, r)
			)
		if (isAsyncSource(inner))
			throw new Error(
				'Array groupJoin of an async QuerySource is not supported: pass Inner[] or a SubQuerySource instead'
			)
		return new MemQuerySource(
			(this.directSource as DirectQuerySource<Entry>).groupJoin(
				inner as IterableRoot<Inner>,
				ok,
				ik,
				r
			)
		)
	}
	private fromOther(
		o: QuerySource<Entry> | IterableRoot<Entry>,
		f: (rows: SyncQuerySource<Entry> | IterableRoot<Entry>) => SyncQuerySource<Entry>
	): MemQuerySource<Entry> {
		assertReadableSource(o, 'set operation other')
		// Sync passthrough: DirectQuerySource IS a SyncQuerySource, and MemQuerySource
		// exposes its pipeline via `syncSource`. (Checked first because Node 22+
		// generators natively have `toArray()` — see `isSyncSource`.)
		if ((o as unknown) instanceof DirectQuerySource)
			return new MemQuerySource(f(o as unknown as DirectQuerySource<Entry>))
		const maybeSync = (o as unknown as { syncSource?: SyncQuerySource<Entry> }).syncSource
		if (maybeSync) return new MemQuerySource(f(maybeSync))
		if (isSyncSource<Entry>(o)) return new MemQuerySource(f(o))
		// Async source: promise `toArray` with no sync iterator. (Node 22 iterables
		// with a *native* `toArray` still have `Symbol.iterator` — plain iterables.)
		if (isAsyncSource<Entry>(o))
			throw new Error(
				'Array set operation over an async QuerySource is not supported: pass Entry[] or a SubQuerySource instead'
			)
		assertIterableRoot(o as Iterable<Entry>, 'set operation other')
		return new MemQuerySource(f(o as IterableRoot<Entry>))
	}
	orderBy(s: (entry: Entry) => any): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.orderBy(s))
	}
	orderByDescending(s: (entry: Entry) => any): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.orderByDescending(s))
	}
	thenBy(s: (entry: Entry) => any): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.thenBy(s))
	}
	thenByDescending(s: (entry: Entry) => any): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.thenByDescending(s))
	}
	skip(n: number): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.skip(n))
	}
	take(n: number): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.take(n))
	}
	distinct(): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.distinct())
	}
	join<Inner, Key, Result>(
		inner: QuerySource<Inner> | IterableRoot<Inner>,
		ok: (entry: Entry) => Key,
		ik: (inner: Inner) => Key,
		r: (outer: Entry, inner: Inner | null) => Result,
		mode: JoinKind = 'inner'
	): QuerySource<Result> {
		assertReadableSource(inner, 'join')
		if (isSyncSource(inner))
			return new MemQuerySource<Result>(
				(this.directSource as DirectQuerySource<Entry>).join(
					inner as unknown as DirectQuerySource<Inner>,
					ok,
					ik,
					r,
					mode
				)
			)
		const maybeSync = (inner as unknown as { syncSource?: SyncQuerySource<Inner> }).syncSource
		if (maybeSync)
			return new MemQuerySource<Result>(
				(this.directSource as DirectQuerySource<Entry>).join(maybeSync, ok, ik, r, mode)
			)
		if (isAsyncSource(inner))
			throw new Error(
				'Array join of an async QuerySource is not supported: pass Inner[] or a SubQuerySource instead'
			)
		return new MemQuerySource<Result>(
			(this.directSource as DirectQuerySource<Entry>).join(
				inner as IterableRoot<Inner>,
				ok,
				ik,
				r,
				mode
			)
		)
	}
	groupBy<Key extends LxValue, Result>(
		k: (entry: Entry) => Key,
		r: (key: Key, entries: SyncQuerySource<Entry>) => Result
	): QuerySource<Result> {
		return new MemQuerySource<Result>(this.directSource.groupBy(k, r))
	}
	aggregateBy<Key, Acc>(
		k: (entry: Entry) => Key,
		s: Acc,
		f: (acc: Acc, entry: Entry) => Acc
	): QuerySource<{ key: Key; value: Acc }> {
		return new MemQuerySource(this.directSource.aggregateBy(k, s, f))
	}
	defaultIfEmpty(dft?: Entry): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.defaultIfEmpty(dft))
	}
	order(): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.order())
	}
	orderDescending(): QuerySource<Entry> {
		return new MemQuerySource(this.directSource.orderDescending())
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): QuerySource<{ key: Key; count: number }> {
		return new MemQuerySource(this.directSource.countBy(keySelector))
	}
	async toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element>> {
		return Promise.resolve(
			buildDictionary(this.directSource.toArray(), keySelector, elementSelector)
		)
	}
	async toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element[]>> {
		return Promise.resolve(buildLookup(this.directSource.toArray(), keySelector, elementSelector))
	}
	async toHashSet(): Promise<Set<Entry>> {
		return Promise.resolve(buildHashSet(this.directSource.toArray()))
	}
	async toList(): Promise<Entry[]> {
		return this.toArray()
	}
	cast<Output>(fn: (entry: Entry) => Output): QuerySource<Output> {
		return new MemQuerySource(this.directSource.cast(fn))
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): QuerySource<Output> {
		return new MemQuerySource(this.directSource.ofType(guard))
	}
	average(): Promise<number>
	average(selector: (entry: Entry) => number): Promise<number>
	average(selector?: (entry: Entry) => number): Promise<number> {
		return this.avg(selector as (entry: Entry) => number)
	}
	count(p?: Predicate<Entry>): Promise<number> {
		return Promise.resolve(this.directSource.count(p))
	}
	longCount(p?: Predicate<Entry>): Promise<number> {
		return Promise.resolve(this.directSource.longCount(p))
	}
	sum(): Promise<number>
	sum(s: (entry: Entry) => number): Promise<number>
	sum(s?: (entry: Entry) => number): Promise<number> {
		return Promise.resolve(this.directSource.sum(s as (entry: Entry) => number))
	}
	avg(): Promise<number>
	avg(s: (entry: Entry) => number): Promise<number>
	avg(s?: (entry: Entry) => number): Promise<number> {
		return Promise.resolve(this.directSource.avg(s as (entry: Entry) => number))
	}
	min(): Promise<number>
	min(s: (entry: Entry) => number): Promise<number>
	min(s?: (entry: Entry) => number): Promise<number> {
		return Promise.resolve(this.directSource.min(s as (entry: Entry) => number))
	}
	max(): Promise<number>
	max(s: (entry: Entry) => number): Promise<number>
	max(s?: (entry: Entry) => number): Promise<number> {
		return Promise.resolve(this.directSource.max(s as (entry: Entry) => number))
	}
	minBy<Key>(k: (entry: Entry) => Key): Promise<Entry | null> {
		return Promise.resolve(this.directSource.minBy(k))
	}
	maxBy<Key>(k: (entry: Entry) => Key): Promise<Entry | null> {
		return Promise.resolve(this.directSource.maxBy(k))
	}
	aggregate<Acc>(s: Acc, f: (acc: Acc, entry: Entry) => Acc, r?: (acc: Acc) => any): Promise<any> {
		return Promise.resolve(this.directSource.aggregate(s, f, r))
	}
}
/**
 * Create a deferred in-memory query over any non-string iterable.
 * Nothing runs until a terminal (`toArray()`, `count()`, …).
 *
 * @param source - `Array`, `Set`, generator, or `SyncQuerySource` (strings rejected)
 * @returns lazy async-flavored `QuerySource`
 * @throws when `source` is a string, nullish, or not iterable
 * @example
 * ```ts
 * const rows = await from(users).where((u) => u.age > 25).toArray()
 * ```
 */
export function from<Entry>(source: IterableRoot<Entry>): MemQuerySource<Entry> {
	return MemQuerySource.from(source)
}
function rangeIterable(start: number, count: number): Iterable<number> {
	return {
		*[Symbol.iterator](): Generator<number, void, void> {
			for (let i = 0; i < count; i++) yield start + i
		},
	}
}
function repeatIterable<T>(value: T, count: number): Iterable<T> {
	return {
		*[Symbol.iterator](): Generator<T, void, void> {
			for (let i = 0; i < count; i++) yield value
		},
	}
}
const emptyIterable: Iterable<never> = {
	*[Symbol.iterator](): Generator<never, void, void> {},
}
/**
 * Deferred integer sequence: `range(5, 3)` yields `5, 6, 7`.
 *
 * @param start - first value
 * @param count - how many values (`>= 0`)
 * @param owner - provider provenance token (defaults to the shared memory owner)
 * @returns lazy `QuerySource<number>`
 * @throws when `start`/`count` are not integers or `count < 0`
 * @example
 * ```ts
 * range(1, 3).toArray() // [1, 2, 3]
 * ```
 */
export function range(start: number, count: number, owner?: object): QuerySource<number> {
	if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0)
		throw new Error(`range(start, count) requires integers with count >= 0, got ${start}, ${count}`)
	return MemQuerySource.from(rangeIterable(start, count), owner)
}
/**
 * Deferred constant repetition: `repeat('a', 2)` yields `'a', 'a'`.
 *
 * @param value - value to repeat
 * @param count - how many times (`>= 0`)
 * @param owner - provider provenance token (defaults to the shared memory owner)
 * @returns lazy `QuerySource<T>`
 * @throws when `count` is not an integer `>= 0`
 * @example
 * ```ts
 * repeat('x', 2).toArray() // ['x', 'x']
 * ```
 */
export function repeat<T>(value: T, count: number, owner?: object): QuerySource<T> {
	if (!Number.isInteger(count) || count < 0)
		throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
	return MemQuerySource.from(repeatIterable(value, count), owner)
}
/**
 * Deferred empty sequence. Terminals resolve to `[]` / `0` / throw per operator
 * (`first` throws, `firstOrDefault` returns `null`).
 *
 * @param owner - provider provenance token (defaults to the shared memory owner)
 * @returns lazy empty `QuerySource<T>`
 * @example
 * ```ts
 * empty<User>().toArray() // []
 * ```
 */
export function empty<T>(owner?: object): QuerySource<T> {
	return MemQuerySource.from<T>(emptyIterable as IterableRoot<T>, owner)
}
