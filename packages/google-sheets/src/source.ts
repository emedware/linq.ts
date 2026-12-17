// Deferred Sheets queryable: fetch at terminal, delegate to mem pipeline.

import type {
	IterableRoot,
	LxValue,
	Predicate,
	Queryable,
	SyncQueryable,
} from '@linq.ts/core/provide'
import {
	assertReadableQueryable,
	type Bindings,
	type BindValue,
	buildDictionary,
	buildHashSet,
	buildLookup,
	DirectQueryable,
	elementAtOrDefaultImpl,
	firstOrDefaultImpl,
	freezeLambda,
	lastOrDefaultImpl,
	mergeBindings,
	normalizeJoinMode,
	normalizeOptionalPredicate,
	normalizeRequiredPredicate,
	type PipelineOp,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	partialToDbValue,
	pipelineHandlers,
	resolveCrossSourceJoin,
	singleOrDefaultImpl,
	stableKey,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	toBindings,
	unsupportedSequence,
	validateIndexArg,
} from '@linq.ts/core/provide'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-set'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'
import '@linq.ts/core/mem-aggregate'
import '@linq.ts/core/mem-sequence'
import { decodeCell } from './decode'
import type { DiscoveryCache } from './discovery'
import { resolveTable } from './discovery'
import { mapTransportError, withReadBackoff } from './errors'
import type { SheetsOp } from './ops'
import { materializeOther } from './ops'
import type {
	GoogleSheetsDiagnostics,
	SheetsCell,
	SheetsDateCodec,
	SheetsScheduledTransportMarker,
	SheetsTableMeta,
	SheetsTransport,
} from './types'

export interface SourceCtx {
	spreadsheetId: string
	transport: SheetsTransport
	cache: DiscoveryCache
	diag?: GoogleSheetsDiagnostics
	owner: object
	dateCodec?: SheetsDateCodec | null
	/** Optional per-terminal abort signal forwarded to the transport read. */
	signal?: AbortSignal
}

export async function fetchTableRows(
	ctx: SourceCtx,
	table: SheetsTableMeta
): Promise<Record<string, unknown>[]> {
	return (await fetchTableRowsWithGrid(ctx, table)).rows
}

/**
 * One grid read per scan: decoded rows PLUS the raw grid (formula/error
 * positions), so callers that need both never pay a second read.
 */
export async function fetchTableRowsWithGrid(
	ctx: SourceCtx,
	table: SheetsTableMeta
): Promise<{ rows: Record<string, unknown>[]; grid: { values: SheetsCell[][] } }> {
	ctx.diag?.requests.push({ op: 'readGridValues', table: table.tableName })
	let grid: { values: SheetsCell[][] }
	try {
		grid = await ((ctx.transport as SheetsTransport & SheetsScheduledTransportMarker)
			.sheetsScheduled
			? ctx.transport.readGridValues(ctx.spreadsheetId, table.gridRange, ctx.signal)
			: withReadBackoff(
					() => ctx.transport.readGridValues(ctx.spreadsheetId, table.gridRange, ctx.signal),
					{
						isSafeRead: true,
					}
				))
	} catch (e) {
		throw mapTransportError(e, {
			spreadsheetId: ctx.spreadsheetId,
			table: table.tableName,
			operation: 'read',
		})
	}
	const rows: Record<string, unknown>[] = []
	for (let r = 0; r < grid.values.length; r++) {
		const full = grid.values[r]
		// getByDataFilter returns full-width rows (sheet col 0..); windowed
		// transports (fake/tests) return exactly the table columns. Slice by
		// offset only when the response is wider than the table window.
		const start = table.gridRange.startColumnIndex
		const cells =
			start > 0 && full.length > table.columns.length
				? full.slice(start, start + table.columns.length)
				: full
		if (
			cells.every(
				(c) =>
					(c.effectiveValue === null ||
						c.effectiveValue === undefined ||
						c.effectiveValue === '') &&
					!c.formula &&
					!c.error
			)
		)
			continue
		const row: Record<string, unknown> = {}
		for (let c = 0; c < table.columns.length; c++) {
			const col = table.columns[c]
			const cell = cells[c] ?? { effectiveValue: null }
			row[col.columnName] = decodeCell({
				spreadsheetId: ctx.spreadsheetId,
				tableName: table.tableName,
				column: col,
				cell,
				rowNumber: table.gridRange.startRowIndex + r + 1,
				columnIndex: table.gridRange.startColumnIndex + c,
				dateCodec: ctx.dateCodec,
			})
		}
		rows.push(row)
	}
	return { rows, grid }
}

export class SheetsQueryable<Entry> implements Queryable<Entry> {
	readonly owner: object
	private bindings: Bindings = {}
	constructor(
		private ctx: SourceCtx,
		private tableName: string,
		private ops: SheetsOp[] = [],
		bindings: Bindings = {}
	) {
		this.owner = ctx.owner
		this.bindings = { ...bindings }
	}
	get __table(): string {
		return this.tableName
	}
	private cloneWith(op: SheetsOp): SheetsQueryable<Entry> {
		return new SheetsQueryable<Entry>(this.ctx, this.tableName, [...this.ops, op], this.bindings)
	}
	private cloneAs<Output>(ops: SheetsOp[]): SheetsQueryable<Output> {
		return new SheetsQueryable<Output>(this.ctx, this.tableName, ops, this.bindings)
	}
	/** Explicit bind: snapshot + last-wins merge; run closures freeze at composition. */
	bind(values: Record<string, BindValue>): Queryable<Entry> {
		const next = toBindings(values as Record<string, unknown>)
		return new SheetsQueryable<Entry>(
			this.ctx,
			this.tableName,
			[...this.ops],
			mergeBindings(this.bindings, next)
		)
	}
	/** Freeze one row-callback against the active snapshot (no-op when no binds). */
	protected freeze<T extends (row: never) => unknown>(run: T): T {
		if (Object.keys(this.bindings).length === 0) return run
		return freezeLambda(run as (...args: never[]) => unknown, this.bindings) as T
	}
	private async table(): Promise<SheetsTableMeta> {
		return resolveTable({
			spreadsheetId: this.ctx.spreadsheetId,
			tableName: this.tableName,
			transport: this.ctx.transport,
			cache: this.ctx.cache,
			diag: this.ctx.diag,
		})
	}
	async executePipeline(): Promise<unknown[]> {
		const table = await this.table()
		const decoded = await fetchTableRows(this.ctx, table)
		return applyPipelineOps(decoded, this.ops as PipelineOp[])
	}
	toArray(): Promise<Entry[]> {
		return this.executePipeline() as Promise<Entry[]>
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		const rows = await this.executePipeline()
		for (const r of rows) yield r as Entry
	}
	private filtered(
		predicate: Predicate<Entry> | null | undefined,
		op: string
	): SheetsQueryable<Entry> {
		const filter = normalizeOptionalPredicate(predicate, op)
		if (!filter) return this
		const parsed =
			typeof predicate === 'function'
				? parsePredicate(predicate, this.bindings)
				: partialToDbValue(predicate as Partial<Entry>)
		void parsed
		return this.cloneWith({ kind: 'where', run: this.freeze(filter as (row: never) => boolean) })
	}
	where(predicate: Predicate<Entry>): Queryable<Entry> {
		if (typeof predicate === 'function') {
			const parsed = parsePredicate(predicate, this.bindings)
			void parsed
			return this.cloneWith({
				kind: 'where',
				run: this.freeze(predicate as (row: never) => boolean),
			})
		}
		if (predicate !== null && typeof predicate === 'object') {
			const parsed = partialToDbValue(predicate as Partial<Entry>)
			void parsed
			const filter = normalizeRequiredPredicate(predicate, 'where')
			return this.cloneWith({ kind: 'where', run: this.freeze(filter as (row: never) => boolean) })
		}
		throw new Error('where predicate must be a function or a partial object')
	}
	select<Output>(selector: (entry: Entry) => Output): Queryable<Output> {
		try {
			const parsed = parseObject(selector as (e: Entry) => Record<string, unknown>, this.bindings)
			void parsed
			return this.cloneAs<Output>([
				...this.ops,
				{ kind: 'select', run: this.freeze(selector as (row: never) => unknown) },
			])
		} catch {
			const parsed = parseScalarLambda(selector, this.bindings)
			void parsed
			return this.cloneAs<Output>([
				...this.ops,
				{ kind: 'selectScalar', run: this.freeze(selector as (row: never) => unknown) },
			])
		}
	}
	async first(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'first')
		const rows = await q.cloneWith({ kind: 'take', n: 1 }).executePipeline()
		if (rows.length === 0) throwEmpty('first')
		return rows[0] as Entry
	}
	firstOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return firstOrDefaultImpl(this, predicate, dft)
	}
	async single(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'single')
		const rows = await q.cloneWith({ kind: 'take', n: 2 }).executePipeline()
		if (rows.length === 0) throwEmpty('single')
		if (rows.length > 1) throwMoreThanOne('single')
		return rows[0] as Entry
	}
	singleOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return singleOrDefaultImpl(this, predicate, dft)
	}
	async last(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'last')
		const rows = await q.executePipeline()
		if (rows.length === 0) throwEmpty('last')
		return rows[rows.length - 1] as Entry
	}
	lastOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return lastOrDefaultImpl(this, predicate, dft)
	}
	async elementAt(index: number): Promise<Entry> {
		validateIndexArg('elementAt', index)
		const rows = await this.cloneWith({ kind: 'take', n: index + 1 }).executePipeline()
		if (index >= rows.length) throwOutOfRange(index)
		return rows[index] as Entry
	}
	elementAtOrDefault(index: number, dft?: Entry | null): Promise<Entry | null> {
		return elementAtOrDefaultImpl(this, index, dft)
	}
	async any(predicate?: Predicate<Entry>): Promise<boolean> {
		const q = this.filtered(predicate, 'any')
		return (await q.cloneWith({ kind: 'take', n: 1 }).executePipeline()).length > 0
	}
	async all(predicate: Predicate<Entry>): Promise<boolean> {
		const filter = normalizeRequiredPredicate(predicate, 'all')
		for (const row of await this.executePipeline())
			if (!(filter as (r: unknown) => boolean)(row)) return false
		return true
	}
	async contains(value: Entry): Promise<boolean> {
		const k = stableKey(value)
		return (await this.executePipeline()).some((r) => stableKey(r) === k)
	}
	async sequenceEqual(other: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		assertReadableQueryable(other, 'sequenceEqual')
		const a = await this.executePipeline()
		const b = await materializeOther(other)
		if (a.length !== b.length) return false
		return a.every((v, i) => stableKey(v) === stableKey(b[i]))
	}
	concat(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'concat')
		return this.cloneWith({ kind: 'concat', rows: () => materializeOther(other) })
	}
	union(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'union')
		return this.cloneWith({ kind: 'set', op: 'union', rows: () => materializeOther(other) })
	}
	unionBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'unionBy')
		return this.cloneWith({
			kind: 'setBy',
			op: 'union',
			rows: () => materializeOther(other),
			key: keySelector as (row: never) => unknown,
		})
	}
	intersect(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'intersect')
		return this.cloneWith({ kind: 'set', op: 'intersect', rows: () => materializeOther(other) })
	}
	intersectBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'intersectBy')
		return this.cloneWith({
			kind: 'setBy',
			op: 'intersect',
			rows: () => materializeOther(other),
			key: keySelector as (row: never) => unknown,
		})
	}
	except(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'except')
		return this.cloneWith({ kind: 'set', op: 'except', rows: () => materializeOther(other) })
	}
	exceptBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'exceptBy')
		return this.cloneWith({
			kind: 'setBy',
			op: 'except',
			rows: () => materializeOther(other),
			key: keySelector as (row: never) => unknown,
		})
	}
	distinctBy<Key>(keySelector: (entry: Entry) => Key): Queryable<Entry> {
		return this.cloneWith({
			kind: 'distinctBy',
			run: this.freeze(keySelector as (row: never) => unknown),
		})
	}
	reverse(): Queryable<Entry> {
		return this.cloneWith({ kind: 'reverse' })
	}
	groupJoin<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		assertReadableQueryable(inner, 'groupJoin')
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'groupJoin',
				inner: () => materializeOther(inner),
				outerKey: outerKey as (row: never) => unknown,
				innerKey: innerKey as unknown as (row: unknown) => unknown,
				result: result as unknown as (o: never, g: SyncQueryable<unknown>) => unknown,
			},
		])
	}
	append(_entry: Entry): Queryable<Entry> {
		return unsupportedSequence('append', 'Google Sheets')
	}
	prepend(_entry: Entry): Queryable<Entry> {
		return unsupportedSequence('prepend', 'Google Sheets')
	}
	skipWhile(_predicate: Predicate<Entry>): Queryable<Entry> {
		return unsupportedSequence('skipWhile', 'Google Sheets')
	}
	takeWhile(_predicate: Predicate<Entry>): Queryable<Entry> {
		return unsupportedSequence('takeWhile', 'Google Sheets')
	}
	skipLast(_n: number): Queryable<Entry> {
		return unsupportedSequence('skipLast', 'Google Sheets')
	}
	takeLast(_n: number): Queryable<Entry> {
		return unsupportedSequence('takeLast', 'Google Sheets')
	}
	chunk(_size: number): Queryable<Entry[]> {
		return unsupportedSequence('chunk', 'Google Sheets')
	}
	zip<Other, Result>(
		_other: SyncQueryable<Other> | IterableRoot<Other>,
		_selector: (a: Entry, b: Other) => Result
	): Queryable<Result> {
		return unsupportedSequence('zip', 'Google Sheets')
	}
	selectMany<Output>(
		_selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		throw new Error(
			'selectMany() is not supported on Google Sheets: there is no nested collection per row — use join or materialize with toArray() first'
		)
	}
	orderBy(selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: this.freeze(selector as (row: never) => unknown), direction: 'asc' }],
		})
	}
	orderByDescending(selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: this.freeze(selector as (row: never) => unknown), direction: 'desc' }],
		})
	}
	thenBy(selector: (entry: Entry) => unknown): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new SheetsQueryable<Entry>(
				this.ctx,
				this.tableName,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [
							...last.orders,
							{ run: this.freeze(selector as (row: never) => unknown), direction: 'asc' as const },
						],
					},
				],
				this.bindings
			)
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: this.freeze(selector as (row: never) => unknown), direction: 'asc' }],
		})
	}
	thenByDescending(selector: (entry: Entry) => unknown): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new SheetsQueryable<Entry>(
				this.ctx,
				this.tableName,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [
							...last.orders,
							{ run: this.freeze(selector as (row: never) => unknown), direction: 'desc' as const },
						],
					},
				],
				this.bindings
			)
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: this.freeze(selector as (row: never) => unknown), direction: 'desc' }],
		})
	}
	skip(n: number): Queryable<Entry> {
		validateIndexArg('skip', n)
		return this.cloneWith({ kind: 'skip', n })
	}
	take(n: number): Queryable<Entry> {
		validateIndexArg('take', n)
		const prev = [...this.ops].reverse().find((o) => o.kind === 'take') as { n: number } | undefined
		return this.cloneWith({ kind: 'take', n: prev ? Math.min(prev.n, n) : n })
	}
	distinct(): Queryable<Entry> {
		return this.cloneWith({ kind: 'distinct' })
	}
	join<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		modeOrOptions?: import('@linq.ts/core/provide').JoinMode
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
		const { mode } = normalizeJoinMode(modeOrOptions)
		if (isCrossOwnerAsync(this, inner)) {
			return resolveCrossSourceJoin<Entry, Inner, Key, Result>({
				outer: this,
				innerSource: inner as Queryable<Inner>,
				outerKey,
				innerKey,
				project: result,
				modeOrOptions,
				storePolicies: providerPoliciesOf(this),
			})
		}
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'join',
				inner: () => materializeOther(inner),
				outerKey: outerKey as (row: never) => unknown,
				innerKey: innerKey as unknown as (row: unknown) => unknown,
				result: result as unknown as (o: never, i: unknown) => unknown,
				mode,
			},
		])
	}
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result,
		having?: (key: Key, entries: SyncQueryable<Entry>) => boolean
	): Queryable<Result> {
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'groupBy',
				key: keySelector as (row: never) => unknown,
				result: resultSelector as unknown as (k: never, g: SyncQueryable<never>) => unknown,
				having: having
					? (freezeLambda(having, this.bindings) as (k: never, g: SyncQueryable<never>) => boolean)
					: undefined,
			},
		])
	}
	aggregateBy<Key, Acc>(
		keySelector: (entry: Entry) => Key,
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		return this.cloneAs<{ key: Key; value: Acc }>([
			...this.ops,
			{
				kind: 'aggregateBy',
				key: keySelector as (row: never) => unknown,
				seed,
				func: func as (a: never, r: never) => unknown,
			},
		])
	}
	defaultIfEmpty(dft?: Entry): Queryable<Entry> {
		return this.cloneWith({ kind: 'defaultIfEmpty', dft, hasDefault: dft !== undefined })
	}
	order(): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: ((x: never) => x) as (row: never) => unknown, direction: 'asc' }],
		})
	}
	orderDescending(): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: ((x: never) => x) as (row: never) => unknown, direction: 'desc' }],
		})
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return this.cloneAs<{ key: Key; count: number }>([
			...this.ops,
			{ kind: 'countBy', key: keySelector as (row: never) => unknown },
		])
	}
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element>> {
		return this.executePipeline().then((rows) =>
			buildDictionary(rows, keySelector as (r: unknown) => Key, elementSelector as never)
		)
	}
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element[]>> {
		return this.executePipeline().then((rows) =>
			buildLookup(rows, keySelector as (r: unknown) => Key, elementSelector as never)
		)
	}
	toHashSet(): Promise<Set<Entry>> {
		return this.executePipeline().then((rows) => buildHashSet(rows) as Set<Entry>)
	}
	toList(): Promise<Entry[]> {
		return this.toArray()
	}
	cast<Output>(fn: (entry: Entry) => Output): Queryable<Output> {
		return this.cloneAs<Output>([
			...this.ops,
			{ kind: 'cast', run: this.freeze(fn as (row: never) => unknown) },
		])
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		return this.cloneAs<Output>([
			...this.ops,
			{ kind: 'ofType', run: this.freeze(guard as (row: never) => boolean) },
		])
	}
	count(predicate?: Predicate<Entry>): Promise<number> {
		const q = this.filtered(predicate, 'count')
		return q.executePipeline().then((rows) => rows.length)
	}
	longCount(predicate?: Predicate<Entry>): Promise<number> {
		return this.count(predicate)
	}
	sum(): Promise<number>
	sum(selector: (entry: Entry) => number): Promise<number>
	sum(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? ((row: Entry) => row as unknown as number)) as (row: unknown) => number
		return this.executePipeline().then((rows): number => {
			let t = 0
			for (const r of rows) t += sel(r)
			return t
		})
	}
	avg(): Promise<number>
	avg(selector: (entry: Entry) => number): Promise<number>
	avg(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? ((row: Entry) => row as unknown as number)) as (row: unknown) => number
		return this.executePipeline().then((rows) => {
			let t = 0
			for (const r of rows) t += sel(r)
			if (rows.length === 0) throwEmpty('avg')
			return t / Math.max(1, rows.length)
		})
	}
	average(): Promise<number>
	average(selector: (entry: Entry) => number): Promise<number>
	average(selector?: (entry: Entry) => number): Promise<number> {
		return this.avg(selector as (entry: Entry) => number)
	}
	min(): Promise<number>
	min(selector: (entry: Entry) => number): Promise<number>
	min(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? ((row: Entry) => row as unknown as number)) as (row: unknown) => number
		return this.executePipeline().then((rows) => {
			let b: number | null = null
			for (const r of rows) {
				const v = sel(r)
				if (b === null || v < b) b = v
			}
			if (b === null) throwEmpty('min')
			return b
		})
	}
	max(): Promise<number>
	max(selector: (entry: Entry) => number): Promise<number>
	max(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? ((row: Entry) => row as unknown as number)) as (row: unknown) => number
		return this.executePipeline().then((rows) => {
			let b: number | null = null
			for (const r of rows) {
				const v = sel(r)
				if (b === null || v > b) b = v
			}
			if (b === null) throwEmpty('max')
			return b
		})
	}
	minBy<Key>(keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		return this.executePipeline().then((rows) => {
			let best: unknown = null
			let bestK: unknown
			let seen = false
			for (const r of rows) {
				const k = (keySelector as (x: unknown) => unknown)(r)
				if (!seen || compare2(k, bestK) < 0) {
					best = r
					bestK = k
					seen = true
				}
			}
			return (best ?? null) as Entry | null
		})
	}
	maxBy<Key>(keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		return this.executePipeline().then((rows) => {
			let best: unknown = null
			let bestK: unknown
			let seen = false
			for (const r of rows) {
				const k = (keySelector as (x: unknown) => unknown)(r)
				if (!seen || compare2(k, bestK) > 0) {
					best = r
					bestK = k
					seen = true
				}
			}
			return (best ?? null) as Entry | null
		})
	}
	aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc,
		resultSelector?: (acc: Acc) => unknown
	): Promise<unknown> {
		return this.executePipeline().then((rows) => {
			let acc = seed
			for (const r of rows) acc = func(acc, r as Entry)
			return resultSelector ? resultSelector(acc) : acc
		})
	}
}
function compare2(a: unknown, b: unknown): number {
	if (a === b) return 0
	if (a == null) return -1
	if (b == null) return 1
	if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1
	if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
	return 0
}
export async function applyPipelineOps(
	rows: unknown[],
	ops: SheetsOp[],
	shouldApplyWhere?: (op: SheetsOp) => boolean
): Promise<unknown[]> {
	let sync: SyncQueryable<unknown> = new DirectQueryable<unknown>(rows as Iterable<unknown>, [])
	for (const op of ops) {
		sync = await pipelineHandlers[op.kind as PipelineOp['kind']](
			sync,
			op as unknown as PipelineOp,
			shouldApplyWhere as ((op: any) => boolean) | undefined
		)
	}
	return sync.toArray()
}

/** Cross-owner async inner: a different provider's query (promise `toArray`, no sync iterator). */
function isCrossOwnerAsync(outer: { owner: object }, inner: unknown): boolean {
	if (inner == null || (typeof inner !== 'object' && typeof inner !== 'function')) return false
	const rec = inner as { owner?: unknown; toArray?: unknown }
	if (typeof rec.toArray !== 'function') return false
	if (typeof (inner as Iterable<unknown>)[Symbol.iterator] === 'function') return false
	return rec.owner !== undefined && rec.owner !== outer.owner
}

/** Store-layer policies for a deferred-pipeline outer (owner token carries the store policy). */
function providerPoliciesOf(outer: { owner: object }): {
	owner: object
	policy: import('@linq.ts/core/provide').JoinAcrossPolicy | undefined
}[] {
	const rec = outer.owner as {
		joinAcrossPolicy?: import('@linq.ts/core/provide').JoinAcrossPolicy
	}
	return [{ owner: outer.owner, policy: rec?.joinAcrossPolicy }]
}
