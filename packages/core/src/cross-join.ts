// Deferred cross-source join `Queryable` (transparent-join-across 3.2).
import { type Bindings, freezeLambda, mergeBindings, toBindings } from './bindings'
import { installUnsupportedStubs } from './write-only-common'

const stubMethods = [
	'bind',
	'concat',
	'union',
	'unionBy',
	'intersect',
	'intersectBy',
	'except',
	'exceptBy',
	'distinctBy',
	'groupJoin',
	'selectMany',
	'orderBy',
	'orderByDescending',
	'thenBy',
	'thenByDescending',
	'order',
	'orderDescending',
	'join',
	'groupBy',
	'aggregateBy',
	'countBy',
	'cast',
	'ofType',
] as const

/** Op applied to resolved rows before serving a terminal. */
export type CrossJoinOp =
	| { kind: 'where'; run: (row: never) => boolean }
	| { kind: 'select'; run: (row: never) => unknown }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }
	| { kind: 'distinct' }
	| { kind: 'defaultIfEmpty'; dft?: unknown }

/** Deferred cross-source join root: rows resolve via the installed runner. */
export class DeferredCrossJoin<Entry> {
	readonly owner: object
	readonly entry?: Entry
	private rowsPromise: Promise<Entry[]> | null = null
	private failure: unknown = null
	private state: 'idle' | 'running' | 'completed' | 'failed' = 'idle'
	private ops: CrossJoinOp[] = []
	private bindings: Bindings = {}
	constructor(
		private readonly runRows: () => Promise<Entry[]>,
		owner?: object
	) {
		this.owner = owner ?? {}
	}
	private dispatch(): Promise<Entry[]> {
		if (this.state === 'completed' && this.rowsPromise) return this.rowsPromise
		if (this.state === 'failed') throw this.failure
		if (this.state === 'running' && this.rowsPromise) return this.rowsPromise
		this.state = 'running'
		this.rowsPromise = this.runRows().then(
			(rows) => {
				this.state = 'completed'
				return this.applyOps(rows)
			},
			(err) => {
				this.failure = err
				this.state = 'failed'
				throw err
			}
		)
		return this.rowsPromise
	}
	private applyOps(rows: Entry[]): Entry[] {
		let out: unknown[] = rows
		for (const op of this.ops) {
			if (op.kind === 'where') out = out.filter(op.run as (row: unknown) => boolean)
			else if (op.kind === 'select') out = out.map(op.run as (row: unknown) => unknown)
			else if (op.kind === 'skip') out = out.slice(op.n)
			else if (op.kind === 'take') out = out.slice(0, op.n)
			else if (op.kind === 'distinct') {
				const seen = new Set<string>()
				const kept: unknown[] = []
				for (const row of out) {
					const k = JSON.stringify(row)
					if (seen.has(k)) continue
					seen.add(k)
					kept.push(row)
				}
				out = kept
			} else if (out.length === 0 && op.dft !== undefined) out = [op.dft]
		}
		return out as Entry[]
	}
	private branching<R>(op: CrossJoinOp): DeferredCrossJoin<R> {
		const next = new DeferredCrossJoin<R>(() => this.dispatch() as unknown as Promise<R[]>)
		const child = next as unknown as { ops: CrossJoinOp[]; bindings: Bindings }
		child.bindings = { ...this.bindings }
		child.ops = [...this.ops, op]
		return next
	}
	bind(
		values: Record<string, number | string | boolean | null | undefined>
	): DeferredCrossJoin<Entry> {
		const next = toBindings(values as Record<string, unknown>)
		const out = new DeferredCrossJoin<Entry>(() => this.dispatch() as unknown as Promise<Entry[]>)
		const child = out as unknown as { ops: CrossJoinOp[]; bindings: Bindings }
		child.ops = [...this.ops]
		child.bindings = mergeBindings(this.bindings, next)
		return out
	}
	where(p: (entry: Entry) => boolean): DeferredCrossJoin<Entry> {
		const frozen =
			Object.keys(this.bindings).length === 0
				? p
				: (freezeLambda(p as (...a: never[]) => unknown, this.bindings) as (
						entry: Entry
					) => boolean)
		return this.branching({ kind: 'where', run: frozen as (row: never) => boolean })
	}
	select<O>(s: (entry: Entry) => O): DeferredCrossJoin<O> {
		const frozen =
			Object.keys(this.bindings).length === 0
				? s
				: (freezeLambda(s as (...a: never[]) => unknown, this.bindings) as (entry: Entry) => O)
		return this.branching({ kind: 'select', run: frozen as (row: never) => unknown })
	}
	skip(n: number): DeferredCrossJoin<Entry> {
		return this.branching({ kind: 'skip', n })
	}
	take(n: number): DeferredCrossJoin<Entry> {
		return this.branching({ kind: 'take', n })
	}
	distinct(): DeferredCrossJoin<Entry> {
		return this.branching({ kind: 'distinct' })
	}
	defaultIfEmpty(dft?: Entry): DeferredCrossJoin<Entry> {
		return this.branching({ kind: 'defaultIfEmpty', dft })
	}
	toArray(): Promise<Entry[]> {
		return this.dispatch().then((rows) => [...rows])
	}
	toList(): Promise<Entry[]> {
		return this.dispatch().then((rows) => [...rows])
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		for (const row of await this.dispatch()) yield row
	}
	private against<R>(fn: (rows: Entry[]) => R | Promise<R>): Promise<R> {
		return this.dispatch().then(fn)
	}
	first(p?: (e: Entry) => boolean): Promise<Entry> {
		return this.against((rows) => {
			for (const r of rows) if (!p || p(r)) return r
			throw new Error('Sequence contains no elements (first)')
		})
	}
	firstOrDefault(p?: ((e: Entry) => boolean) | null, d?: Entry | null): Promise<Entry | null> {
		return this.against((rows) => {
			for (const r of rows) if (!p || p(r)) return r
			return d ?? null
		})
	}
	single(p?: (e: Entry) => boolean): Promise<Entry> {
		return this.against((rows) => {
			let found: Entry | undefined
			let seen = false
			for (const r of rows) {
				if (p && !p(r)) continue
				if (seen) throw new Error('Sequence contains more than one element (single)')
				seen = true
				found = r
			}
			if (!seen) throw new Error('Sequence contains no elements (single)')
			return found as Entry
		})
	}
	singleOrDefault(p?: ((e: Entry) => boolean) | null, d?: Entry | null): Promise<Entry | null> {
		return this.against((rows) => {
			let found: Entry | null = null
			let seen = false
			for (const r of rows) {
				if (p && !p(r)) continue
				if (seen) throw new Error('Sequence contains more than one element (single)')
				seen = true
				found = r
			}
			return seen ? found : (d ?? null)
		})
	}
	last(p?: (e: Entry) => boolean): Promise<Entry> {
		return this.against((rows) => {
			let found: Entry | undefined
			let seen = false
			for (const r of rows) {
				if (p && !p(r)) continue
				seen = true
				found = r
			}
			if (!seen) throw new Error('Sequence contains no elements (last)')
			return found as Entry
		})
	}
	lastOrDefault(p?: ((e: Entry) => boolean) | null, d?: Entry | null): Promise<Entry | null> {
		return this.against((rows) => {
			let found: Entry | null = null
			let seen = false
			for (const r of rows) {
				if (p && !p(r)) continue
				seen = true
				found = r
			}
			return seen ? found : (d ?? null)
		})
	}
	elementAt(i: number): Promise<Entry> {
		return this.against((rows) => {
			if (!Number.isInteger(i) || i < 0 || i >= rows.length)
				throw new Error(`Index ${i} is out of range (elementAt)`)
			return rows[i]
		})
	}
	elementAtOrDefault(i: number, d?: Entry | null): Promise<Entry | null> {
		return this.against((rows) => rows[i] ?? d ?? null)
	}
	any(p?: (e: Entry) => boolean): Promise<boolean> {
		return this.against((rows) => (p ? rows.some(p) : rows.length > 0))
	}
	all(p: (e: Entry) => boolean): Promise<boolean> {
		return this.against((rows) => rows.every(p))
	}
	contains(v: Entry): Promise<boolean> {
		return this.against((rows) => rows.some((r) => JSON.stringify(r) === JSON.stringify(v)))
	}
	sequenceEqual(o: { toArray?: unknown } | Iterable<Entry>): Promise<boolean> {
		return this.against(async (rows) => {
			const raw = (o as { toArray?: unknown }).toArray
			const other: Entry[] =
				typeof raw === 'function'
					? ([...(await (raw as () => Promise<Entry[]>).call(o))] as Entry[])
					: [...(o as Iterable<Entry>)]
			if (rows.length !== other.length) return false
			return rows.every((r, idx) => JSON.stringify(r) === JSON.stringify(other[idx]))
		})
	}
	count(p?: (e: Entry) => boolean): Promise<number> {
		return this.against((rows) => (p ? rows.filter(p).length : rows.length))
	}
	longCount(p?: (e: Entry) => boolean): Promise<number> {
		return this.count(p)
	}
	sum(s?: (e: Entry) => number): Promise<number> {
		return this.against((rows) => {
			const sel = (s ?? ((r: Entry) => r as unknown as number)) as (r: Entry) => number
			let t = 0
			for (const r of rows) t += sel(r)
			return t
		})
	}
	avg(s?: (e: Entry) => number): Promise<number> {
		return this.against((rows) => {
			if (rows.length === 0) throw new Error('Sequence contains no elements (avg)')
			const sel = (s ?? ((r: Entry) => r as unknown as number)) as (r: Entry) => number
			let t = 0
			for (const r of rows) t += sel(r)
			return t / rows.length
		})
	}
	average(s?: (e: Entry) => number): Promise<number> {
		return this.avg(s)
	}
	min(s?: (e: Entry) => number): Promise<number> {
		return this.against((rows) => {
			if (rows.length === 0) throw new Error('Sequence contains no elements (min)')
			const sel = (s ?? ((r: Entry) => r as unknown as number)) as (r: Entry) => number
			let b: number | null = null
			for (const r of rows) {
				const v = sel(r)
				if (b === null || v < b) b = v
			}
			return b as number
		})
	}
	max(s?: (e: Entry) => number): Promise<number> {
		return this.against((rows) => {
			if (rows.length === 0) throw new Error('Sequence contains no elements (max)')
			const sel = (s ?? ((r: Entry) => r as unknown as number)) as (r: Entry) => number
			let b: number | null = null
			for (const r of rows) {
				const v = sel(r)
				if (b === null || v > b) b = v
			}
			return b as number
		})
	}

	minBy<K>(k: (e: Entry) => K): Promise<Entry | null> {
		return this.against((rows) => {
			let best: Entry | null = null
			let bestK: K | null = null
			for (const r of rows) {
				const v = k(r)
				const better =
					best === null || (v as unknown as number | string) < (bestK as unknown as number | string)
				if (better) {
					best = r
					bestK = v
				}
			}
			return best
		})
	}
	maxBy<K>(k: (e: Entry) => K): Promise<Entry | null> {
		return this.against((rows) => {
			let best: Entry | null = null
			let bestK: K | null = null
			for (const r of rows) {
				const v = k(r)
				const better =
					best === null || (v as unknown as number | string) > (bestK as unknown as number | string)
				if (better) {
					best = r
					bestK = v
				}
			}
			return best
		})
	}
	aggregate<A>(seed: A, f: (a: A, e: Entry) => A, r?: (a: A) => unknown): Promise<unknown> {
		return this.against((rows) => {
			let acc = seed
			for (const row of rows) acc = f(acc, row)
			return r ? r(acc) : acc
		})
	}
	toDictionary<K, E = Entry>(k: (e: Entry) => K, e?: (x: Entry) => E): Promise<Map<K, E>> {
		return this.against((rows) => {
			const out = new Map<K, E>()
			for (const row of rows) out.set(k(row), (e ? e(row) : row) as unknown as E)
			return out
		})
	}
	toLookup<K, E = Entry>(k: (e: Entry) => K, e?: (x: Entry) => E): Promise<Map<K, E[]>> {
		return this.against((rows) => {
			const out = new Map<K, E[]>()
			for (const row of rows) {
				const key = k(row)
				const v = (e ? e(row) : row) as unknown as E
				const g = out.get(key)
				if (g) g.push(v)
				else out.set(key, [v])
			}
			return out
		})
	}
	toHashSet(): Promise<Set<Entry>> {
		return this.against((rows) => {
			const seen = new Set<string>()
			const out = new Set<Entry>()
			for (const row of rows) {
				const key = JSON.stringify(row)
				if (seen.has(key)) continue
				seen.add(key)
				out.add(row)
			}
			return out
		})
	}
}

installUnsupportedStubs(DeferredCrossJoin.prototype, stubMethods)
