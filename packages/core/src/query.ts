import type { BindValue } from './bindings'
import type { LxValue } from './lx-types'
import { DbAtom, DbOperator, type DbValue, DbVariable } from './lx-types'

export type JoinKind = 'inner' | 'left'

/**
 * Non-string iterable accepted as an in-memory query root or set-op `other` side.
 * Strings are `Iterable<string>` but ambiguous (chars vs a single row): `from()`
 * rejects them at runtime — `split`/`spread` first. Any other `Iterable`
 * (`Array`, `Set`, generator, `SyncQueryable`) satisfies this.
 *
 * @example
 * ```ts
 * from([1, 2, 3]).toArray()        // ok
 * from(new Set([1, 2])).toArray()  // ok
 * // from("abc") — throws: split the string into rows first
 * ```
 */
export type IterableRoot<Entry> = Iterable<Entry> & { charAt?: never; split?: never }

/**
 * Runtime guard for {@link IterableRoot}: rejects strings, accepts other iterables.
 *
 * @param source - candidate root or set-op `other` side
 * @param op - operator name used in the thrown message (e.g. `'from'`)
 * @throws when `source` is a string, nullish, or lacks `Symbol.iterator`
 */
export function assertIterableRoot<Entry>(source: Iterable<Entry>, op: string): void {
	if (
		typeof source === 'string' ||
		source == null ||
		typeof source[Symbol.iterator] !== 'function'
	) {
		throw new Error(
			`${op}() accepts any non-string Iterable (Array, Set, generator): ` +
				`strings are ambiguous — split/spread them into rows first.`
		)
	}
}

export class InvalidOperationException extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'InvalidOperationException'
	}
}

/**
 * Throw `InvalidOperationException` for an empty sequence.
 *
 * @param op - operator name in the message, e.g. `'first'`
 * @returns never — always throws
 * @throws {InvalidOperationException} `Sequence contains no elements (op)`
 */
export function throwEmpty(op: string): never {
	throw new InvalidOperationException(`Sequence contains no elements (${op})`)
}
/** Throws when a single-row operator sees a second row.
 *
 * @param op - operator name in the message, e.g. `'single'`
 * @returns never — always throws
 * @throws {InvalidOperationException} `Sequence contains more than one element (op)`
 */
export function throwMoreThanOne(op: string): never {
	throw new InvalidOperationException(`Sequence contains more than one element (${op})`)
}
/**
 * Throw `InvalidOperationException` for an out-of-range positional access.
 *
 * @param index - the rejected index
 * @returns never — always throws
 * @throws {InvalidOperationException} `Index N is out of range (elementAt)`
 */
export function throwOutOfRange(index: number): never {
	throw new InvalidOperationException(`Index ${index} is out of range (elementAt)`)
}
/**
 * Validate a non-negative integer operator argument (`skip`/`take`/`elementAt`/…).
 *
 * @param name - operator name in the message, e.g. `'skip'`
 * @param n - the argument to validate
 * @throws when `n` is not a non-negative integer
 */
export function validateIndexArg(name: string, n: number): void {
	if (!Number.isInteger(n) || n < 0) {
		throw new Error(`${name}(n) requires a non-negative integer, got ${n}`)
	}
}
/** JSON with sorted keys: `{b:1,a:2}` and `{a:2,b:1}` hash identically.
 * Value-equality for set ops / `distinct` / `contains` / `sequenceEqual`.
 *
 * @param value - any row, key, or scalar
 * @returns canonical JSON string used as a hash key
 * @example
 * ```ts
 * stableKey({ b: 1, a: 2 }) === stableKey({ a: 2, b: 1 }) // true
 * ```
 */
export function stableKey(value: unknown): string {
	if (value === null || typeof value !== 'object') {
		return JSON.stringify(value) ?? 'undefined'
	}
	if (Array.isArray(value)) {
		return `[${value.map(stableKey).join(',')}]`
	}
	const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0
	)
	return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableKey(v)}`).join(',')}}`
}

/** Element accessors mirror C#: throwing variants vs OrDefault (dft ?? null). */
export type Await<Async extends boolean, T> = Async extends true ? Promise<T> : T
/** Same flavour as the receiver: `Queryable` when async, `SyncQueryable` when sync. */
export type SameFlavor<Async extends boolean, T> = Async extends true
	? Queryable<T>
	: SyncQueryable<T>

/**
 * Unary read predicate: a callback or a partial-object example.
 *
 * Object form AND-matches its own enumerable string fields (`undefined`
 * omitted, `null` matches only `null`, otherwise `stableKey` value-equality),
 * consistent with CUD `Match`. `{}` (or undefined-only) matches every row.
 * Field names are literal top-level keys — including names containing dots.
 * Inputs are snapshotted at composition/terminal time so later mutation of
 * the example object cannot change a deferred query.
 *
 * The object half is only offered for non-array entries: `Partial` over an
 * array collapses to the array itself, which would both accept nonsense
 * (`where([1, 2])`) and break `Queryable<X>` → `Queryable<unknown>`
 * assignability through `chunk()` (`SyncQueryable<Entry[]>`). Array and
 * scalar rows keep the callback form.
 *
 * @example
 * ```ts
 * where({ name: 'Ada', active: true })
 * first({ id: 1 })
 * ```
 */
export type Predicate<Entry> = [Entry] extends [readonly unknown[]]
	? (entry: Entry) => boolean
	: ((entry: Entry) => boolean) | Partial<Entry>

/** Clone one partial value so composition-time capture survives later mutation. */
function clonePartialValue<T>(value: T): T {
	if (value !== null && typeof value === 'object') {
		const sc = (globalThis as { structuredClone?: <V>(v: V) => V }).structuredClone
		if (typeof sc === 'function') {
			try {
				return sc(value)
			} catch {
				// fall through to JSON clone
			}
		}
		return JSON.parse(JSON.stringify(value)) as T
	}
	return value
}

/**
 * Snapshot a partial predicate's defined own enumerable string fields,
 * cloning values so later mutation cannot change the composed query.
 * `undefined` values are omitted; `null` is preserved (matches only null).
 */
export function snapshotPartial<Entry>(partial: Partial<Entry>): [string, unknown][] {
	if (partial === null || typeof partial !== 'object') return []
	const out: [string, unknown][] = []
	for (const [key, value] of Object.entries(partial as Record<string, unknown>)) {
		if (value === undefined) continue
		out.push([key, clonePartialValue(value)])
	}
	return out
}

/**
 * Local matcher for a snapshotted partial: conjunction over literal
 * top-level fields, `null` matching only `null`, otherwise `stableKey`
 * value-equality. Empty snapshots match every row.
 */
export function matchesSnapshot<Entry>(
	row: Entry,
	snapshot: ReadonlyArray<readonly [string, unknown]>
): boolean {
	for (const [key, wanted] of snapshot) {
		const actual =
			row !== null && typeof row === 'object' ? (row as Record<string, unknown>)[key] : undefined
		if (wanted === null) {
			if (actual !== null) return false
			continue
		}
		if (stableKey(actual) !== stableKey(wanted)) return false
	}
	return true
}

/**
 * Normalize an optional unary predicate: `null`/`undefined` → `undefined`
 * (unfiltered), functions pass through, partial objects compile to a
 * snapshot matcher. Anything else throws.
 */
export function normalizeOptionalPredicate<Entry>(
	predicate?: Predicate<Entry> | null,
	op = 'predicate'
): ((entry: Entry) => boolean) | undefined {
	if (predicate === undefined || predicate === null) return undefined
	if (typeof predicate === 'function') return predicate as (entry: Entry) => boolean
	if (typeof predicate === 'object') {
		const snap = snapshotPartial(predicate as Partial<Entry>)
		return (row: Entry) => matchesSnapshot(row, snap)
	}
	throw new Error(`${op} must be a function or a partial object`)
}

/**
 * Normalize a required unary predicate: functions pass through, partial
 * objects compile to a snapshot matcher. `null`/`undefined`/other throws.
 */
export function normalizeRequiredPredicate<Entry>(
	predicate: Predicate<Entry>,
	op = 'predicate'
): (entry: Entry) => boolean {
	if (typeof predicate === 'function') return predicate as (entry: Entry) => boolean
	if (predicate !== null && typeof predicate === 'object') {
		const snap = snapshotPartial(predicate as Partial<Entry>)
		return (row: Entry) => matchesSnapshot(row, snap)
	}
	throw new Error(`${op} must be a function or a partial object`)
}

/** Whether a partial value can be bound as a SQL/equality comparison operand. */
export function isSupportedPartialValue(value: unknown): value is number | string | boolean | null {
	if (value === null) return true
	const t = typeof value
	return t === 'number' || t === 'string' || t === 'boolean'
}

/**
 * Lower a snapshotted partial to `DbValue` IR for SQL/IndexedDB providers:
 * conjunction of `=` (or `isNull` for null) over literal column names.
 * Empty snapshots lower to `DbAtom(true)` (match every row).
 * @throws on structured values (objects/arrays) that SQL cannot compare reliably.
 */
export function snapshotToDbValue(snapshot: ReadonlyArray<readonly [string, unknown]>): DbValue {
	if (snapshot.length === 0) return new DbAtom(true)
	const leaves: DbValue[] = snapshot.map(([field, value]) => {
		const column = new DbVariable(field, {})
		if (value === null) return new DbOperator('isNull', column)
		if (isSupportedPartialValue(value)) return new DbOperator('=', column, new DbAtom(value))
		throw new Error(
			`Unsupported partial predicate value for field '${field}': only number, string, boolean, and null can be compared; got ${Array.isArray(value) ? 'array' : typeof value}.`
		)
	})
	if (leaves.length === 1) return leaves[0] as DbValue
	return new DbOperator('&&', ...leaves)
}

/**
 * Lower a partial-object predicate to `DbValue` IR with composition-time
 * capture: snapshots (and clones) inputs before lowering, so later mutation
 * cannot change the composed query.
 */
export function partialToDbValue<Entry>(partial: Partial<Entry>): DbValue {
	return snapshotToDbValue(snapshotPartial(partial))
}

/**
 * Normalize an optional unary predicate to its `DbValue` IR plus emptiness:
 * `null`/`undefined` → `undefined` (unfiltered), functions compile via
 * `parsePredicate`, partial objects lower via {@link partialToDbValue} with
 * capture. Empty objects lower to `DbAtom(true)`; callers compiling `where`
 * should skip emitting a condition, while `all()` negation must treat it as
 * a counterexample-free (vacuous) match.
 */
export function normalizePredicateToDbValue<Entry>(
	predicate: Predicate<Entry> | null | undefined,
	parseFn: (fn: (entry: Entry) => boolean) => DbValue,
	op = 'predicate'
): DbValue | undefined {
	if (predicate === undefined || predicate === null) return undefined
	if (typeof predicate === 'function') return parseFn(predicate as (entry: Entry) => boolean)
	if (typeof predicate === 'object') return partialToDbValue(predicate as Partial<Entry>)
	throw new Error(`${op} must be a function or a partial object`)
}

/**
 * Reinterpret a normalized optional filter as its source predicate: the
 * normalizer passes functions through unchanged and compiles objects to an
 * equivalent matcher, so the filter satisfies `Predicate<Entry>` for
 * follow-up calls (e.g. an `OrDefault` wrapper delegating to its throwing
 * variant after validation). The conditional in `Predicate` (function-only
 * for array entries) is opaque to the checker for generic `Entry`; the
 * runtime validation in the normalizer is what makes this sound.
 */
export function asPredicate<Entry>(
	filter: ((entry: Entry) => boolean) | undefined
): Predicate<Entry> | undefined {
	return filter as unknown as Predicate<Entry> | undefined
}

/** Single shape shared by async (`Queryable`) and sync (`SyncQueryable`) sequences.
 * `Async=true` awaits terminals; `Async=false` returns values directly.
 * Group inners stay `SyncQueryable` in both flavours: the selector is compiled (Knex) or run inline (Array), never awaited.
 *
 * Sequence ops over *iteration order* live here too (`append`, `prepend`,
 * `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk`, `zip`,
 * `reverse`, `selectMany`): they preserve the receiver's flavor (sync
 * terminals stay plain, async stay promised). Memory implements them;
 * remote providers preserve supported translations (e.g. ordered
 * `reverse()` flips the ORDER BY chain) and reject the rest explicitly
 * at invocation — no implicit materialization. Third-party `Queryable`
 * implementers MUST provide every member or an explicit rejection stub;
 * the shared `unsupportedSequence(op, provider)` helper names both. */
interface QueryableShape<Entry, Async extends boolean, Self> {
	/** Opaque provider provenance for this query root and its derived views.
	 * Read-only queryables expose this as `object`; writable sources
	 * (`WriteTarget`) narrow it to the owning `CUD` executor. Managed once
	 * per root (delegated from the wrapped pipeline) — never re-stored. */
	readonly owner: object
	/** Type-only entry witness shared by query and writable sources. */
	readonly entry?: Entry
	/**
	 * Bind closure values for remotely compiled lambdas: `.bind({ k }).where((e) => e.x > k)`.
	 *
	 * Bind FIRST — before the first operator that mentions the names. Values
	 * snapshot at the call, frozen for the rest of the chain: mutating the
	 * outer variable later (`k = 2`) changes nothing on any provider — mem,
	 * sync, knex, IDB and sheets all observe the frozen value (mem/sync freeze
	 * run closures at composition; knex/IDB/sheets lower bound identifiers to
	 * `?` parameters). A `bind` MUST precede its first use: parsing a free
	 * identifier with no active binding throws the free-identifier diagnostic
	 * with a "did you forget `.bind` before this operator?" hint.
	 *
	 * Lambda parameters shadow bind keys (standard JS scoping); the `lq`
	 * compiler rejects a bind key colliding with a visible range/`let` name.
	 * Shorthand (`.bind({ k })`) is the documented convention; aliasing
	 * (`.bind({ v: k })`) binds identically under its written key — the runtime
	 * object carries no spelling of how it was written. Typos fail at parse
	 * time with the free-identifier hint naming the missing key.
	 * Collections (`readonly (number|string|boolean|null)[]`, `ReadonlySet`)
	 * bind alongside scalars for membership receivers.
	 */
	bind(values: Record<string, BindValue>): Self
	where(predicate: Predicate<Entry>): Self
	select<Output>(selector: (entry: Entry) => Output): SameFlavor<Async, Output>
	toArray(): Await<Async, Entry[]>
	/** Row-by-row iteration without full buffering (cursor on remote providers). */
	first(predicate?: Predicate<Entry>): Await<Async, Entry>
	firstOrDefault(
		predicate?: Predicate<Entry> | null,
		dft?: Entry | null
	): Await<Async, Entry | null>
	single(predicate?: Predicate<Entry>): Await<Async, Entry>
	singleOrDefault(
		predicate?: Predicate<Entry> | null,
		dft?: Entry | null
	): Await<Async, Entry | null>
	last(predicate?: Predicate<Entry>): Await<Async, Entry>
	lastOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Await<Async, Entry | null>
	elementAt(index: number): Await<Async, Entry>
	elementAtOrDefault(index: number, dft?: Entry | null): Await<Async, Entry | null>
	any(predicate?: Predicate<Entry>): Await<Async, boolean>
	all(predicate: Predicate<Entry>): Await<Async, boolean>
	contains(value: Entry): Await<Async, boolean>
	sequenceEqual(other: Self | IterableRoot<Entry>): Await<Async, boolean>
	unionBy<Key>(other: Self | IterableRoot<Entry>, keySelector: (entry: Entry) => Key): Self
	intersect(other: Self | IterableRoot<Entry>): Self
	intersectBy<Key>(other: Self | IterableRoot<Entry>, keySelector: (entry: Entry) => Key): Self
	except(other: Self | IterableRoot<Entry>): Self
	exceptBy<Key>(other: Self | IterableRoot<Entry>, keySelector: (entry: Entry) => Key): Self
	distinctBy<Key>(keySelector: (entry: Entry) => Key): Self
	concat(other: Self | IterableRoot<Entry>): Self
	union(other: Self | IterableRoot<Entry>): Self
	groupJoin<Inner, Key, Result>(
		inner: SameFlavor<Async, Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SameFlavor<false, Inner>) => Result
	): SameFlavor<Async, Result>
	orderBy(selector: (entry: Entry) => any): Self
	orderByDescending(selector: (entry: Entry) => any): Self
	thenBy(selector: (entry: Entry) => any): Self
	thenByDescending(selector: (entry: Entry) => any): Self
	skip(n: number): Self
	take(n: number): Self
	/** Reverse iteration order. SQL providers flip a present `ORDER BY` chain in one statement; unordered reversal rejects explicitly there. */
	reverse(): Self
	/** Append one element at the end (duplicates kept, source untouched). Memory/`mem-sequence`; remote providers reject explicitly. */
	append(entry: Entry): Self
	/** Prepend one element at the start (duplicates kept, source untouched). Memory/`mem-sequence`; remote providers reject explicitly. */
	prepend(entry: Entry): Self
	/** Skip the contiguous leading run satisfying `predicate`. Memory/`mem-sequence`; remote providers reject explicitly. */
	skipWhile(predicate: Predicate<Entry>): Self
	/** Take the contiguous leading run satisfying `predicate`. Memory/`mem-sequence`; remote providers reject explicitly. */
	takeWhile(predicate: Predicate<Entry>): Self
	/** Drop the last `n` elements. Memory/`mem-sequence`; remote providers reject explicitly. */
	skipLast(n: number): Self
	/** Keep only the last `n` elements. Memory/`mem-sequence`; remote providers reject explicitly. */
	takeLast(n: number): Self
	/** Group consecutive elements into chunks of `size` (last may be short). Memory/`mem-sequence`; remote providers reject explicitly. */
	chunk(size: number): SameFlavor<Async, Entry[]>
	/**
	 * Pair elements positionally with `other` (shorter side wins); the
	 * result element is `selector(a, b)`. Secondary input keeps the
	 * existing sync contract: a sync queryable or plain iterable — async
	 * secondary sources/async callbacks are not accepted on memory.
	 * Memory/`mem-sequence`; remote providers reject explicitly.
	 */
	zip<Other, Result>(
		other: SyncQueryable<Other> | IterableRoot<Other>,
		selector: (a: Entry, b: Other) => Result
	): SameFlavor<Async, Result>
	distinct(): Self
	join<Inner, Key, Result>(
		inner: SameFlavor<Async, Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		mode?: import('./join-spec').JoinMode
	): SameFlavor<Async, Result>
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SameFlavor<false, Entry>) => Result,
		/** Filter groups before projection; SQL providers lower this to HAVING. */
		having?: (key: Key, entries: SameFlavor<false, Entry>) => boolean
	): SameFlavor<Async, Result>
	/**
	 * In-memory flat-map over a nested collection per row (`x.tags`).
	 * Memory-only: SQL providers throw (no nested table per row — use `join`
	 * or materialize with `toArray()` first).
	 */
	selectMany<Output>(
		selector: (entry: Entry) => SameFlavor<false, Output> | Output[] | Iterable<Output>
	): SameFlavor<Async, Output>
	/**
	 * Keyed fold. SQL engines can only fold `SUM/COUNT/AVG/MIN/MAX` server-side;
	 * an arbitrary `func` needs the grouped aggregates downloaded first.
	 * TODO(compute-at-home): lower to `groupBy` + aggregates, run `func` client-side.
	 */
	aggregateBy<Key, Acc>(
		keySelector: (entry: Entry) => Key,
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc
	): SameFlavor<Async, { key: Key; value: Acc }>
	defaultIfEmpty(dft?: Entry): Self
	/** Natural order — scalars only (`ORDER BY value`). Object rows have no
	 * default order: project a key first (`orderBy(u => u.age)`). */
	order(): Self
	/** Natural descending order — scalars only, see `order()`. */
	orderDescending(): Self
	countBy<Key>(keySelector: (entry: Entry) => Key): SameFlavor<Async, { key: Key; count: number }>
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Await<Async, Map<Key, Element>>
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Await<Async, Map<Key, Element[]>>
	toHashSet(): Await<Async, Set<Entry>>
	toList(): Await<Async, Entry[]>
	cast<Output>(fn: (entry: Entry) => Output): SameFlavor<Async, Output>
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): SameFlavor<Async, Output>
	count(predicate?: Predicate<Entry>): Await<Async, number>
	longCount(predicate?: Predicate<Entry>): Await<Async, number>
	/** `sum()` with no selector folds the row itself — number rows only
	 * (`sum(u => u)` is the same call). A non-number selector return is a
	 * type error on every provider, not a Knex-only runtime throw. */
	sum(): Await<Async, number>
	sum(selector: (entry: Entry) => number): Await<Async, number>
	avg(): Await<Async, number>
	avg(selector: (entry: Entry) => number): Await<Async, number>
	average(): Await<Async, number>
	average(selector: (entry: Entry) => number): Await<Async, number>
	min(): Await<Async, number>
	min(selector: (entry: Entry) => number): Await<Async, number>
	max(): Await<Async, number>
	max(selector: (entry: Entry) => number): Await<Async, number>
	minBy<Key>(keySelector: (entry: Entry) => Key): Await<Async, Entry | null>
	maxBy<Key>(keySelector: (entry: Entry) => Key): Await<Async, Entry | null>
	aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc,
		resultSelector?: (acc: Acc) => any
	): Await<Async, any>
}
export type EntryOf<Source extends { readonly entry?: unknown }> = Exclude<
	Source['entry'],
	undefined
>

export interface Queryable<Entry> extends QueryableShape<Entry, true, Queryable<Entry>> {
	/** Row-by-row iteration without full buffering (cursor on remote providers). */
	[Symbol.asyncIterator](): AsyncIterator<Entry, void, void> | AsyncGenerator<Entry, void, void>
}
/**
 * Sync-flavoured view of the shared {@link QueryableShape}: plain-value
 * terminals, iteration via `Symbol.iterator` (on the concrete pipeline).
 * Sequence operators are shared with the async flavor — only terminal
 * execution differs.
 */
export interface SyncQueryable<Entry> extends QueryableShape<Entry, false, SyncQueryable<Entry>> {}
export type Ordering<Entry> = { selector: (entry: Entry) => any; direction: 'asc' | 'desc' }
export function compareBy<Entry>(a: Entry, b: Entry, orders: Ordering<any>[]): number {
	for (const { selector, direction } of orders) {
		const av = selector(a)
		const bv = selector(b)
		const c = av < bv ? -1 : av > bv ? 1 : 0
		if (c !== 0) return direction === 'asc' ? c : -c
	}
	return 0
}
export interface QueryProvider {
	/**
	 * Provider entry point. The parameter is `never` so each provider narrows
	 * it: the in-memory provider accepts any {@link IterableRoot} (Array, Set,
	 * generator — never `string`); table-bound providers (Knex) take a table
	 * name. Method bivariance keeps both assignable here.
	 */
	from<Entry>(source: never): Queryable<Entry>
	range(start: number, count: number): Queryable<number>
	repeat<T>(value: T, count: number): Queryable<T>
	empty<T>(): Queryable<T>
}
/** Shared `OrDefault` helpers + throw-stubs, formerly on `AQueryable`.
 * Providers implement `Queryable` directly and call these — no inheritance,
 * no `protected source: any`, no `get knex()` leak into core. */
export function firstOrDefaultImpl<Entry>(
	source: Pick<Queryable<Entry>, 'first'>,
	predicate?: Predicate<Entry> | null,
	dft?: Entry | null
): Promise<Entry | null> {
	try {
		const p = asPredicate(normalizeOptionalPredicate(predicate, 'firstOrDefault'))
		return (p ? source.first(p) : source.first()).catch(() => dft ?? null)
	} catch {
		return Promise.resolve(dft ?? null)
	}
}

export function singleOrDefaultImpl<Entry>(
	source: Pick<Queryable<Entry>, 'single'>,
	predicate?: Predicate<Entry> | null,
	dft?: Entry | null
): Promise<Entry | null> {
	try {
		const p = asPredicate(normalizeOptionalPredicate(predicate, 'singleOrDefault'))
		return (p ? source.single(p) : source.single()).catch((e) => {
			if (e instanceof InvalidOperationException && e.message.includes('more than one')) throw e
			return dft ?? null
		})
	} catch (e) {
		if (e instanceof InvalidOperationException && e.message.includes('more than one')) throw e
		return Promise.resolve(dft ?? null)
	}
}

export function lastOrDefaultImpl<Entry>(
	source: Pick<Queryable<Entry>, 'last'>,
	predicate?: Predicate<Entry> | null,
	dft?: Entry | null
): Promise<Entry | null> {
	try {
		const p = asPredicate(normalizeOptionalPredicate(predicate, 'lastOrDefault'))
		return (p ? source.last(p) : source.last()).catch(() => dft ?? null)
	} catch {
		return Promise.resolve(dft ?? null)
	}
}

export function elementAtOrDefaultImpl<Entry>(
	source: Pick<Queryable<Entry>, 'elementAt'>,
	index: number,
	dft?: Entry | null
): Promise<Entry | null> {
	try {
		return source.elementAt(index).catch(() => dft ?? null)
	} catch {
		return Promise.resolve(dft ?? null)
	}
}

/** One-shot throw-stub for provider-unsupported `Queryable` members. */
export function unsupported(op: string): never {
	throw new Error(`${op} is not supported by this provider: materialize with toArray() first`)
}

/**
 * Throw the explicit unsupported-sequence diagnostic for `op` on
 * `provider`: names both, advises explicit materialization followed by
 * local querying, and never fetches implicitly (call before any I/O).
 * Provider rejection stubs are one-liners: `append() { return unsupportedSequence('append', 'Knex') }`.
 */
export function unsupportedSequence(op: string, provider: string): never {
	throw new Error(
		`${op}() is not supported on ${provider}: materialize with toArray() first and query the rows locally`
	)
}

/**
 * Build a `Map` from rows, last-wins on duplicate keys.
 * Shared by every `toDictionary` (sync + async, memory + SQL): providers only
 * supply already-materialized `rows`, so sync/async and `execute()` vs
 * `toArray()` vs `rows()` differences stay at the call site.
 *
 * @param rows - materialized rows to index
 * @param keySelector - key per row
 * @param elementSelector - value per row (defaults to the row itself)
 * @returns `Map` preserving first-seen key order, last value wins
 * @example
 * ```ts
 * buildDictionary([{ id: 1 }], (u) => u.id) // Map { 1 => { id: 1 } }
 * ```
 */
export function buildDictionary<Entry, Key, Element = Entry>(
	rows: Iterable<Entry>,
	keySelector: (entry: Entry) => Key,
	elementSelector?: (entry: Entry) => Element
): Map<Key, Element> {
	const out = new Map<Key, Element>()
	for (const row of rows) {
		out.set(keySelector(row), (elementSelector ? elementSelector(row) : row) as unknown as Element)
	}
	return out
}

/**
 * Build a `Map` of key to row-group, preserving first-seen key order.
 * Shared by every `toLookup`: providers only supply already-materialized `rows`.
 *
 * @param rows - materialized rows to group
 * @param keySelector - group key per row
 * @param elementSelector - value per row (defaults to the row itself)
 * @returns `Map` of key to its rows in encounter order
 * @example
 * ```ts
 * buildLookup(users, (u) => u.dept) // Map { 'HR' => [...], 'IT' => [...] }
 * ```
 */
export function buildLookup<Entry, Key, Element = Entry>(
	rows: Iterable<Entry>,
	keySelector: (entry: Entry) => Key,
	elementSelector?: (entry: Entry) => Element
): Map<Key, Element[]> {
	const out = new Map<Key, Element[]>()
	for (const row of rows) {
		const k = keySelector(row)
		const v = (elementSelector ? elementSelector(row) : row) as unknown as Element
		const g = out.get(k)
		if (g) g.push(v)
		else out.set(k, [v])
	}
	return out
}

/**
 * Build a value-equality `Set` from rows (`stableKey`, not reference equality).
 * Shared by every `toHashSet`: providers only supply already-materialized `rows`.
 *
 * @param rows - materialized rows to dedupe
 * @returns `Set` of first-seen rows by value equality
 * @example
 * ```ts
 * buildHashSet([{ a: 1 }, { a: 1 }]) // Set with one row
 * ```
 */
export function buildHashSet<Entry>(rows: Iterable<Entry>): Set<Entry> {
	const seen = new Set<string>()
	const out = new Set<Entry>()
	for (const row of rows) {
		const k = stableKey(row)
		if (seen.has(k)) continue
		seen.add(k)
		out.add(row)
	}
	return out
}
