// Deferred Sheets queryable: fetch at terminal, delegate to mem pipeline.

import type {
	IterableRoot,
	JoinKind,
	LxValue,
	Predicate,
	Queryable,
	SyncQueryable,
} from '@linq.ts/core/provide'
import {
	assertReadableQueryable,
	buildDictionary,
	buildHashSet,
	buildLookup,
	DirectQueryable,
	elementAtOrDefaultImpl,
	firstOrDefaultImpl,
	lastOrDefaultImpl,
	normalizeOptionalPredicate,
	normalizeRequiredPredicate,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	partialToDbValue,
	singleOrDefaultImpl,
	stableKey,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	validateIndexArg,
} from '@linq.ts/core/provide'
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
}

export async function fetchTableRows(
	ctx: SourceCtx,
	table: SheetsTableMeta
): Promise<Record<string, unknown>[]> {
	ctx.diag?.requests.push({ op: 'readGridValues', table: table.tableName })
	let grid: { values: SheetsCell[][] }
	try {
		grid = await withReadBackoff(
			() => ctx.transport.readGridValues(ctx.spreadsheetId, table.gridRange),
			{ isSafeRead: true }
		)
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
	return rows
}

export class SheetsQueryable<Entry> implements Queryable<Entry> {
	readonly owner: object
	constructor(
		private ctx: SourceCtx,
		private tableName: string,
		private ops: SheetsOp[] = []
	) {
		this.owner = ctx.owner
	}
	get __table(): string {
		return this.tableName
	}
	private cloneWith(op: SheetsOp): SheetsQueryable<Entry> {
		return new SheetsQueryable<Entry>(this.ctx, this.tableName, [...this.ops, op])
	}
	private cloneAs<Output>(ops: SheetsOp[]): SheetsQueryable<Output> {
		return new SheetsQueryable<Output>(this.ctx, this.tableName, ops)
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
		let sync: SyncQueryable<unknown> = new DirectQueryable<unknown>(decoded, [])
		for (const op of this.ops) {
			switch (op.kind) {
				case 'where':
					sync = sync.where(op.run as (r: unknown) => boolean) as SyncQueryable<unknown>
					break
				case 'select':
				case 'selectScalar':
				case 'cast':
					sync = sync.select(op.run as (r: unknown) => unknown)
					break
				case 'ofType':
					sync = sync.where(op.run as (r: unknown) => boolean) as unknown as SyncQueryable<unknown>
					break
				case 'order':
					sync = applyOrders(sync, op.orders)
					break
				case 'skip':
					sync = sync.skip(op.n)
					break
				case 'take':
					sync = sync.take(op.n)
					break
				case 'distinct':
					sync = sync.distinct()
					break
				case 'distinctBy':
					sync = sync.distinctBy(op.run as (r: unknown) => unknown)
					break
				case 'defaultIfEmpty':
					sync = sync.defaultIfEmpty(op.dft as never)
					break
				case 'reverse':
					sync = sync.reverse()
					break
				case 'concat': {
					const o = await op.rows()
					sync = sync.concat(o as IterableRoot<unknown>)
					break
				}
				case 'set': {
					const o = await op.rows()
					if (op.op === 'union') sync = sync.union(o as IterableRoot<unknown>)
					else if (op.op === 'unionAll') sync = sync.concat(o as IterableRoot<unknown>)
					else if (op.op === 'intersect') sync = sync.intersect(o as IterableRoot<unknown>)
					else sync = sync.except(o as IterableRoot<unknown>)
					break
				}
				case 'setBy': {
					const o = await op.rows()
					if (op.op === 'union')
						sync = sync.unionBy(o as IterableRoot<unknown>, op.key as (r: unknown) => never)
					else if (op.op === 'intersect')
						sync = sync.intersectBy(o as IterableRoot<unknown>, op.key as (r: unknown) => never)
					else sync = sync.exceptBy(o as IterableRoot<unknown>, op.key as (r: unknown) => never)
					break
				}
				case 'join': {
					const inner = await op.inner()
					sync = sync.join(
						inner as IterableRoot<unknown>,
						op.outerKey as (r: unknown) => never,
						op.innerKey as (r: unknown) => unknown,
						op.result as (o: unknown, i: unknown) => never,
						op.mode
					) as SyncQueryable<unknown>
					break
				}
				case 'groupJoin': {
					const inner = await op.inner()
					sync = sync.groupJoin(
						inner as IterableRoot<unknown>,
						op.outerKey as (r: unknown) => never,
						op.innerKey as (r: unknown) => unknown,
						op.result as (o: unknown, g: SyncQueryable<unknown>) => never
					) as SyncQueryable<unknown>
					break
				}
				case 'groupBy': {
					sync = (
						sync as unknown as {
							groupBy(
								k: (r: unknown) => unknown,
								r: (k: unknown, g: SyncQueryable<unknown>) => unknown
							): SyncQueryable<unknown>
						}
					).groupBy(
						op.key as (r: unknown) => unknown,
						op.result as (k: unknown, g: SyncQueryable<unknown>) => unknown
					)
					break
				}
				case 'aggregateBy': {
					sync = (
						sync as unknown as {
							aggregateBy(
								k: (r: unknown) => unknown,
								s: unknown,
								f: (a: unknown, r: unknown) => unknown
							): SyncQueryable<unknown>
						}
					).aggregateBy(
						op.key as (r: unknown) => unknown,
						op.seed as unknown,
						op.func as (a: unknown, r: unknown) => unknown
					)
					break
				}
				case 'countBy': {
					sync = sync.countBy(op.key as (r: unknown) => never) as unknown as SyncQueryable<unknown>
					break
				}
			}
		}
		return sync.toArray()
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
				? parsePredicate(predicate)
				: partialToDbValue(predicate as Partial<Entry>)
		void parsed
		return this.cloneWith({ kind: 'where', run: filter as (row: never) => boolean })
	}
	where(predicate: Predicate<Entry>): Queryable<Entry> {
		if (typeof predicate === 'function') {
			const parsed = parsePredicate(predicate)
			void parsed
			return this.cloneWith({ kind: 'where', run: predicate as (row: never) => boolean })
		}
		if (predicate !== null && typeof predicate === 'object') {
			const parsed = partialToDbValue(predicate as Partial<Entry>)
			void parsed
			const filter = normalizeRequiredPredicate(predicate, 'where')
			return this.cloneWith({ kind: 'where', run: filter as (row: never) => boolean })
		}
		throw new Error('where predicate must be a function or a partial object')
	}
	select<Output>(selector: (entry: Entry) => Output): Queryable<Output> {
		try {
			const parsed = parseObject(selector as (e: Entry) => Record<string, unknown>)
			void parsed
			return this.cloneAs<Output>([
				...this.ops,
				{ kind: 'select', run: selector as (row: never) => unknown },
			])
		} catch {
			const parsed = parseScalarLambda(selector)
			void parsed
			return this.cloneAs<Output>([
				...this.ops,
				{ kind: 'selectScalar', run: selector as (row: never) => unknown },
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
		return this.cloneWith({ kind: 'distinctBy', run: keySelector as (row: never) => unknown })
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
			orders: [{ run: selector as (row: never) => unknown, direction: 'asc' }],
		})
	}
	orderByDescending(selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'desc' }],
		})
	}
	thenBy(selector: (entry: Entry) => unknown): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new SheetsQueryable<Entry>(this.ctx, this.tableName, [
				...this.ops.slice(0, -1),
				{
					kind: 'order',
					orders: [
						...last.orders,
						{ run: selector as (row: never) => unknown, direction: 'asc' as const },
					],
				},
			])
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'asc' }],
		})
	}
	thenByDescending(selector: (entry: Entry) => unknown): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new SheetsQueryable<Entry>(this.ctx, this.tableName, [
				...this.ops.slice(0, -1),
				{
					kind: 'order',
					orders: [
						...last.orders,
						{ run: selector as (row: never) => unknown, direction: 'desc' as const },
					],
				},
			])
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'desc' }],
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
		mode: JoinKind = 'inner'
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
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
		resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result
	): Queryable<Result> {
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'groupBy',
				key: keySelector as (row: never) => unknown,
				result: resultSelector as unknown as (k: never, g: SyncQueryable<never>) => unknown,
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
		return this.cloneAs<Output>([...this.ops, { kind: 'cast', run: fn as (row: never) => unknown }])
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		return this.cloneAs<Output>([
			...this.ops,
			{ kind: 'ofType', run: guard as (row: never) => boolean },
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
function applyOrders(
	sync: SyncQueryable<unknown>,
	orders: { run: (row: never) => unknown; direction: 'asc' | 'desc' }[]
): SyncQueryable<unknown> {
	const first = orders[0]
	let out =
		first.direction === 'asc'
			? sync.orderBy(first.run as (row: unknown) => unknown)
			: sync.orderByDescending(first.run as (row: unknown) => unknown)
	for (const o of orders.slice(1)) {
		const cur = out as unknown as {
			thenBy(s: (r: unknown) => unknown): SyncQueryable<unknown>
			thenByDescending(s: (r: unknown) => unknown): SyncQueryable<unknown>
		}
		out =
			o.direction === 'asc'
				? cur.thenBy(o.run as (row: unknown) => unknown)
				: cur.thenByDescending(o.run as (row: unknown) => unknown)
	}
	return out
}
