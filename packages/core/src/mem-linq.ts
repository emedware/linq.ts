import { type Bindings, freezeLambda, mergeBindings, toBindings } from './bindings'
import { resolveCrossSourceJoin } from './join-seam'
import { normalizeJoinMode } from './join-spec'
import type { LxValue } from './lx-types'
import {
	asPredicate,
	assertIterableRoot,
	buildDictionary,
	buildHashSet,
	buildLookup,
	compareBy,
	InvalidOperationException,
	type IterableRoot,
	normalizeOptionalPredicate,
	normalizeRequiredPredicate,
	type Ordering,
	type Predicate,
	type Queryable,
	type SyncQueryable,
	stableKey,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	validateIndexArg,
} from './query'
import { assertReadableQueryable } from './write-only-common'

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
	| { kind: 'defaultIfEmpty'; dft?: Entry; hasDefault: boolean }

function validateSkipTake(name: 'skip' | 'take', n: number): void {
	if (!Number.isInteger(n) || n < 0) {
		throw new Error(`${name}(n) requires a non-negative integer, got ${n}`)
	}
}

type ArrayOpHandler<Entry, Kind extends ArrayOp<Entry>['kind']> = (
	upstream: Iterable<Entry>,
	op: Omit<Extract<ArrayOp<Entry>, { kind: Kind }>, 'kind'>
) => Iterable<Entry>

type ArrayOpHandlers<Entry> = {
	[Kind in ArrayOp<Entry>['kind']]: ArrayOpHandler<Entry, Kind>
}

const arrayOpHandlers: ArrayOpHandlers<any> = {
	*where(upstream, op) {
		for (const row of upstream) {
			if (op.predicate(row)) yield row
		}
	},
	*skip(upstream, op) {
		let skipped = 0
		for (const row of upstream) {
			if (skipped < op.n) {
				skipped++
				continue
			}
			yield row
		}
	},
	*take(upstream, op) {
		if (op.n <= 0) return
		// Pull exactly min(n, available): check the cap before pulling so
		// `where.take(1)` invokes the predicate once, not twice (no probe pull).
		const it = upstream[Symbol.iterator]()
		let taken = 0
		while (taken < op.n) {
			const next = it.next()
			if (next.done) return
			yield next.value
			taken++
		}
	},
	*distinct(upstream) {
		const seen = new Set<string>()
		for (const row of upstream) {
			const k = stableKey(row)
			if (seen.has(k)) continue
			seen.add(k)
			yield row
		}
	},
	*order(upstream, op) {
		const buffered = [...upstream]
		buffered.sort((a, b) => compareBy(a, b, op.orders))
		yield* buffered
	},

	*distinctBy(upstream, op) {
		const seen = new Set<string>()
		for (const row of upstream) {
			const k = stableKey(op.key(row))
			if (seen.has(k)) continue
			seen.add(k)
			yield row
		}
	},
	*defaultIfEmpty(upstream, op) {
		let empty = true
		for (const row of upstream) {
			empty = false
			yield row
		}
		if (empty && op.hasDefault) yield op.dft
	},
	*skipWhile(upstream, op) {
		let skipping = true
		for (const row of upstream) {
			if (skipping && op.predicate(row)) continue
			skipping = false
			yield row
		}
	},
	*takeWhile(upstream, op) {
		for (const row of upstream) {
			if (!op.predicate(row)) return
			yield row
		}
	},
	*reverse(upstream) {
		const buf = [...upstream]
		for (let i = buf.length - 1; i >= 0; i--) yield buf[i]
	},
	*skipLast(upstream, op) {
		if (op.n <= 0) {
			yield* upstream
			return
		}
		const buf: any[] = []
		for (const row of upstream) {
			buf.push(row)
			if (buf.length > op.n) yield buf.shift()
		}
	},
	*takeLast(upstream, op) {
		if (op.n <= 0) return
		const buf: any[] = []
		for (const row of upstream) {
			buf.push(row)
			if (buf.length > op.n) buf.shift()
		}
		yield* buf
	},
	*append(upstream, op) {
		yield* upstream
		yield op.entry
	},
	*prepend(upstream, op) {
		yield op.entry
		yield* upstream
	},
	*concatAfter(upstream, op) {
		yield* upstream
		yield* op.other
	},
}

/**
 * Snapshot an `other` side into rows. `SyncQueryable` (which is itself
 * iterable) is probed via `toArray()` first — never spread directly, so its
 * pipeline runs instead of iterating op objects. Plain iterables yield fresh
 * iterators per pull; one-shot generators stream once (documented C# semantics).
 */
function isSyncQueryable<Entry>(other: unknown): other is SyncQueryable<Entry> {
	// NOTE: Node 22+ added `Iterator.prototype.toArray`, so generators answer to
	// the `toArray` sniff but are plain one-shot iterables. `where` discriminates
	// a real sync pipeline from an iterable with a native `toArray`.
	return (
		other != null &&
		typeof (other as SyncQueryable<Entry>).toArray === 'function' &&
		typeof (other as SyncQueryable<Entry>).where === 'function'
	)
}

/** A promise-returning queryable (async providers): `toArray` fn AND no sync iterator. */
function isAsyncQueryable<Entry>(other: unknown): other is Queryable<Entry> {
	return (
		other != null &&
		typeof (other as Queryable<Entry>).toArray === 'function' &&
		typeof (other as Iterable<Entry>)[Symbol.iterator] !== 'function'
	)
}

/** Whether the inner side shares this memory root's owner (same-context → native). */
function isSameMemOwner(outer: { owner: object }, inner: unknown): boolean {
	const owner = (inner as { owner?: unknown }).owner
	// Raw arrays/iterables carry no owner: same-context by definition (no
	// separate provider to read from).
	if (owner === undefined) return true
	return owner === outer.owner
}

/** Store-layer policies for a memory outer (singleton store + owner token). */
function memPoliciesOf(outer: { owner: object }): {
	owner: object
	policy: import('./join-spec').JoinAcrossPolicy | undefined
}[] {
	const rec = outer.owner as {
		joinAcrossPolicy?: import('./join-spec').JoinAcrossPolicy
	}
	return [{ owner: outer.owner, policy: rec?.joinAcrossPolicy }]
}

function toRows<Entry>(other: SyncQueryable<Entry> | IterableRoot<Entry>): Entry[] {
	assertReadableQueryable(other, 'set operation other')
	if (isSyncQueryable<Entry>(other)) return other.toArray()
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
	other: SyncQueryable<Entry> | IterableRoot<Entry>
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
function keySet<Entry>(other: SyncQueryable<Entry> | IterableRoot<Entry>): Set<string> {
	return new Set(toRows(other).map(stableKey))
}

/**
 * In-memory query root over any re-iterable `Iterable`.
 *
 * One-shot semantics (C# parity): a one-shot generator root streams on the first
 * terminal pull; a second terminal pull yields `[]` — the root is NOT memoized.
 * `range/repeat/empty` are re-iterable by construction (fresh iterator per pull).
 */
export class DirectQueryable<Entry> implements SyncQueryable<Entry> {
	readonly owner: object
	private bindings: Bindings = {}
	constructor(
		private root: Iterable<Entry>,
		private ops: ArrayOp<Entry>[] = [],
		owner?: object,
		bindings: Bindings = {}
	) {
		this.owner = owner ?? defaultMemOwner
		this.bindings = { ...bindings }
	}
	/** The in-memory root, for provider introspection/CUD discrimination. */
	get rootRef(): Iterable<Entry> {
		return this.root
	}
	*[Symbol.iterator](): Generator<Entry, void, void> {
		yield* this.execute()
	}
	private cloneWithOp(op: ArrayOp<Entry>): DirectQueryable<Entry> {
		return new DirectQueryable<Entry>(this.root, [...this.ops, op], this.owner, this.bindings)
	}
	/** Explicit bind: snapshot + last-wins merge; operators freeze run closures at composition. */
	bind(values: Record<string, number | string | boolean | null | undefined>): SyncQueryable<Entry> {
		const next = toBindings(values as Record<string, unknown>)
		return new DirectQueryable<Entry>(
			this.root,
			[...this.ops],
			this.owner,
			mergeBindings(this.bindings, next)
		)
	}
	/** Freeze one row-callback against the active snapshot (no-op when no binds). */
	protected freeze<T extends (row: never) => unknown>(run: T): T {
		if (Object.keys(this.bindings).length === 0) return run
		return freezeLambda(run as (...args: never[]) => unknown, this.bindings) as T
	}
	private execute(): Iterable<Entry> {
		let current: Iterable<Entry> = this.root
		for (const op of this.ops) {
			const { kind, ...payload } = op as { kind: ArrayOp<Entry>['kind'] } & Record<string, unknown>
			const handler = arrayOpHandlers[kind] as (
				upstream: Iterable<Entry>,
				op: Record<string, unknown>
			) => Iterable<Entry>
			current = handler(current, payload)
		}
		return current
	}
	where(predicate: Predicate<Entry>): SyncQueryable<Entry> {
		const filter = normalizeRequiredPredicate(predicate, 'where') as (row: never) => boolean
		return this.cloneWithOp({
			kind: 'where',
			predicate: this.freeze(filter) as (entry: Entry) => boolean,
		})
	}
	select<Output>(selector: (entry: Entry) => Output): SyncQueryable<Output> {
		const sel = this.freeze(selector as unknown as (row: never) => Output) as (
			entry: Entry
		) => Output
		const upstream = this.execute()
		function* mapped(): Generator<Output> {
			for (const row of upstream) yield sel(row)
		}
		return new DirectQueryable<Output>(mapped(), [], this.owner, this.bindings)
	}
	toArray(): Entry[] {
		return [...this.execute()]
	}
	first(predicate?: Predicate<Entry>): Entry {
		const filter = normalizeOptionalPredicate(predicate, 'first')
		const src = filter
			? (arrayOpHandlers.where(this.execute(), { predicate: filter }) as Iterable<Entry>)
			: this.execute()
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
		const src = filter
			? (arrayOpHandlers.where(this.execute(), { predicate: filter }) as Iterable<Entry>)
			: this.execute()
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
		const src = filter
			? (arrayOpHandlers.where(this.execute(), { predicate: filter }) as Iterable<Entry>)
			: this.execute()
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
	sequenceEqual(other: SyncQueryable<Entry> | IterableRoot<Entry>): boolean {
		const a = [...this.execute()]
		const b = toRows(other)
		if (a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) if (stableKey(a[i]) !== stableKey(b[i])) return false
		return true
	}
	concat(other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
		// Stays lazy: `other` is yielded at pull time (one-shot `other` consumed once).
		// Static guard: a write-only queryable is ineligible even though its rows
		// could be pulled lazily — composition must never consume a command.
		assertReadableQueryable(other, 'concat')
		if (isSyncQueryable<Entry>(other)) {
			return this.cloneWithOp({
				kind: 'concatAfter',
				other: other.toArray(),
			})
		}
		assertIterableRoot(other as Iterable<Entry>, 'concat other')
		return this.cloneWithOp({ kind: 'concatAfter', other: other as Iterable<Entry> })
	}
	union(other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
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
		return new DirectQueryable<Entry>(gen(), [], this.owner, this.bindings)
	}
	unionBy<Key>(
		other: SyncQueryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): SyncQueryable<Entry> {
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
		return new DirectQueryable<Entry>(gen(), [], this.owner, this.bindings)
	}
	intersect(other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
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
		return new DirectQueryable<Entry>(gen(), [], this.owner, this.bindings)
	}
	intersectBy<Key>(
		other: SyncQueryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): SyncQueryable<Entry> {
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
		return new DirectQueryable<Entry>(gen(), [], this.owner, this.bindings)
	}
	except(other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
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
		return new DirectQueryable<Entry>(gen(), [], this.owner, this.bindings)
	}
	exceptBy<Key>(
		other: SyncQueryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): SyncQueryable<Entry> {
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
		return new DirectQueryable<Entry>(gen(), [], this.owner, this.bindings)
	}
	distinctBy<Key>(keySelector: (entry: Entry) => Key): SyncQueryable<Entry> {
		return this.cloneWithOp({
			kind: 'distinctBy',
			key: this.freeze(keySelector as unknown as (row: never) => unknown) as (
				entry: Entry
			) => unknown,
		})
	}
	reverse(): SyncQueryable<Entry> {
		return this.cloneWithOp({ kind: 'reverse' })
	}
	append(entry: Entry): SyncQueryable<Entry> {
		return this.cloneWithOp({ kind: 'append', entry })
	}
	prepend(entry: Entry): SyncQueryable<Entry> {
		return this.cloneWithOp({ kind: 'prepend', entry })
	}
	skipWhile(predicate: Predicate<Entry>): SyncQueryable<Entry> {
		return this.cloneWithOp({
			kind: 'skipWhile',
			predicate: this.freeze(
				normalizeRequiredPredicate(predicate, 'skipWhile') as (row: never) => boolean
			) as (entry: Entry) => boolean,
		})
	}
	takeWhile(predicate: Predicate<Entry>): SyncQueryable<Entry> {
		return this.cloneWithOp({
			kind: 'takeWhile',
			predicate: this.freeze(
				normalizeRequiredPredicate(predicate, 'takeWhile') as (row: never) => boolean
			) as (entry: Entry) => boolean,
		})
	}
	skipLast(n: number): SyncQueryable<Entry> {
		validateIndexArg('skipLast', n)
		return this.cloneWithOp({ kind: 'skipLast', n })
	}
	takeLast(n: number): SyncQueryable<Entry> {
		validateIndexArg('takeLast', n)
		return this.cloneWithOp({ kind: 'takeLast', n })
	}
	chunk(size: number): SyncQueryable<Entry[]> {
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
		return new DirectQueryable<Entry[]>(out, [], this.owner, this.bindings)
	}
	zip<Other, Result>(
		other: SyncQueryable<Other> | IterableRoot<Other>,
		selector: (a: Entry, b: Other) => Result
	): SyncQueryable<Result> {
		const b = toRows(other)
		const out: Result[] = []
		const it = this.execute()[Symbol.iterator]()
		for (const y of b) {
			const n = it.next()
			if (n.done) break
			out.push(selector(n.value, y))
		}
		return new DirectQueryable<Result>(out, [], this.owner, this.bindings)
	}
	/**
	 * Sync-only (`SyncQueryable`): in-memory flat-map over a nested collection
	 * per row (`x.tags`). No relational form — the ORM equivalent is `join`
	 * (correlated) or `groupJoin` (grouped). Reach it via `syncQueryable`, or
	 * materialize first.
	 */
	selectMany<Output>(
		selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): SyncQueryable<Output> {
		function* flat(self: DirectQueryable<Entry>): Generator<Output> {
			for (const row of self.execute()) {
				const inner = selector(row)
				// Callback-produced sources are validated when yielded: a
				// write-only command must not flow into the flattened stream.
				assertReadableQueryable(inner, 'selectMany')
				const it: Iterable<Output> =
					inner instanceof DirectQueryable ? inner.toArray() : (inner as Iterable<Output>)
				yield* it
			}
		}
		return new DirectQueryable<Output>(flat(this), [], this.owner, this.bindings)
	}
	groupJoin<Inner, Key, Result>(
		inner: SyncQueryable<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): SyncQueryable<Result> {
		assertReadableQueryable(inner, 'groupJoin')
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
				yield result(
					o,
					new DirectQueryable<Inner>(
						grp,
						[],
						self.owner,
						((self as unknown as { bindings?: unknown }).bindings as never) ?? {}
					)
				)
			}
		}
		return new DirectQueryable<Result>(gen(), [], this.owner, this.bindings)
	}
	orderBy(selector: (entry: Entry) => any): SyncQueryable<Entry> {
		const kept = this.ops.filter((op) => op.kind !== 'order')
		return new DirectQueryable<Entry>(
			this.root,
			[
				...kept,
				{
					kind: 'order',
					orders: [
						{
							selector: this.freeze(selector as (row: never) => unknown) as (
								entry: Entry
							) => unknown,
							direction: 'asc',
						},
					],
				},
			],
			this.owner,
			this.bindings
		)
	}
	orderByDescending(selector: (entry: Entry) => any): SyncQueryable<Entry> {
		const kept = this.ops.filter((op) => op.kind !== 'order')
		return new DirectQueryable<Entry>(
			this.root,
			[
				...kept,
				{
					kind: 'order',
					orders: [
						{
							selector: this.freeze(selector as (row: never) => unknown) as (
								entry: Entry
							) => unknown,
							direction: 'desc',
						},
					],
				},
			],
			this.owner,
			this.bindings
		)
	}
	thenBy(selector: (entry: Entry) => any): SyncQueryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new DirectQueryable<Entry>(
				this.root,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [
							...last.orders,
							{
								selector: this.freeze(selector as (row: never) => unknown) as (
									entry: Entry
								) => unknown,
								direction: 'asc',
							},
						],
					},
				],
				this.owner,
				this.bindings
			)
		return this.cloneWithOp({
			kind: 'order',
			orders: [
				{
					selector: this.freeze(selector as (row: never) => unknown) as (entry: Entry) => unknown,
					direction: 'asc',
				},
			],
		})
	}
	thenByDescending(selector: (entry: Entry) => any): SyncQueryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new DirectQueryable<Entry>(
				this.root,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [
							...last.orders,
							{
								selector: this.freeze(selector as (row: never) => unknown) as (
									entry: Entry
								) => unknown,
								direction: 'desc',
							},
						],
					},
				],
				this.owner,
				this.bindings
			)
		return this.cloneWithOp({
			kind: 'order',
			orders: [
				{
					selector: this.freeze(selector as (row: never) => unknown) as (entry: Entry) => unknown,
					direction: 'desc',
				},
			],
		})
	}
	skip(n: number): SyncQueryable<Entry> {
		validateSkipTake('skip', n)
		return this.cloneWithOp({ kind: 'skip', n })
	}
	take(n: number): SyncQueryable<Entry> {
		validateSkipTake('take', n)
		return this.cloneWithOp({ kind: 'take', n })
	}
	distinct(): SyncQueryable<Entry> {
		return this.cloneWithOp({ kind: 'distinct' })
	}
	join<Inner, Key, Result>(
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
				} else if (kind === 'left') yield result(o, null)
			}
		}
		return new DirectQueryable<Result>(joined(), [], this.owner, this.bindings)
	}
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result
	): SyncQueryable<Result> {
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
				yield resultSelector(
					key,
					new DirectQueryable<Entry>(
						entries,
						[],
						self.owner,
						(self as unknown as { bindings?: Bindings }).bindings ?? {}
					)
				)
		}
		return new DirectQueryable<Result>(grouped(), [], this.owner, this.bindings)
	}
	aggregateBy<Key, Acc>(
		keySelector: (entry: Entry) => Key,
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc
	): SyncQueryable<{ key: Key; value: Acc }> {
		const groups = new Map<string, { key: Key; acc: Acc }>()
		for (const row of this.execute()) {
			const key = keySelector(row)
			const h = stableKey(key)
			const g = groups.get(h)
			if (g) g.acc = func(g.acc, row)
			else groups.set(h, { key, acc: func(structuredCloneSafe(seed), row) })
		}
		return new DirectQueryable<{ key: Key; value: Acc }>(
			[...groups.values()].map((g) => ({ key: g.key, value: g.acc })),
			[],
			this.owner,
			this.bindings
		)
	}
	defaultIfEmpty(dft?: Entry): SyncQueryable<Entry> {
		return this.cloneWithOp({ kind: 'defaultIfEmpty', dft, hasDefault: dft !== undefined })
	}
	order(): SyncQueryable<Entry> {
		return this.orderBy((x) => x as unknown as any)
	}
	orderDescending(): SyncQueryable<Entry> {
		return this.orderByDescending((x) => x as unknown as any)
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): SyncQueryable<{ key: Key; count: number }> {
		return this.groupBy(keySelector as (entry: Entry) => LxValue, (key, g) => ({
			key: key as unknown as Key,
			count: g.count(),
		})) as unknown as SyncQueryable<{ key: Key; count: number }>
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
	cast<Output>(fn: (entry: Entry) => Output): SyncQueryable<Output> {
		return this.select(fn)
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): SyncQueryable<Output> {
		return this.where(guard as unknown as Predicate<Entry>) as unknown as SyncQueryable<Output>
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
		const frozen = filter ? this.freeze(filter as (row: never) => boolean) : undefined
		if (!frozen) {
			const fast = this.rootLength()
			if (fast !== null) return fast
		}
		let total = 0
		for (const row of this.execute())
			if (!frozen || (frozen as (row: Entry) => boolean)(row)) total++
		return total
	}
	longCount(predicate?: Predicate<Entry>): number {
		const filter = asPredicate(normalizeOptionalPredicate(predicate, 'longCount'))
		return filter
			? this.count(this.freeze(filter as (row: never) => boolean) as Predicate<Entry>)
			: this.count()
	}
	sum(): number
	sum(selector: (entry: Entry) => number): number
	sum(selector?: (entry: Entry) => number): number {
		const sel = this.freeze(
			(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
		) as (row: Entry) => number
		let total = 0
		for (const row of this.execute()) total += sel(row)
		return total
	}
	avg(): number
	avg(selector: (entry: Entry) => number): number
	avg(selector?: (entry: Entry) => number): number {
		const sel = this.freeze(
			(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
		) as (row: Entry) => number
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
		const sel = this.freeze(
			(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
		) as (row: Entry) => number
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
		const sel = this.freeze(
			(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
		) as (row: Entry) => number
		let best: number | null = null
		for (const row of this.execute()) {
			const v = sel(row)
			if (best === null || v > best) best = v
		}
		if (best === null) throwEmpty('max')
		return best
	}
	minBy<Key>(keySelector: (entry: Entry) => Key): Entry | null {
		const sel = this.freeze(keySelector as unknown as (row: never) => unknown) as (
			entry: Entry
		) => Key
		let best: Entry | null = null
		let bestK: Key | null = null
		for (const row of this.execute()) {
			const k = sel(row)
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
		const sel = this.freeze(keySelector as unknown as (row: never) => unknown) as (
			entry: Entry
		) => Key
		let best: Entry | null = null
		let bestK: Key | null = null
		for (const row of this.execute()) {
			const k = sel(row)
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

export class MemQueryable<Entry> implements Queryable<Entry> {
	/** Wrap an existing sync pipeline without re-iterating (idempotent `from`). */
	static fromDirect<Entry>(source: SyncQueryable<Entry>): MemQueryable<Entry> {
		return new MemQueryable(source)
	}
	static from<Entry>(source: IterableRoot<Entry>, owner?: object): MemQueryable<Entry> {
		assertReadableQueryable(source, 'from')
		assertIterableRoot(source as Iterable<Entry>, 'from')
		return new MemQueryable(new DirectQueryable(source as Iterable<Entry>, [], owner))
	}
	/** Single owner store: delegated from the wrapped sync pipeline. */
	protected constructor(protected directSource: SyncQueryable<Entry>) {}
	get owner(): object {
		return this.directSource.owner
	}
	get syncQueryable(): SyncQueryable<Entry> {
		return this.directSource
	}
	bind(values: Record<string, number | string | boolean | null | undefined>): Queryable<Entry> {
		return new MemQueryable(this.directSource.bind(values))
	}
	where(p: Predicate<Entry>): Queryable<Entry> {
		return new MemQueryable(this.directSource.where(p))
	}
	select<Output>(s: (entry: Entry) => Output): Queryable<Output> {
		return new MemQueryable(this.directSource.select(s))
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
	sequenceEqual(o: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		assertReadableQueryable(o, 'sequenceEqual')
		// Async source: `toArray()` is a promise — but NOT a Node-22-generator-style
		// iterable with a native `toArray` (those aren't queryables; see `isSyncQueryable`).
		if (isAsyncQueryable(o))
			return ((o as Queryable<Entry>).toArray() as Promise<Entry[]>).then((rows) =>
				this.directSource.sequenceEqual(rows as IterableRoot<Entry>)
			)
		// Sync queryables expose SyncQueryable (direct `toArray()` rows).
		if (isSyncQueryable<Entry>(o)) {
			const rows: Entry[] = (o as SyncQueryable<Entry>).toArray()
			return Promise.resolve(this.directSource.sequenceEqual(rows))
		}
		return Promise.resolve(this.directSource.sequenceEqual(o as IterableRoot<Entry>))
	}
	concat(o: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.concat(rows))
	}
	union(o: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.union(rows))
	}
	unionBy<Key>(
		o: Queryable<Entry> | IterableRoot<Entry>,
		k: (entry: Entry) => Key
	): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.unionBy(rows, k))
	}
	intersect(o: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.intersect(rows))
	}
	intersectBy<Key>(
		o: Queryable<Entry> | IterableRoot<Entry>,
		k: (entry: Entry) => Key
	): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.intersectBy(rows, k))
	}
	except(o: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.except(rows))
	}
	exceptBy<Key>(
		o: Queryable<Entry> | IterableRoot<Entry>,
		k: (entry: Entry) => Key
	): Queryable<Entry> {
		return this.fromOther(o, (rows) => this.directSource.exceptBy(rows, k))
	}
	reverse(): Queryable<Entry> {
		return new MemQueryable(this.directSource.reverse())
	}
	distinctBy<Key>(k: (entry: Entry) => Key): Queryable<Entry> {
		return new MemQueryable(this.directSource.distinctBy(k))
	}
	zip<Other, Result>(
		o: Queryable<Other> | IterableRoot<Other>,
		s: (a: Entry, b: Other) => Result
	): Queryable<Result> {
		assertReadableQueryable(o, 'zip')
		// Sync sources (DirectQueryable / MemQueryable via `syncQueryable`); anything
		// else with a `toArray` fn that ISN'T a sync source is an async source — reject.
		// (Node 22 generators have a native `toArray` but no `where`: plain iterables.)
		if (isSyncQueryable(o)) {
			const maybeDirect = o as unknown as DirectQueryable<Other>
			return new MemQueryable((this.directSource as DirectQueryable<Entry>).zip(maybeDirect, s))
		}
		const maybeSync = (o as unknown as { syncQueryable?: SyncQueryable<Other> }).syncQueryable
		if (maybeSync)
			return new MemQueryable((this.directSource as DirectQueryable<Entry>).zip(maybeSync, s))
		if (isAsyncQueryable(o)) {
			throw new Error(
				'Array zip of an async Queryable is not supported: pass Other[] or a SubQueryable instead'
			)
		}
		return new MemQueryable(
			(this.directSource as DirectQueryable<Entry>).zip(o as IterableRoot<Other>, s)
		)
	}
	selectMany<Output>(
		s: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		const mapped = (row: Entry): SyncQueryable<Output> | Output[] | Iterable<Output> => {
			const r = s(row) as SyncQueryable<Output> | Output[] | Iterable<Output>
			assertReadableQueryable(r, 'selectMany')
			// Sync sources (incl. DirectQueryable) pass through; async sources with a
			// promise `toArray` reject. (Node 22 iterables with a native `toArray` but
			// no `where` are plain iterables, not sources.)
			if (isSyncQueryable<Output>(r)) return r
			if (
				r != null &&
				typeof (r as unknown as Queryable<Output>).toArray === 'function' &&
				isAsyncQueryable<Output>(r)
			) {
				if ((r as unknown as { syncQueryable?: SyncQueryable<Output> }).syncQueryable)
					return (r as unknown as { syncQueryable: SyncQueryable<Output> }).syncQueryable
				throw new Error(
					'Array selectMany of an async Queryable is not supported: pass Output[] or a SubQueryable instead'
				)
			}
			return r as Output[] | Iterable<Output>
		}
		return new MemQueryable(
			(this.directSource as DirectQueryable<Entry>).selectMany(
				mapped as (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
			)
		)
	}
	groupJoin<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		ok: (entry: Entry) => Key,
		ik: (inner: Inner) => Key,
		r: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		assertReadableQueryable(inner, 'groupJoin')
		// MemQueryable inners passthrough via `syncQueryable`; DirectQueryable IS sync;
		// async sources (promise toArray, not iterable w/ native toArray) reject.
		if (isSyncQueryable(inner))
			return new MemQueryable(
				(this.directSource as DirectQueryable<Entry>).groupJoin(
					inner as unknown as DirectQueryable<Inner>,
					ok,
					ik,
					r
				)
			)
		const maybeSync = (inner as unknown as { syncQueryable?: SyncQueryable<Inner> }).syncQueryable
		if (maybeSync)
			return new MemQueryable(
				(this.directSource as DirectQueryable<Entry>).groupJoin(maybeSync, ok, ik, r)
			)
		if (isAsyncQueryable(inner))
			throw new Error(
				'Array groupJoin of an async Queryable is not supported: pass Inner[] or a SubQueryable instead'
			)
		return new MemQueryable(
			(this.directSource as DirectQueryable<Entry>).groupJoin(
				inner as IterableRoot<Inner>,
				ok,
				ik,
				r
			)
		)
	}
	private fromOther(
		o: Queryable<Entry> | IterableRoot<Entry>,
		f: (rows: SyncQueryable<Entry> | IterableRoot<Entry>) => SyncQueryable<Entry>
	): MemQueryable<Entry> {
		assertReadableQueryable(o, 'set operation other')
		// Sync passthrough: DirectQueryable IS a SyncQueryable, and MemQueryable
		// exposes its pipeline via `syncQueryable`. (Checked first because Node 22+
		// generators natively have `toArray()` — see `isSyncQueryable`.)
		if ((o as unknown) instanceof DirectQueryable)
			return new MemQueryable(f(o as unknown as DirectQueryable<Entry>))
		const maybeSync = (o as unknown as { syncQueryable?: SyncQueryable<Entry> }).syncQueryable
		if (maybeSync) return new MemQueryable(f(maybeSync))
		if (isSyncQueryable<Entry>(o)) return new MemQueryable(f(o))
		// Async source: promise `toArray` with no sync iterator. (Node 22 iterables
		// with a *native* `toArray` still have `Symbol.iterator` — plain iterables.)
		if (isAsyncQueryable<Entry>(o))
			throw new Error(
				'Array set operation over an async Queryable is not supported: pass Entry[] or a SubQueryable instead'
			)
		assertIterableRoot(o as Iterable<Entry>, 'set operation other')
		return new MemQueryable(f(o as IterableRoot<Entry>))
	}
	orderBy(s: (entry: Entry) => any): Queryable<Entry> {
		return new MemQueryable(this.directSource.orderBy(s))
	}
	orderByDescending(s: (entry: Entry) => any): Queryable<Entry> {
		return new MemQueryable(this.directSource.orderByDescending(s))
	}
	thenBy(s: (entry: Entry) => any): Queryable<Entry> {
		return new MemQueryable(this.directSource.thenBy(s))
	}
	thenByDescending(s: (entry: Entry) => any): Queryable<Entry> {
		return new MemQueryable(this.directSource.thenByDescending(s))
	}
	skip(n: number): Queryable<Entry> {
		return new MemQueryable(this.directSource.skip(n))
	}
	take(n: number): Queryable<Entry> {
		return new MemQueryable(this.directSource.take(n))
	}
	distinct(): Queryable<Entry> {
		return new MemQueryable(this.directSource.distinct())
	}
	join<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		ok: (entry: Entry) => Key,
		ik: (inner: Inner) => Key,
		r: (outer: Entry, inner: Inner | null) => Result,
		modeOrOptions?: import('./join-spec').JoinMode
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
		const { mode } = normalizeJoinMode(modeOrOptions)
		if (!isSameMemOwner(this, inner)) {
			return resolveCrossSourceJoin<Entry, Inner, Key, Result>({
				outer: this,
				innerSource: inner,
				outerKey: ok,
				innerKey: ik,
				project: r,
				modeOrOptions,
				storePolicies: memPoliciesOf(this),
			})
		}
		if (isSyncQueryable(inner))
			return new MemQueryable<Result>(
				(this.directSource as DirectQueryable<Entry>).join(
					inner as unknown as DirectQueryable<Inner>,
					ok,
					ik,
					r,
					mode
				)
			)
		const maybeSync = (inner as unknown as { syncQueryable?: SyncQueryable<Inner> }).syncQueryable
		if (maybeSync)
			return new MemQueryable<Result>(
				(this.directSource as DirectQueryable<Entry>).join(maybeSync, ok, ik, r, mode)
			)
		if (isAsyncQueryable(inner))
			throw new Error(
				'Array join of an async Queryable is not supported: pass Inner[] or a SubQueryable instead'
			)
		return new MemQueryable<Result>(
			(this.directSource as DirectQueryable<Entry>).join(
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
		r: (key: Key, entries: SyncQueryable<Entry>) => Result
	): Queryable<Result> {
		return new MemQueryable<Result>(this.directSource.groupBy(k, r))
	}
	aggregateBy<Key, Acc>(
		k: (entry: Entry) => Key,
		s: Acc,
		f: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		return new MemQueryable(this.directSource.aggregateBy(k, s, f))
	}
	defaultIfEmpty(dft?: Entry): Queryable<Entry> {
		return new MemQueryable(this.directSource.defaultIfEmpty(dft))
	}
	order(): Queryable<Entry> {
		return new MemQueryable(this.directSource.order())
	}
	orderDescending(): Queryable<Entry> {
		return new MemQueryable(this.directSource.orderDescending())
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return new MemQueryable(this.directSource.countBy(keySelector))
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
	cast<Output>(fn: (entry: Entry) => Output): Queryable<Output> {
		return new MemQueryable(this.directSource.cast(fn))
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		return new MemQueryable(this.directSource.ofType(guard))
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
 * @param source - `Array`, `Set`, generator, `SyncQueryable`, or `Queryable` (strings rejected).
 * Queryables pass through (no double-wrap) — async ones via promise-`toArray`,
 * sync ones via their pipeline.
 * @returns lazy async-flavored `Queryable`
 * @throws when `source` is a string, nullish, or not iterable
 * @example
 * ```ts
 * const rows = await from(users).where((u) => u.age > 25).toArray()
 * ```
 */
export function from<Entry>(
	source: IterableRoot<Entry> | SyncQueryable<Entry> | Queryable<Entry>
): MemQueryable<Entry> {
	assertReadableQueryable(source, 'from')
	if (isAsyncQueryableLike(source)) return source as MemQueryable<Entry>
	if (isSyncQueryable(source)) return MemQueryable.fromDirect(source)
	return MemQueryable.from(source)
}

/** Async-flavored queryable: promise `toArray` fn, no sync iterator. */
function isAsyncQueryableLike<Entry>(source: unknown): source is Queryable<Entry> {
	return (
		source != null &&
		typeof (source as Queryable<Entry>).toArray === 'function' &&
		typeof (source as Iterable<Entry>)[Symbol.iterator] !== 'function'
	)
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
 * @returns lazy `Queryable<number>`
 * @throws when `start`/`count` are not integers or `count < 0`
 * @example
 * ```ts
 * range(1, 3).toArray() // [1, 2, 3]
 * ```
 */
export function range(start: number, count: number, owner?: object): Queryable<number> {
	if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0)
		throw new Error(`range(start, count) requires integers with count >= 0, got ${start}, ${count}`)
	return MemQueryable.from(rangeIterable(start, count), owner)
}
/**
 * Deferred constant repetition: `repeat('a', 2)` yields `'a', 'a'`.
 *
 * @param value - value to repeat
 * @param count - how many times (`>= 0`)
 * @param owner - provider provenance token (defaults to the shared memory owner)
 * @returns lazy `Queryable<T>`
 * @throws when `count` is not an integer `>= 0`
 * @example
 * ```ts
 * repeat('x', 2).toArray() // ['x', 'x']
 * ```
 */
export function repeat<T>(value: T, count: number, owner?: object): Queryable<T> {
	if (!Number.isInteger(count) || count < 0)
		throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
	return MemQueryable.from(repeatIterable(value, count), owner)
}
/**
 * Deferred empty sequence. Terminals resolve to `[]` / `0` / throw per operator
 * (`first` throws, `firstOrDefault` returns `null`).
 *
 * @param owner - provider provenance token (defaults to the shared memory owner)
 * @returns lazy empty `Queryable<T>`
 * @example
 * ```ts
 * empty<User>().toArray() // []
 * ```
 */
export function empty<T>(owner?: object): Queryable<T> {
	return MemQueryable.from<T>(emptyIterable as IterableRoot<T>, owner)
}
