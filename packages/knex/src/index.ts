import {
	AExecutor,
	AStore,
	ATable,
	assertReadableQueryable,
	assertWriteAllowed,
	buildDictionary,
	buildHashSet,
	buildLookup,
	DbAtom,
	DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
	DirectQueryable,
	destinationKeyShapeOf,
	elementAtOrDefaultImpl,
	firstOrDefaultImpl,
	guardScopedQuery,
	InvalidOperationException,
	type IterableRoot,
	type JoinAcrossInlineSpec,
	type JoinKind,
	type LxValue,
	lastOrDefaultImpl,
	type Match,
	normalizeOptionalPredicate,
	normalizeRequiredPredicate,
	type Patch,
	type Predicate,
	parseBinaryObject,
	parseBinaryPredicate,
	parseGroupJoinResult,
	parseGroupResult,
	parseJoinResult,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	parseSourceObject,
	parseValue,
	type Queryable,
	type QueryProvider,
	type SyncQueryable,
	singleOrDefaultImpl,
	stableKey,
	type Transaction,
	throwEmpty,
	type WriteCommand,
	type WriteTarget,
} from '@linq.ts/core/provide'
import type { Knex } from 'knex'
import {
	initialKnexState,
	type KnexOrdering,
	type KnexQueryState,
	nextJoinAlias,
	nextSubqueryAlias,
	postProcessKnexQuery,
	toKnexExpr,
	toKnexGroupBy,
	toKnexGroupJoin,
	toKnexJoin,
	toKnexNegatedPartialWhere,
	toKnexOrderChain,
	toKnexPartialWhere,
	toKnexSelect,
	toKnexSelectScalar,
	toKnexSetOp,
} from './engine'

function unwrapScalar(rows: Record<string, unknown>[]): unknown[] {
	return rows.map((r) => (r as Record<string, unknown>).value)
}
function reverseOrders(orders: KnexOrdering[]): KnexOrdering[] {
	return orders.map((o) => ({ ...o, direction: o.direction === 'asc' ? 'desc' : 'asc' }))
}

/** Group-side column refs (`__items.*`) may appear inside `g.count/sum/...`. */
function isInnerRef(v: DbValue | DbObject<unknown>): boolean {
	if (v instanceof DbVariable) return true
	if (v instanceof DbOperator) {
		return (v.operands as (DbValue | DbObject<unknown>)[]).every((o) =>
			o instanceof DbObject ? true : isInnerRef(o as DbValue)
		)
	}
	return true
}

type OuterOf<T> = T

/** Outer refs (`__outer.*` / plain columns) allowed in groupJoin projections. */
function isOuterRef(v: DbValue | DbObject<unknown>): boolean {
	if (v instanceof DbVariable)
		return (
			v.name.startsWith('__outer.') ||
			(!v.name.startsWith('__') &&
				!v.name.startsWith('__items') &&
				!v.name.startsWith('__key') &&
				!v.name.startsWith('__inner'))
		)
	if (v instanceof DbObject)
		return Object.values(v.properties).every((p) => isOuterRef(p as DbValue))
	if (v instanceof DbOperator) {
		if (['__count', '__sum', '__avg', '__min', '__max', 'where'].includes(v.operator)) return false
		return (v.operands as (DbValue | DbObject<unknown>)[]).every((o) =>
			o instanceof DbObject ? isOuterRef(o) : isOuterRef(o as DbValue)
		)
	}
	return true
}

/** Collect `__inner.<col>` transfer columns referenced by a match predicate. */
function collectTransferColumns(node: DbValue | DbObject<unknown>): string[] {
	const out: string[] = []
	const walk = (current: DbValue | DbObject<unknown>): void => {
		if (current instanceof DbVariable) {
			if (current.name.startsWith('__inner.')) out.push(current.name.slice('__inner.'.length))
			return
		}
		if (current instanceof DbOperator) {
			for (const operand of current.operands) walk(operand as DbValue | DbObject<unknown>)
		}
	}
	walk(node)
	return [...new Set(out)]
}
/** Parse a key selector to a plain destination column for scalar pushdown. */
function scalarShapeOf<Row>(
	keySelector: (entry: Row) => unknown,
	state: { skipCount: number; takeCount: number | null; distinctFlag: boolean }
): { eligible: boolean; reason?: string; column?: string } {
	if (state.skipCount !== 0 || state.takeCount !== null)
		return {
			eligible: false,
			reason: 'paged destination preserves its page: key filter must apply before the limit',
		}
	if (state.distinctFlag)
		return { eligible: false, reason: 'distinct destination changes the projected set' }
	let parsed: unknown
	try {
		parsed = parseValue(keySelector as (entry: never) => unknown)
	} catch (e) {
		return { eligible: false, reason: `key selector not translatable: ${(e as Error).message}` }
	}
	if (parsed instanceof DbVariable && !parsed.name.startsWith('__'))
		return { eligible: true, column: parsed.name }
	return { eligible: false, reason: 'computed or composite keys need local join' }
}

/** Strip inline-CTE auxiliary columns (`__join_bound_cN`) from candidate rows. */
function stripInlineAux(row: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(row)) {
		if (!key.startsWith('__join_bound_c')) out[key] = value
	}
	return out
}

/** Compile one translatable match operator over aliased destination/bound refs. */
function compileInlineMatch(
	node: DbValue | DbObject<unknown>,
	scope: { outerAlias: string; boundAlias: string },
	transferKeyCols: string[],
	extraCols: string[]
): { text: string; bindings: unknown[] } {
	const remap = (current: DbValue | DbObject<unknown>): DbValue | DbObject<unknown> => {
		if (current instanceof DbVariable) {
			if (current.name.startsWith('__outer.')) {
				return new DbVariable(`${scope.outerAlias}.${current.name.slice('__outer.'.length)}`, {})
			}
			if (current.name.startsWith('__inner.')) {
				const col = current.name.slice('__inner.'.length)
				const keyIndex = transferKeyCols.indexOf(col)
				const extraIndex = extraCols.indexOf(col)
				const position = keyIndex >= 0 ? keyIndex : transferKeyCols.length + extraIndex
				return new DbVariable(`${scope.boundAlias}.__join_bound_c${position}`, {})
			}
			return current
		}
		if (current instanceof DbOperator) {
			return new DbOperator(
				current.operator,
				...(current.operands.map((o) =>
					o instanceof DbObject ? remap(o) : remap(o as DbValue)
				) as never[])
			)
		}
		return current
	}
	const mapped = remap(node)
	const expr = toKnexInlineExpr(mapped)
	return expr
}

/** Minimal expression compiler for inline matches (identifiers already aliased). */
function toKnexInlineExpr(node: DbValue | DbObject<unknown>): {
	text: string
	bindings: unknown[]
} {
	if (node instanceof DbVariable) {
		const [alias, column] = node.name.split('.')
		if (column === undefined) return { text: '??', bindings: [alias] }
		return { text: '??.??', bindings: [alias, column] }
	}
	if (node instanceof DbAtom) return { text: '?', bindings: [node.value] }
	if (node instanceof DbObject) throw new Error('match projects an object shape')
	if (node instanceof DbOperator) {
		const op = node.operator
		if (op === '&&' || op === '||') {
			const sep = op === '&&' ? ' and ' : ' or '
			const parts = (node.operands as DbValue[]).map((o) => toKnexInlineExpr(o))
			return {
				text: `(${parts.map((p) => p.text).join(sep)})`,
				bindings: parts.flatMap((p) => p.bindings),
			}
		}
		if (['=', '!=', '<', '>', '<=', '>='].includes(op) && node.operands.length === 2) {
			const [left, right] = (node.operands as DbValue[]).map((o) => toKnexInlineExpr(o))
			if (
				(right.text === '?' && right.bindings.length === 1 && right.bindings[0] === null) ||
				(left.text === '?' && left.bindings.length === 1 && left.bindings[0] === null)
			) {
				const side = right.bindings[0] === null ? left : right
				return { text: `${side.text} is null`, bindings: side.bindings }
			}
			return {
				text: `${left.text} ${op} ${right.text}`,
				bindings: [...left.bindings, ...right.bindings],
			}
		}
		throw new Error(`match operator '${op}' is not translatable`)
	}
	throw new Error('unsupported match node')
}

/** Deduplicate scalar keys in first-seen order; reject nulls and non-scalars. */
function dedupePushdownKeys(keys: unknown[]): unknown[] {
	const seen = new Set<string>()
	const out: unknown[] = []
	for (const key of keys) {
		if (key === null || key === undefined) continue
		const t = typeof key
		if (t !== 'number' && t !== 'string' && t !== 'boolean')
			throw new Error(
				`joinAcross scalar-keys needs scalar keys; got ${Array.isArray(key) ? 'array' : t}. Fallback to local.`
			)
		const hash = stableKeyOf(key)
		if (seen.has(hash)) continue
		seen.add(hash)
		out.push(key)
	}
	return out
}

/** Max bound values per statement for the current dialect. */
function batchLimitFor(dialect: string): number {
	if (dialect.includes('sqlite')) return 999
	if (dialect.includes('postgres') || dialect === 'pg') return 32767
	if (dialect.includes('cockroach')) return 32767
	if (dialect.includes('mysql') || dialect.includes('maria')) return 65535
	if (dialect.includes('mssql')) return 2100
	if (dialect.includes('oracle')) return 1000
	return 999
}

function stableKeyOf(v: unknown): string {
	if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined'
	if (Array.isArray(v)) return `[${v.map(stableKeyOf).join(',')}]`
	const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0
	)
	return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${stableKeyOf(val)}`).join(',')}}`
}

/** True for Knex queryables (single-statement set ops); sync in-memory sources
 * (DirectQueryable, MemQueryable via `syncQueryable`) and plain iterables
 * (Array/Set/generator — Node 22 generators have a native `toArray`) go client-side. */
function isKnexQueryable<Entry>(other: unknown): other is KnexQueryable<Entry> {
	return (other as unknown) instanceof KnexQueryable || (other as unknown) instanceof KnexTable
}
/** Unwrap a `KnexTable` to its backing queryable; pass anything else through. */
function asKnexQuery<Entry>(source: unknown): KnexQueryable<Entry> | null {
	if ((source as unknown) instanceof KnexTable)
		return (source as unknown as KnexTable<Entry & object>)
			.__query as unknown as KnexQueryable<Entry>
	if ((source as unknown) instanceof KnexQueryable) return source as KnexQueryable<Entry>
	return null
}

/**
 * Reject native SQL composition across execution contexts before compiling or
 * executing anything. Identity is the actual execution handle (`__knex` object
 * identity: base connection vs transaction object) — never table names,
 * dialects, or connection configuration. Same-context table and composed joins
 * keep their native path; anything else must use `joinAcross()` or
 * materialize with `toArray()` first.
 *
 * @param knex - outer query's execution handle
 * @param other - candidate inner side (unwrapped when it is a Knex query/table)
 * @param op - operator name used in the thrown message (e.g. `'join'`)
 * @throws when both sides are Knex queries bound to different execution handles
 */
function assertSameExecutionContext(knex: unknown, other: unknown, op: string): void {
	const innerQ = asKnexQuery(other)
	if (!innerQ) return
	if ((innerQ as KnexQueryable<unknown>).__knex !== knex) {
		throw new Error(
			`${op} of Knex queries from different execution contexts is not supported: ` +
				`the outer and inner run on different connections or transactions, so the inner ` +
				`table would resolve on the outer connection. Use joinAcross() from ` +
				`'@linq.ts/core' for cross-source joins, or materialize the inner with toArray() first.`
		)
	}
}

function isSyncQueryable(other: unknown): boolean {
	return (
		other != null &&
		typeof (other as { toArray?: unknown }).toArray === 'function' &&
		typeof (other as { where?: unknown }).where === 'function'
	)
}

/**
 * Deferred SQL query over one table. Every operator clones the underlying
 * `Knex.QueryBuilder` (`cloneWith`, `composed: true`) — nothing executes until a
 * terminal (`toArray()`, `first()`, `count()`, …). `toSQL()` / `toQueryPlan()`
 * compile without executing; `Symbol.asyncIterator` streams via cursor.
 *
 * @example
 * ```ts
 * const q = provider.from<User>('users').where((u) => u.age > 21).take(10)
 * q.toSQL()              // { sql, bindings } — no query executed
 * await q.toArray()      // executes
 * for await (const r of q) { /* cursor streaming *\/ }
 * ```
 */
export class KnexQueryable<Entry> implements Queryable<Entry> {
	protected state: KnexQueryState<Entry>
	/** Provider provenance shared by this root and its derived views. */
	readonly owner: object
	protected knex: Knex
	constructor(knex: Knex, tableName: string, state?: KnexQueryState<Entry>, owner?: object) {
		this.knex = knex
		this.state = state || initialKnexState<Entry>(knex, tableName)
		this.owner = owner ?? {}
	}
	/** @internal Execution knex connection (base or transaction). */
	get __knex(): Knex {
		return this.knex
	}
	/**
	 * Cross-source pushdown capability (manage-cross-source-joins 3.1/3.2).
	 * Advertises `scalar-keys` when the destination shape is eligible (single
	 * plain-column key, no paging boundary, no distinct) and `inline` for
	 * composite/inline-joinable shapes on supported dialects (sqlite/postgres:
	 * UNION ALL CTE over bound rows joined with null-safe equality).
	 */
	__joinPushdownKind(kind: 'scalar-keys' | 'inline'): boolean {
		const dialect = String(
			(this.knex as unknown as { client?: { dialect?: string; config?: { client?: string } } })
				.client?.dialect ??
				(this.knex as unknown as { client?: { config?: { client?: string } } }).client?.config
					?.client ??
				''
		).toLowerCase()
		const supported =
			dialect.includes('sqlite') ||
			dialect.includes('postgres') ||
			dialect === 'pg' ||
			dialect.includes('pglite') ||
			dialect.includes('cockroach')
		if (!supported) return false
		if (this.state.skipCount !== 0 || this.state.takeCount !== null) return false
		if (this.state.distinctFlag) return false
		if (kind === 'scalar-keys') return true
		// Inline joins a bound relation on the destination: only the cloned
		// single-table pipeline qualifies (no scalar projection mismatches the
		// joined output shape, no set-op/composed query to preserve).
		if (kind === 'inline') {
			if ((this.state as unknown as { scalarMode?: boolean }).scalarMode === true) return false
			return true
		}
		return false
	}

	/**
	 * Bound scalar-membership fetch for `joinAcross` (3.1). Filters this
	 * destination with bound keys in dialect-limited batches while preserving
	 * its pipeline (filters/projection/ordering). Rejects paged/distinct
	 * shapes (paging boundary), computed keys, incompatible keys, batch
	 * overruns and empty fetches fall back via the thrown error.
	 */
	async __fetchByScalarKeys<Row>(
		keys: unknown[],
		keySelector: (entry: Row) => unknown,
		options: { maxBatches: number; onBatch?: (size: number) => void }
	): Promise<Row[]> {
		const shape = scalarShapeOf(keySelector, this.state)
		if (!shape.eligible)
			throw new Error(`joinAcross scalar-keys unavailable: ${shape.reason}. Fallback to local.`)
		const column = shape.column as string
		const deduped = dedupePushdownKeys(keys)
		if (deduped.length === 0) return []
		const dialect = String(
			(this.knex as unknown as { client?: { dialect?: string; config?: { client?: string } } })
				.client?.dialect ??
				(this.knex as unknown as { client?: { config?: { client?: string } } }).client?.config
					?.client ??
				''
		).toLowerCase()
		const perBatch = batchLimitFor(dialect)
		const out: Row[] = []
		let batches = 0
		for (let i = 0; i < deduped.length; i += perBatch) {
			batches++
			if (batches > options.maxBatches)
				throw new Error(
					`joinAcross batches budget exceeded: more than ${options.maxBatches} batches (no partial result returned).`
				)
			options.onBatch?.(Math.min(perBatch, deduped.length - i))
			const chunk = deduped.slice(i, i + perBatch)
			const rows = await postProcessKnexQuery<Row>(
				this.state.query.clone().whereIn(column, chunk as never[])
			)
			out.push(...rows)
		}
		return out
	}

	/**
	 * Bound inline-relation fetch for `joinAcross` (3.2) — part 1: key shapes.
	 */
	async __fetchByInlineKeys<Row>(spec: JoinAcrossInlineSpec<Row>): Promise<Row[]> {
		return this.fetchInlinePart1(spec)
	}

	private async fetchInlinePart1<Row>(spec: JoinAcrossInlineSpec<Row>): Promise<Row[]> {
		const destShape = destinationKeyShapeOf(spec.destinationKey)
		const transferShape = destinationKeyShapeOf(spec.transferKey)
		if (destShape.kind === 'ineligible')
			throw new Error(
				`joinAcross inline unavailable: destination key not translatable (${destShape.reason}). Fallback to local.`
			)
		if (transferShape.kind === 'ineligible' || transferShape.kind === 'identity')
			throw new Error(
				'joinAcross inline unavailable: transfer key not translatable. Fallback to local.'
			)
		const destCols =
			destShape.kind === 'scalar'
				? [destShape.column]
				: destShape.kind === 'composite'
					? destShape.columns
					: []
		const transferCols =
			transferShape.kind === 'scalar'
				? [transferShape.column]
				: transferShape.kind === 'composite'
					? transferShape.columns
					: []
		if (destCols.length === 0 || destCols.length !== transferCols.length)
			throw new Error('joinAcross inline unavailable: key shapes differ. Fallback to local.')
		if (this.state.skipCount !== 0 || this.state.takeCount !== null)
			throw new Error(
				'joinAcross inline unavailable: paged destination preserves its page. Fallback to local.'
			)
		if (this.state.distinctFlag)
			throw new Error('joinAcross inline unavailable: distinct destination. Fallback to local.')
		if (spec.pushDirection === 'inner-dest' && spec.mode === 'left')
			throw new Error(
				'joinAcross inline unavailable: left join with inner destination needs local null-extension. Fallback to local.'
			)
		if (spec.rows.length === 0) return []
		const rows = spec.rows as unknown as Record<string, unknown>[]
		for (const row of rows) {
			if (row === null || typeof row !== 'object')
				throw new Error(
					'joinAcross inline unavailable: transfer rows must be objects. Fallback to local.'
				)
			for (const c of transferCols) {
				const value = row[c]
				if (value === undefined)
					throw new Error(
						`joinAcross inline unavailable: key column '${c}' missing on transfer rows. Fallback to local.`
					)
				const vt = typeof value
				if (value !== null && vt !== 'number' && vt !== 'string' && vt !== 'boolean')
					throw new Error(
						`joinAcross inline needs scalar keys; got ${Array.isArray(value) ? 'array' : vt}. Fallback to local.`
					)
			}
		}
		return this.fetchInlinePart2(spec, rows, destCols, transferCols)
	}

	private async fetchInlinePart2<Row>(
		spec: JoinAcrossInlineSpec<Row>,
		distinct: Record<string, unknown>[],
		destCols: string[],
		transferCols: string[]
	): Promise<Row[]> {
		const KNOWN_OPS = new Set(['=', '!=', '<', '>', '<=', '>=', '&&'])
		let matchIr: DbValue | null = null
		let extraCols: string[] = []
		if (spec.match !== undefined) {
			try {
				matchIr = parseBinaryPredicate(spec.match)
			} catch {
				// Untranslatable match: keep keys-only SQL filtering; the caller
				// re-applies the real predicate locally (superset guarantee).
				matchIr = null
			}
			extraCols = collectTransferColumns(matchIr).filter((c) => !transferCols.includes(c))
			for (const c of extraCols) {
				for (const row of distinct) {
					const value = row[c]
					if (value === undefined)
						throw new Error(
							`joinAcross inline unavailable: match column '${c}' missing on transfer rows. Fallback to local.`
						)
					const vt = typeof value
					if (value !== null && vt !== 'number' && vt !== 'string' && vt !== 'boolean')
						throw new Error(
							`joinAcross inline unavailable: match column '${c}' is not scalar. Fallback to local.`
						)
				}
			}
			const validate = (node: DbValue | DbObject<unknown>): void => {
				if (node instanceof DbObject) throw new Error('match projects an object shape')
				if (node instanceof DbVariable) {
					if (node.name.startsWith('__outer.')) return
					if (node.name.startsWith('__inner.')) {
						const col = node.name.slice('__inner.'.length)
						if (!transferCols.includes(col) && !extraCols.includes(col))
							throw new Error(`match references unbound transfer column '${col}'`)
						return
					}
					throw new Error(`match references '${node.name}'`)
				}
				if (node instanceof DbAtom) return
				if (node instanceof DbOperator) {
					if (!KNOWN_OPS.has(node.operator))
						throw new Error(`match operator '${node.operator}' is not translatable`)
					for (const operand of node.operands) validate(operand as DbValue)
					return
				}
				throw new Error('unsupported match node')
			}
			try {
				validate(matchIr)
			} catch {
				// Operator/shape not translatable: keys-only SQL + local refinement.
				matchIr = null
				extraCols = []
			}
		}
		return this.fetchInlinePart3(spec, distinct, destCols, transferCols, extraCols, matchIr)
	}

	private async fetchInlinePart3<Row>(
		spec: JoinAcrossInlineSpec<Row>,
		allRows: Record<string, unknown>[],
		destCols: string[],
		transferCols: string[],
		extraCols: string[],
		matchIr: DbValue | null
	): Promise<Row[]> {
		const boundCols = [...transferCols, ...extraCols]
		const seenBound = new Set<string>()
		const distinct: Record<string, unknown>[] = []
		for (const row of allRows) {
			const tuple = boundCols.map((c) => (row[c] ?? null) as unknown)
			for (const value of tuple) {
				const vt = typeof value
				if (value !== null && vt !== 'number' && vt !== 'string' && vt !== 'boolean')
					throw new Error(
						`joinAcross inline unavailable: match column is not scalar. Fallback to local.`
					)
			}
			const hash = stableKeyOf(tuple)
			if (seenBound.has(hash)) continue
			seenBound.add(hash)
			distinct.push(row)
		}
		if (distinct.length === 0) return []
		const maxRowsPerStatement = Math.max(1, Math.floor(900 / Math.max(1, boundCols.length)))
		const batches: Record<string, unknown>[][] = []
		for (let i = 0; i < distinct.length; i += maxRowsPerStatement)
			batches.push(distinct.slice(i, i + maxRowsPerStatement))
		if (batches.length > spec.maxBatches)
			throw new Error(
				`joinAcross batches budget exceeded: more than ${spec.maxBatches} batches (no partial result returned).`
			)
		const boundName = '__join_bound'
		const aliased = this.state.rootAlias
		const out: Row[] = []
		const seenDest = new Set<string>()
		let used = 0
		for (const batch of batches) {
			used++
			if (used > spec.maxBatches)
				throw new Error(
					`joinAcross batches budget exceeded: more than ${spec.maxBatches} batches (no partial result returned).`
				)
			const selects: string[] = []
			const bindings: unknown[] = []
			batch.forEach((row, rowIndex) => {
				const values = boundCols.map((c) => (row[c] ?? null) as unknown)
				const cols = values.map((_, colIndex) => `? as __join_bound_c${colIndex}`).join(', ')
				selects.push(`select ${cols}`)
				void rowIndex
				bindings.push(...values)
			})
			const cteBody = selects.join(' union all ')
			const base = this.state.query.clone()
			const keyConds = destCols
				.map(
					(destCol, i) =>
						`(${boundName}.__join_bound_c${i} = ${aliased}.${destCol} or (${boundName}.__join_bound_c${i} is null and ${aliased}.${destCol} is null))`
				)
				.join(' and ')
			let matchSql = ''
			let matchBindings: unknown[] = []
			if (matchIr !== null) {
				const remapped = compileInlineMatch(
					matchIr,
					{ outerAlias: aliased, boundAlias: boundName },
					transferCols,
					extraCols
				)
				matchSql = ` and (${remapped.text})`
				matchBindings = remapped.bindings
			}
			const joinKind =
				spec.mode === 'left' && spec.pushDirection === 'outer-dest' ? 'left join' : 'inner join'
			const joinFragment = `${joinKind} (${cteBody}) as ${boundName} on ${keyConds}${matchSql}`
			const joined = base.joinRaw(joinFragment, [...bindings, ...matchBindings] as never[])
			const fetched = await postProcessKnexQuery<Row>(joined as unknown as Promise<Row[]>)
			spec.onBatch?.(batch.length)
			for (const row of fetched) {
				const clean = stripInlineAux(row as unknown as Record<string, unknown>)
				const hash = stableKeyOf(clean)
				if (seenDest.has(hash)) continue
				seenDest.add(hash)
				out.push(clean as unknown as Row)
			}
		}
		return out
	}

	/** Whether this connection's dialect serves full returning snapshots. */
	supportsWriteReturning(): boolean {
		const raw =
			(this.knex as unknown as { client?: { dialect?: string; config?: { client?: string } } })
				.client?.dialect ??
			(this.knex as unknown as { client?: { config?: { client?: string } } }).client?.config
				?.client ??
			''
		const dialect = String(raw).toLowerCase()
		return (
			dialect === 'pg' ||
			dialect === 'postgres' ||
			dialect === 'postgresql' ||
			dialect === 'redshift' ||
			dialect === 'cockroachdb' ||
			dialect === 'pglite' ||
			dialect === 'sqlite3' ||
			dialect === 'better-sqlite3'
		)
	}
	/** @internal Current query state for provider compilation. */
	get __state(): KnexQueryState<Entry> {
		return this.state
	}
	protected cloneWith(
		mutate: (query: Knex.QueryBuilder) => Knex.QueryBuilder,
		patch?: Partial<Omit<KnexQueryState<Entry>, 'query' | 'tableName'>>
	): KnexQueryable<Entry> {
		return new KnexQueryable<Entry>(
			this.knex as Knex,
			this.state.tableName,
			{
				...this.state,
				...(patch ?? {}),
				composed: true,
				query: mutate(this.state.query.clone()),
			},
			this.owner
		)
	}
	private async materializeInputRows(): Promise<Entry[]> {
		if ((this.state as unknown as { scalarMode?: boolean }).scalarMode) {
			const rows = (await this.state.query.clone()) as unknown as Record<string, unknown>[]
			return unwrapScalar(rows) as unknown as Entry[]
		}
		return postProcessKnexQuery(this.state.query.clone()) as Promise<Entry[]>
	}
	where(predicate: Predicate<Entry>): Queryable<Entry> {
		return this.cloneWith(toKnexPartialWhere(predicate))
	}
	select<Output>(selector: (entry: Entry) => Output): Queryable<Output> {
		try {
			const parsed = parseObject(selector as (entry: Entry) => Record<string, unknown>)
			return this.cloneWith(toKnexSelect(parsed)) as unknown as KnexQueryable<Output>
		} catch {
			const scalar = parseScalarLambda(selector)
			const next = this.cloneWith(toKnexSelectScalar(scalar)) as unknown as KnexQueryable<Output>
			next.state.scalarMode = true
			return next
		}
	}
	async toArray(): Promise<Entry[]> {
		if ((this.state as unknown as { scalarMode?: boolean }).scalarMode) {
			const rows = (await this.state.query) as unknown as Record<string, unknown>[]
			return unwrapScalar(rows) as unknown as Entry[]
		}
		return postProcessKnexQuery(this.state.query as unknown as Promise<object[]>) as Promise<
			Entry[]
		>
	}
	private async *iterateRows(): AsyncGenerator<Entry, void, void> {
		const scalar = (this.state as unknown as { scalarMode?: boolean }).scalarMode === true
		const stream: AsyncIterable<Record<string, unknown>> = this.state.query.stream({
			objectMode: true,
		}) as unknown as AsyncIterable<Record<string, unknown>>
		try {
			for await (const row of stream) {
				if (scalar) {
					yield (row as Record<string, unknown>).value as unknown as Entry
					continue
				}
				const [mapped] = await postProcessKnexQuery<Record<string, unknown>>(Promise.resolve([row]))
				yield mapped as unknown as Entry
			}
		} finally {
			// Early `break` out of `for await` lands here: destroy the cursor
			// so the driver stops fetching instead of draining the table.
			const readable = stream as unknown as { destroy?: () => void; destroyed?: boolean }
			if (typeof readable.destroy === 'function' && readable.destroyed !== true) {
				readable.destroy()
			}
		}
	}
	/** Row-by-row cursor streaming: `for await` never buffers the full set. */
	[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		return this.iterateRows()
	}
	/**
	 * Deferred plan inspection: compile the composed query to parameterized
	 * SQL without executing anything (`executedQueries` stays empty).
	 */
	toSQL(): { sql: string; bindings: unknown[] } {
		const built = this.state.query.toSQL()
		return { sql: built.sql, bindings: [...(built.bindings as unknown[])] }
	}
	/**
	 * Statement list for the composed query. Single-element today; grows
	 * if composition ever needs multi-statement lowering (then this and the
	 * budget table in `tests/diagnostics.test.ts` update together).
	 */
	toQueryPlan(): { sql: string; bindings: unknown[] }[] {
		return [this.toSQL()]
	}
	private async probe(limit: number): Promise<Entry[]> {
		return postProcessKnexQuery<Entry>(this.state.query.clone().limit(limit))
	}
	async first(predicate?: Predicate<Entry>): Promise<Entry> {
		const q =
			predicate === undefined || predicate === null
				? this
				: (this.cloneWith(toKnexPartialWhere(predicate)) as KnexQueryable<Entry>)
		const rows = await q.probe(1)
		if (rows.length === 0)
			throw new InvalidOperationException('Sequence contains no elements (first)')
		return rows[0]
	}
	firstOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return firstOrDefaultImpl(this, predicate, dft)
	}
	async single(predicate?: Predicate<Entry>): Promise<Entry> {
		const q =
			predicate === undefined || predicate === null
				? this
				: (this.cloneWith(toKnexPartialWhere(predicate)) as KnexQueryable<Entry>)
		const rows = await q.probe(2)
		if (rows.length === 0)
			throw new InvalidOperationException('Sequence contains no elements (single)')
		if (rows.length > 1)
			throw new InvalidOperationException('Sequence contains more than one element (single)')
		return rows[0]
	}
	singleOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return singleOrDefaultImpl(this, predicate, dft)
	}
	async last(predicate?: Predicate<Entry>): Promise<Entry> {
		const q =
			predicate === undefined || predicate === null
				? this
				: (this.cloneWith(toKnexPartialWhere(predicate)) as KnexQueryable<Entry>)
		if (q.state.orders.length === 0) {
			// Unordered: COUNT probe, then the last row by offset — never
			// materialize the full set. Empty table throws InvalidOperation.
			const total = await q.count()
			if (total === 0) throw new InvalidOperationException('Sequence contains no elements (last)')
			const rows = await postProcessKnexQuery<Entry>(
				q.state.query
					.clone()
					.offset(total - 1)
					.limit(1)
			)
			if (rows.length === 0)
				throw new InvalidOperationException('Sequence contains no elements (last)')
			return rows[0]
		}
		const ro = reverseOrders(q.state.orders)
		const rows = await postProcessKnexQuery<Entry>(
			toKnexOrderChain(ro)(q.state.query.clone()).limit(1)
		)
		if (rows.length === 0)
			throw new InvalidOperationException('Sequence contains no elements (last)')
		return rows[0]
	}
	lastOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return lastOrDefaultImpl(this, predicate, dft)
	}
	async elementAt(index: number): Promise<Entry> {
		if (!Number.isInteger(index) || index < 0)
			throw new Error(`elementAt(index) requires a non-negative integer, got ${index}`)
		const rows = await postProcessKnexQuery<Entry>(this.state.query.clone().offset(index).limit(1))
		if (rows.length === 0)
			throw new InvalidOperationException(`Index ${index} is out of range (elementAt)`)
		return rows[0]
	}
	elementAtOrDefault(index: number, dft?: Entry | null): Promise<Entry | null> {
		return elementAtOrDefaultImpl(this, index, dft)
	}
	async any(predicate?: Predicate<Entry>): Promise<boolean> {
		const base =
			predicate === undefined || predicate === null
				? this
				: (this.cloneWith(toKnexPartialWhere(predicate)) as KnexQueryable<Entry>)
		const rows = await (base.state.query
			.clone()
			.select((base.knex as Knex).raw('1 as v'))
			.limit(1) as Promise<unknown[]>)
		return rows.length > 0
	}
	async all(predicate: Predicate<Entry>): Promise<boolean> {
		const neg = await this.negated(predicate)
		return neg.length === 0
	}
	private async negated(predicate: Predicate<Entry>): Promise<Entry[]> {
		const mutator = toKnexNegatedPartialWhere(predicate)
		const q = mutator(this.state.query.clone()) as Knex.QueryBuilder
		return postProcessKnexQuery<Entry>(q.limit(1))
	}
	async contains(value: Entry): Promise<boolean> {
		// One statement: run the sequence query itself, then compare client-side.
		// Scalar sequences (`select(u => u.col)`) compare the unwrapped value;
		// object rows compare by value equality (stableKey).
		if ((this.state as { scalarMode?: boolean }).scalarMode) {
			const vals = (await this.toArray()) as unknown[]
			const target = (value as unknown as { value?: unknown })?.value ?? value
			return vals.some((v) => v === target || stableKey(v) === stableKey(target))
		}
		const full = await this.materializeInputRows()
		return full.some((r) => stableKey(r) === stableKey(value))
	}
	async sequenceEqual(other: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		assertReadableQueryable(other, 'sequenceEqual')
		// Two-probe strategy: COUNT first —
		// a length mismatch returns false without fetching rows; otherwise
		// pairwise-compare a single fetch.
		// NOTE: assumes an async source when `toArray` is a promise; sync sources
		// and Node-22-generator-style iterables fall to the spread branch.
		const b = isKnexQueryable(other)
			? await (other as Queryable<Entry>).toArray()
			: isSyncQueryable(other)
				? [...(await this.toRows(other as Queryable<Entry>))]
				: [...(other as Iterable<Entry>)]
		const myCount = Number((await this.aggregateBase().count('* as count').first())?.count ?? 0)
		if (myCount !== b.length) return false
		const a = await this.materializeInputRows()
		if (a.length !== b.length) return false
		return a.every((v, i) => stableKey(v) === stableKey(b[i]))
	}
	private toRows(other: Queryable<Entry> | IterableRoot<Entry>): Promise<Entry[]> {
		assertReadableQueryable(other, 'set operation other')
		assertSameExecutionContext(this.knex, other, 'set operation')
		if (isKnexQueryable(other)) return (other as Queryable<Entry>).toArray() as Promise<Entry[]>
		if (isSyncQueryable(other))
			return Promise.resolve((other as unknown as { toArray(): Entry[] }).toArray())
		return Promise.resolve([...(other as Iterable<Entry>)])
	}
	private setOp(
		other: Queryable<Entry> | IterableRoot<Entry>,
		kind: 'union' | 'unionAll' | 'intersect' | 'except'
	): Queryable<Entry> {
		assertReadableQueryable(other, 'set operation other')
		assertSameExecutionContext(this.knex, other, 'set operation')
		const inner = asKnexQuery<Entry>(other)
		if (!inner)
			throw new Error(
				'Knex set operations over in-memory rows are materialized client-side: pass a KnexQueryable or use toArray() first'
			)
		const combined = toKnexSetOp({
			kind,
			left: this.state.query.clone(),
			right: inner.state.query.clone(),
		})
		return new KnexQueryable<Entry>(
			this.knex as Knex,
			this.state.tableName,
			{
				...this.state,
				composed: true,
				query: combined,
			},
			this.owner
		)
	}
	concat(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'concat')
		if (isKnexQueryable(other)) return this.setOp(other, 'unionAll')
		if (isSyncQueryable(other))
			return this.fromRowsClient(async () => [
				...(await this.materializeInputRows()),
				...(other as unknown as { toArray(): Entry[] }).toArray(),
			])
		return this.fromRowsClient(async () => [
			...(await this.materializeInputRows()),
			...(other as Iterable<Entry>),
		])
	}
	union(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'union')
		if (isKnexQueryable(other)) return this.setOp(other, 'union')
		return this.fromRowsClient(async () =>
			this.applyClientSet(await this.materializeInputRows(), await this.toRows(other), 'union')
		)
	}
	unionBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'unionBy')
		assertSameExecutionContext(this.knex, other, 'unionBy')
		if (!isKnexQueryable(other))
			return this.fromRowsClient(async () =>
				this.applyClientSetBy(
					await this.materializeInputRows(),
					await this.toRows(other),
					keySelector,
					'union'
				)
			)
		// Keyed union in one statement: UNION ALL the two branches, then keep the
		// first row per key with ROW_NUMBER() outside the union (so both branches
		// keep identical column counts).
		const kb = parseScalarLambda(keySelector as (entry: Entry) => Key)
		if (!(kb instanceof DbVariable)) {
			throw new Error(
				'unionBy() with a computed key expression is not supported on Knex: use a plain column key, or materialize with toArray() first'
			)
		}
		if (!asKnexQuery<Entry>(other)) {
			throw new Error(
				'Knex unionBy of an async Queryable is not supported: pass a table name, a KnexQueryable, or In[] rows'
			)
		}
		const knex = this.knex as Knex
		const unioned = toKnexSetOp({
			kind: 'unionAll',
			left: this.state.query.clone(),
			right: (asKnexQuery<Entry>(other) as KnexQueryable<Entry>).state.query.clone(),
		})
		const keyExpr = toKnexExpr(kb)
		const inner = knex
			.queryBuilder()
			.select('*')
			.select(
				knex.raw(
					`ROW_NUMBER() OVER (PARTITION BY ${keyExpr.text}) as __rn`,
					keyExpr.bindings as string[]
				)
			)
			.from(unioned.as('__u'))
		const rebuilt = knex.queryBuilder().select('*').from(inner.as('__d')).where('__rn', 1)
		return new KnexQueryable<Entry>(
			knex,
			this.state.tableName,
			{
				...this.state,
				composed: true,
				query: rebuilt,
			},
			this.owner
		)
	}
	intersect(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'intersect')
		if (isKnexQueryable(other)) return this.setOp(other, 'intersect')
		return this.fromRowsClient(async () =>
			this.applyClientSet(await this.materializeInputRows(), await this.toRows(other), 'intersect')
		)
	}
	intersectBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'intersectBy')
		assertSameExecutionContext(this.knex, other, 'intersectBy')
		if (!isKnexQueryable(other))
			return this.fromRowsClient(async () =>
				this.applyClientSetBy(
					await this.materializeInputRows(),
					await this.toRows(other),
					keySelector,
					'intersect'
				)
			)
		// Keys present on both sides (INTERSECT of projected keys), then keep
		// outer rows whose key is in that set — single statement via WHERE IN.
		const kb = parseScalarLambda(keySelector as (entry: Entry) => Key)
		if (!(kb instanceof DbVariable)) {
			throw new Error(
				'intersectBy() with a computed key expression is not supported on Knex: use a plain column key, or materialize with toArray() first'
			)
		}
		const inner = asKnexQuery<Entry>(other)
		if (!inner) {
			throw new Error(
				'Knex intersectBy of an async Queryable is not supported: pass a table name, a KnexQueryable, or In[] rows'
			)
		}
		const knex = this.knex as Knex
		// Simplest single-column form: WHERE <key> IN (<inner keys subquery>).
		const mine = this.state.query.clone()
		const out = mine.whereIn(
			(kb as DbVariable).name,
			(asKnexQuery<Entry>(other) as KnexQueryable<Entry>).state.query
				.clone()
				.clearSelect()
				.select((kb as DbVariable).name)
		)
		return new KnexQueryable<Entry>(
			knex,
			this.state.tableName,
			{
				...this.state,
				composed: true,
				query: out,
			},
			this.owner
		)
	}
	except(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'except')
		if (isKnexQueryable(other)) return this.setOp(other, 'except')
		return this.fromRowsClient(async () =>
			this.applyClientSet(await this.materializeInputRows(), await this.toRows(other), 'except')
		)
	}
	exceptBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'exceptBy')
		assertSameExecutionContext(this.knex, other, 'exceptBy')
		if (!isKnexQueryable(other))
			return this.fromRowsClient(async () =>
				this.applyClientSetBy(
					await this.materializeInputRows(),
					await this.toRows(other),
					keySelector,
					'except'
				)
			)
		// Keep outer rows whose key is absent from the inner side — single
		// statement via WHERE NOT IN. Plain-column keys only.
		const kb = parseScalarLambda(keySelector as (entry: Entry) => Key)
		if (!(kb instanceof DbVariable)) {
			throw new Error(
				'exceptBy() with a computed key expression is not supported on Knex: use a plain column key, or materialize with toArray() first'
			)
		}
		if (!asKnexQuery<Entry>(other)) {
			throw new Error(
				'Knex exceptBy of an async Queryable is not supported: pass a table name, a KnexQueryable, or In[] rows'
			)
		}
		const knex = this.knex as Knex
		const mine = this.state.query.clone()
		const out = mine.whereNotIn(
			(kb as DbVariable).name,
			(asKnexQuery<Entry>(other) as KnexQueryable<Entry>).state.query
				.clone()
				.clearSelect()
				.select((kb as DbVariable).name)
		)
		return new KnexQueryable<Entry>(
			knex,
			this.state.tableName,
			{
				...this.state,
				composed: true,
				query: out,
			},
			this.owner
		)
	}
	distinctBy<Key>(keySelector: (entry: Entry) => Key): Queryable<Entry> {
		// First-wins parity with Array via a window function: ROW_NUMBER() OVER
		// (PARTITION BY <key>) numbers rows per key, then the outer query keeps
		// rn = 1. Single-column keys only; expression keys reject explicitly.
		// (sqlite ≥3.25, pg, mssql support window functions; mysql 8+ too.)
		const keyDb = parseScalarLambda(keySelector as (entry: Entry) => Key)
		const keyExpr = toKnexExpr(keyDb)
		const keyCol = keyDb instanceof DbVariable ? keyDb.name : null
		if (keyCol === null) {
			throw new Error(
				'distinctBy() with a computed key expression is not supported on Knex: use groupBy() plus an aggregate, or materialize with toArray() first'
			)
		}
		const knex = this.knex as Knex
		const inner = this.state.query
			.clone()
			.select(
				knex.raw(
					`*, ROW_NUMBER() OVER (PARTITION BY ${keyExpr.text}) as __rn`,
					keyExpr.bindings as string[]
				)
			)
		const outer = knex
			.queryBuilder()
			.select('*')
			.from(inner.as('__d'))
			.where('__rn', 1)
			.select(knex.raw('*'))
		void outer
		// Rebuild over the windowed subquery: one statement, first row per key.
		const rebuilt = knex.queryBuilder().select('*').from(inner.as('__d')).where('__rn', 1)
		return new KnexQueryable<Entry>(
			knex,
			this.state.tableName,
			{
				...this.state,
				composed: true,
				query: rebuilt,
			},
			this.owner
		)
	}
	private fromRowsClient(fn: () => Promise<Entry[]>): Queryable<Entry> {
		const knex = this.knex as Knex
		const table = this.state.tableName
		const src = new KnexClientRowsQueryable<Entry>(knex, table, fn, this.state.orders, this.owner)
		return src as unknown as Queryable<Entry>
	}
	private async applyClientSet(a: Entry[], b: Entry[], op: string): Promise<Entry[]> {
		if (op === 'union') {
			const seen = new Set<string>()
			const out: Entry[] = []
			for (const r of [...a, ...b]) {
				const k = stableKey(r)
				if (!seen.has(k)) {
					seen.add(k)
					out.push(r)
				}
			}
			return out
		}
		if (op === 'intersect') {
			const bs = new Set(b.map(stableKey))
			const seen = new Set<string>()
			const out: Entry[] = []
			for (const r of a) {
				const k = stableKey(r)
				if (bs.has(k) && !seen.has(k)) {
					seen.add(k)
					out.push(r)
				}
			}
			return out
		}
		const bs = new Set(b.map(stableKey))
		const seen = new Set<string>()
		const out: Entry[] = []
		for (const r of a) {
			const k = stableKey(r)
			if (!bs.has(k) && !seen.has(k)) {
				seen.add(k)
				out.push(r)
			}
		}
		return out
	}
	private async applyClientSetBy<Key>(
		_a: Entry[],
		_b: Entry[],
		_k: (entry: Entry) => Key,
		_op: string
	): Promise<Entry[]> {
		// Keyed variants dedup/filter by key but keep first-seen rows (C# IntersectBy/ExceptBy semantics).
		const ka = _a.map((r) => stableKeyOf(_k(r)))
		const kb = new Set(_b.map((r) => stableKeyOf(_k(r))))
		const seen = new Set<string>()
		const out: Entry[] = []
		const keep = (i: number): boolean =>
			_op === 'union'
				? !seen.has(ka[i])
				: _op === 'intersect'
					? kb.has(ka[i]) && !seen.has(ka[i])
					: !kb.has(ka[i]) && !seen.has(ka[i])
		_a.forEach((r, i) => {
			if (keep(i)) {
				seen.add(ka[i])
				out.push(r)
			}
		})
		return out
	}
	reverse(): Queryable<Entry> {
		if (this.state.orders.length === 0)
			throw new Error(
				'reverse() without ordering is not supported on Knex: add orderBy() first or materialize with toArray()'
			)
		const ro = reverseOrders(this.state.orders)
		return new KnexQueryable<Entry>(
			this.knex as Knex,
			this.state.tableName,
			{
				...this.state,
				orders: ro,
				query: toKnexOrderChain(ro)(this.state.query.clone().clear('order') as Knex.QueryBuilder),
			},
			this.owner
		)
	}
	groupJoin<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		return this.groupJoinImpl(inner, outerKey, innerKey, result)
	}

	selectMany<Output>(
		_selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		throw new Error(
			'selectMany() is not supported on Knex: there is no nested table per row — use join or materialize with toArray() first'
		)
	}

	private groupJoinImpl<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		assertReadableQueryable(inner, 'groupJoin')
		assertSameExecutionContext(this.knex, inner, 'groupJoin')
		// Knex joins another table or a composed subquery: table names and
		// KnexQueryable inners (plain or composed) work; in-memory rows need data.
		let innerTable: string = ''
		let innerSubquery: Knex.QueryBuilder | null = null
		if (typeof inner === 'string') innerTable = inner
		else if (isKnexQueryable(inner)) {
			const innerQ = asKnexQuery<Inner>(inner) as KnexQueryable<Inner>
			const st = innerQ.state
			if (!st.composed && !(st as unknown as { scalarMode?: boolean }).scalarMode) {
				innerTable = innerQ.tableName
			} else {
				innerSubquery = st.query.clone()
			}
		} else {
			throw new Error(
				'Knex groupJoin of in-memory rows is not supported: pass a table name or a KnexQueryable over one table'
			)
		}
		const parsedOuterKey = parseValue(outerKey as (entry: Entry) => LxValue, 'outer')
		const parsedInnerKey = parseValue(innerKey as unknown as (entry: Entry) => LxValue, 'inner')
		const parsedResult = parseGroupJoinResult<OuterOf<Entry>, Inner, Result>(result as never)
		const innerAlias = innerSubquery
			? nextSubqueryAlias(this.state.subqueryCount)
			: nextJoinAlias(this.state.joinCount)
		const groupScope = { outerAlias: this.state.rootAlias, innerAlias }
		const keyExpr = toKnexExpr(parsedOuterKey, false, groupScope)
		const keyColumn =
			parsedOuterKey instanceof DbVariable ? parsedOuterKey.name.replace(/^__outer\./, '') : null
		const specScope = { outerAlias: this.state.rootAlias, innerAlias }
		const outerSelects: { alias: string; expr: DbValue | DbObject<unknown> }[] = []
		const aggregates: {
			alias: string
			op: string
			arg: DbValue | null
			filters: DbValue[]
		}[] = []
		for (const [alias, value] of Object.entries(parsedResult.properties)) {
			if (value instanceof DbObject) {
				throw new Error(
					`Unsupported groupJoin projection '${alias}': nested objects are not supported; project flat outer columns and group aggregates.`
				)
			}
			if (
				value instanceof DbVariable &&
				(value.name === '__key' || value.name.startsWith('__key.'))
			) {
				throw new Error(
					`Unsupported groupJoin projection '${alias}': the group key rides on the join keys; project outer columns instead of the bare group key.`
				)
			}
			if (
				value instanceof DbOperator &&
				['__count', '__sum', '__avg', '__min', '__max'].includes(value.operator)
			) {
				const filters = (value as unknown as { aggFilters?: DbValue[] }).aggFilters ?? []
				const arg = value.operands.length === 0 ? null : (value.operands[0] as DbValue)
				if (arg !== null && !isInnerRef(arg)) {
					throw new Error(
						`Unsupported groupJoin aggregate '${alias}': aggregates must reference the group (g), not outer columns.`
					)
				}
				aggregates.push({ alias, op: value.operator, arg, filters })
				continue
			}
			// Anything else must be an outer-column expression (scoped `__outer.*`).
			outerSelects.push({ alias, expr: value as DbValue })
		}
		void specScope
		// Reject unsupported result shapes BEFORE emitting SQL: groupJoin rows
		// only support flat outer-column projections + group aggregates.
		const badOuter = outerSelects.find(({ expr }) => !isOuterRef(expr))
		if (badOuter) {
			throw new Error(
				`Unsupported groupJoin projection '${badOuter.alias}': only outer columns (o.*) and group aggregates (g.count/sum/avg/min/max) are supported.`
			)
		}
		const clause = toKnexGroupJoin({
			outerAlias: this.state.rootAlias,
			innerTable: innerTable ?? '',
			innerSubquery: innerSubquery ?? undefined,
			innerAlias,
			outerKey: parsedOuterKey,
			innerKey: parsedInnerKey,
			keyColumn,
			keyExpr,
			outerSelects: outerSelects as never,
			aggregates: aggregates as never,
			mode: 'left',
		})
		const patch: Partial<Omit<KnexQueryState<Entry>, 'query' | 'tableName'>> =
			innerSubquery != null
				? { joinCount: this.state.joinCount + 1, subqueryCount: this.state.subqueryCount + 1 }
				: { joinCount: this.state.joinCount + 1 }
		const combined = this.cloneWith(clause, patch) as unknown as KnexQueryable<Result>
		// Post-process renames `__gj_key` away: groupJoin rows carry only the
		// projected shape. The key column itself is preserved when projected.
		return combined
	}
	orderBy(selector: (entry: Entry) => any): Queryable<Entry> {
		return this.orderByInternal(selector, 'asc')
	}
	orderByDescending(selector: (entry: Entry) => any): Queryable<Entry> {
		return this.orderByInternal(selector, 'desc')
	}
	thenBy(selector: (entry: Entry) => any): Queryable<Entry> {
		return this.thenByInternal(selector, 'asc')
	}
	thenByDescending(selector: (entry: Entry) => any): Queryable<Entry> {
		return this.thenByInternal(selector, 'desc')
	}
	private orderByInternal(
		selector: (entry: Entry) => any,
		direction: 'asc' | 'desc'
	): Queryable<Entry> {
		const parsed = parseValue(selector)
		const orders: KnexOrdering[] = [{ selector: parsed, direction }]
		return this.cloneWith(toKnexOrderChain(orders), { orders })
	}
	private thenByInternal(
		selector: (entry: Entry) => any,
		direction: 'asc' | 'desc'
	): Queryable<Entry> {
		const parsed = parseValue(selector)
		const orders: KnexOrdering[] = [...this.state.orders, { selector: parsed, direction }]
		return this.cloneWith(toKnexOrderChain(orders), { orders })
	}
	skip(n: number): Queryable<Entry> {
		if (!Number.isInteger(n) || n < 0)
			throw new Error(`skip(n) requires a non-negative integer, got ${n}`)
		return this.cloneWith(
			(q) =>
				this.state.takeCount === null ? q.offset(n).limit(-1) : q.offset(this.state.skipCount + n),
			{ skipCount: this.state.skipCount + n }
		)
	}
	take(n: number): Queryable<Entry> {
		if (!Number.isInteger(n) || n < 0)
			throw new Error(`take(n) requires a non-negative integer, got ${n}`)
		const next = this.state.takeCount === null ? n : Math.min(this.state.takeCount, n)
		return this.cloneWith((q) => q.limit(next), { takeCount: next })
	}
	distinct(): Queryable<Entry> {
		return this.cloneWith((q) => q.distinct(), { distinctFlag: true })
	}
	join<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		mode: JoinKind = 'inner'
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
		assertSameExecutionContext(this.knex, inner, 'join')
		let innerTable: string = ''
		let innerSubquery: Knex.QueryBuilder | null = null
		if (typeof inner === 'string') innerTable = inner
		else if (isKnexQueryable(inner)) {
			const innerQ = asKnexQuery<Inner>(inner) as KnexQueryable<Inner>
			const st = innerQ.state
			if (!st.composed && !(st as unknown as { scalarMode?: boolean }).scalarMode) {
				// Plain-table inner: keep the single-table join path so emitted
				// SQL for existing operators stays byte-identical.
				innerTable = innerQ.tableName
			} else {
				// Composed inner (filtered/ordered/paged/joined/grouped):
				// embed its built query as an aliased subquery.
				innerSubquery = st.query.clone()
			}
		} else
			throw new Error(
				'Knex join of in-memory rows is not supported: pass a table name or a KnexQueryable over one table'
			)
		// A grouped outer selects aggregates, not `table.*`: later join keys
		// (`__outer.col`) would compile against the base table and miss.
		// Wrap the grouped builder as `from(<grouped sql>) as <alias>` so the
		// outer scope addresses the grouped rows. Non-grouped outers keep
		// the existing builder path (byte-identical SQL).
		const outerNeedsWrap = this.state.query.toSQL().sql.toLowerCase().includes('group by')
		const outerAlias = outerNeedsWrap ? `__sqo${this.state.subqueryCount}` : this.state.rootAlias
		const outerBase: (query: Knex.QueryBuilder) => Knex.QueryBuilder = outerNeedsWrap
			? () => this.wrapSelfAsSubquery(outerAlias)
			: (query) => query
		const innerAlias = innerSubquery
			? nextSubqueryAlias(this.state.subqueryCount + (outerNeedsWrap ? 1 : 0))
			: nextJoinAlias(this.state.joinCount)
		const clause = (query: Knex.QueryBuilder): Knex.QueryBuilder =>
			toKnexJoin({
				innerTable: innerTable!,
				innerSubquery: innerSubquery ?? undefined,
				innerAlias,
				outerAlias,
				outerKey: parseValue(outerKey as (entry: Entry) => LxValue, 'outer'),
				innerKey: parseValue(innerKey as unknown as (entry: Entry) => LxValue, 'inner'),
				result: parseJoinResult(result),
				mode,
			})(outerBase(query))
		const patch: Partial<Omit<KnexQueryState<Entry>, 'query' | 'tableName'>> =
			innerSubquery != null
				? { joinCount: this.state.joinCount + 1, subqueryCount: this.state.subqueryCount + 1 }
				: { joinCount: this.state.joinCount + 1 }
		const withWrap = outerNeedsWrap
			? {
					...patch,
					rootAlias: outerAlias,
					hasSubqueryRoot: true,
					subqueryCount: (patch.subqueryCount ?? this.state.subqueryCount) + 1,
				}
			: patch
		return this.cloneWith(clause, withWrap) as unknown as KnexQueryable<Result>
	}
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result
	): Queryable<Result> {
		// The grouped builder selects aggregates, not `table.*`: any later
		// operator (join/set-op/aggregate/probe) sees a composed builder, so
		// mark the state. Join inners are routed to subquery embedding while
		// plain post-group terminals reuse this same builder directly.
		return this.cloneWith(
			toKnexGroupBy(parseValue(keySelector), parseGroupResult<Entry, Key, Result>(resultSelector))
		) as unknown as KnexQueryable<Result>
	}
	/**
	 * Wrap the current builder as `select * from (<built sql>) as <alias>` so
	 * later operators see a single addressable row source instead of a raw
	 * grouped/table builder. Used for grouped outers entering a join.
	 */
	private wrapSelfAsSubquery(alias: string): Knex.QueryBuilder {
		const knex = this.knex as Knex
		const built = this.state.query.toSQL()
		return knex
			.queryBuilder()
			.select('*')
			.from(knex.raw(`(${built.sql}) as ??`, [...(built.bindings as never[]), alias] as never))
	}
	aggregateBy<Key, Acc>(
		_k: (entry: Entry) => Key,
		_s: Acc,
		_f: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		// TODO(compute-at-home): lower to `groupBy` + SUM/COUNT/AVG/MIN/MAX, run `func` client-side.
		throw new Error(
			'aggregateBy() with an arbitrary fold is not supported on Knex yet: use groupBy() plus sum/count/avg/min/max, or materialize with toArray() first'
		)
	}
	average(): Promise<number>
	average(selector: (entry: Entry) => number): Promise<number>
	average(selector?: (entry: Entry) => number): Promise<number> {
		return this.avg(selector as (entry: Entry) => number)
	}
	order(): Queryable<Entry> {
		// Natural order over the currently selected scalar.
		if ((this.state as unknown as { scalarMode?: boolean }).scalarMode) {
			const knex = this.knex as Knex
			const out = this.state.query.clone().orderBy('value', 'asc')
			return new KnexQueryable<Entry>(
				knex,
				this.state.tableName,
				{
					...this.state,
					composed: true,
					query: out,
				},
				this.owner
			)
		}
		throw new Error(
			'order() without a scalar selection is not supported on Knex: select a scalar first (e.g. .select(u => u.age).order()), or materialize with toArray() first'
		)
	}
	orderDescending(): Queryable<Entry> {
		if ((this.state as unknown as { scalarMode?: boolean }).scalarMode) {
			const knex = this.knex as Knex
			const out = this.state.query.clone().orderBy('value', 'desc')
			return new KnexQueryable<Entry>(
				knex,
				this.state.tableName,
				{
					...this.state,
					composed: true,
					query: out,
				},
				this.owner
			)
		}
		throw new Error(
			'orderDescending() without a scalar selection is not supported on Knex: select a scalar first (e.g. .select(u => u.age).orderDescending()), or materialize with toArray() first'
		)
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return this.groupBy(keySelector as (entry: Entry) => LxValue, (key, g) => ({
			key: key as unknown as Key,
			count: g.count(),
		})) as unknown as Queryable<{ key: Key; count: number }>
	}
	cast<Output>(fn: (entry: Entry) => Output): Queryable<Output> {
		// TODO(compute-at-home): sanctioned client-side escape hatch — JS
		// conversion over already-selected scalars (Knex select replaces the
		// projection, so this runs after materialization instead of re-projecting).
		const run = async (): Promise<Output[]> => {
			const rows = await this.materializeInputRows()
			return rows.map((r) => (fn as (x: Entry) => Output)(r))
		}
		return (this.fromRowsClient as unknown as (fn: () => Promise<Output[]>) => Queryable<Output>)(
			run
		)
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		try {
			return this.where(
				guard as unknown as (entry: Entry) => boolean
			) as unknown as Queryable<Output>
		} catch (e) {
			throw new Error(
				`ofType() guard is not translatable on Knex: ${(e as Error).message}. Materialize with toArray() first`
			)
		}
	}
	async count(predicate?: Predicate<Entry>): Promise<number> {
		const base = this.aggregateBase()
		if (predicate !== undefined && predicate !== null) {
			toKnexPartialWhere(predicate)(base)
		}
		const r = await base.count('* as count').first()
		return Number(r?.count ?? 0)
	}
	longCount(predicate?: Predicate<Entry>): Promise<number> {
		return this.count(predicate)
	}
	private aggregateBase(): Knex.QueryBuilder {
		if (this.state.skipCount === 0 && this.state.takeCount === null)
			return this.state.query.clone().clearSelect()
		return (this.knex as Knex).queryBuilder().select('*').from(this.state.query.clone().as('__agg'))
	}
	private async aggregateOne(
		fn: 'SUM' | 'AVG' | 'MIN' | 'MAX',
		selector?: (entry: Entry) => number
	): Promise<number> {
		if (!selector)
			throw new Error(
				`parameterless ${fn.toLowerCase()}() over a table row is not supported on Knex: pass a selector (e.g. .sum((u) => u.age)), or materialize scalars with toArray() first`
			)
		const inner = toKnexExpr(parseScalarLambda(selector as (entry: Entry) => number))
		const base = this.aggregateBase()
		const q = base.select(
			base.client.raw(`${fn}(${inner.text}) as value`, inner.bindings as string[])
		)
		const r = await q.first()
		if ((r?.value === null || r?.value === undefined) && fn !== 'SUM') throwEmpty(fn.toLowerCase())
		return Number(r?.value ?? 0)
	}
	async sum(): Promise<number>
	async sum(s: (entry: Entry) => number): Promise<number>
	async sum(s?: (entry: Entry) => number): Promise<number> {
		return this.aggregateOne('SUM', s as (entry: Entry) => number)
	}
	async avg(): Promise<number>
	async avg(s: (entry: Entry) => number): Promise<number>
	async avg(s?: (entry: Entry) => number): Promise<number> {
		return this.aggregateOne('AVG', s as (entry: Entry) => number)
	}
	async min(): Promise<number>
	async min(s: (entry: Entry) => number): Promise<number>
	async min(s?: (entry: Entry) => number): Promise<number> {
		return this.aggregateOne('MIN', s as (entry: Entry) => number)
	}
	async max(): Promise<number>
	async max(s: (entry: Entry) => number): Promise<number>
	async max(s?: (entry: Entry) => number): Promise<number> {
		return this.aggregateOne('MAX', s as (entry: Entry) => number)
	}
	async minBy<Key>(keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		const e = toKnexExpr(parseScalarLambda(keySelector as (entry: Entry) => Key))
		const rows = await postProcessKnexQuery<Entry>(
			this.state.query
				.clone()
				.orderByRaw(`${e.text} asc`, e.bindings as string[])
				.limit(1)
		)
		return rows[0] ?? null
	}
	async maxBy<Key>(keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		const e = toKnexExpr(parseScalarLambda(keySelector as (entry: Entry) => Key))
		const rows = await postProcessKnexQuery<Entry>(
			this.state.query
				.clone()
				.orderByRaw(`${e.text} desc`, e.bindings as string[])
				.limit(1)
		)
		return rows[0] ?? null
	}
	async aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc,
		resultSelector?: (acc: Acc) => any
	): Promise<any> {
		const rows = await this.materializeInputRows()
		let acc = seed
		for (const r of rows) acc = func(acc, r)
		return resultSelector ? resultSelector(acc) : acc
	}
	defaultIfEmpty(...dft: [Entry?]): Queryable<Entry> {
		const hasDefault = dft.length > 0
		return this.fromRowsClient(async () => {
			const rows = await this.materializeInputRows()
			if (rows.length > 0) return rows
			return hasDefault ? [dft[0] as Entry] : []
		})
	}
	async toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element>> {
		return buildDictionary(await this.toArray(), keySelector, elementSelector)
	}
	async toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element[]>> {
		return buildLookup(await this.toArray(), keySelector, elementSelector)
	}
	async toHashSet(): Promise<Set<Entry>> {
		return buildHashSet(await this.toArray())
	}
	async toList(): Promise<Entry[]> {
		return this.toArray()
	}
	get tableName(): string {
		return this.state.tableName
	}
}
/**
 * Client-side rows behind the `Queryable` shape, used when a Knex query can no
 * longer stay a single SQL statement.
 *
 * Created by `KnexQueryable.fromRowsClient()` when a set op mixes SQL with
 * in-memory rows (`concat`/`union`/`intersect`/`except` against an `Array`), or by
 * `defaultIfEmpty()` (needs the row count before deciding). Rows are fetched once
 * via `fn` and cached (`rows()`); later operators run in-memory through
 * `DirectQueryable` (`fromSync`/`fromSyncFull` re-wrap the cached rows and apply
 * one sync op, so chaining stays lazy).
 *
 * What this means for you: terminals (`toArray()`, `count()`, `first()`, …) work
 * exactly like on `KnexQueryable`, but no further SQL is emitted — everything
 * from here is in-memory. Operators that need the database (`join`, `groupBy`,
 * chained set ops, `minBy`/`maxBy`) throw `chained ops after a client-side set op
 * …: materialize with toArray() first`.
 *
 * @example
 * ```ts
 * // Knex rows + in-memory rows: the union is computed client-side,
 * // further where/select run in memory on the cached rows.
 * const q = provider.from<User>('users').union(extraRows).where((u) => u.age > 21)
 * await q.toArray()
 * ```
 *
 * @todo Cast rows in a MemQueryable and forward calls instead of throwing - check before if we shouldn't have a global option flag about this behavior
 */
class KnexClientRowsQueryable<T> implements Queryable<T> {
	readonly owner: object
	private knex: unknown
	/**
	 * @param knex - originating connection (kept for provenance; no SQL is emitted from here)
	 * @param table - originating table name (informational; `voidTable()` exposes it)
	 * @param fn - fetches the full row set once; result is cached by `rows()`
	 * @param ord - ordering carried for provenance (filtering operators preserve it)
	 * @param owner - provider provenance token shared with the parent query
	 */
	constructor(
		knex: unknown,
		private table: string,
		private fn: () => Promise<T[]>,
		private ord: KnexOrdering[],
		owner?: object
	) {
		this.knex = knex
		this.owner = owner ?? {}
	}
	private cache: T[] | null = null
	private async rows(): Promise<T[]> {
		if (this.cache === null) this.cache = await this.fn()
		return this.cache
	}
	where(_p: Predicate<T>): Queryable<T> {
		const filter = normalizeRequiredPredicate(_p as Predicate<T>, 'where')
		return KnexClientRowsQueryable.fromSync(this, (s) => s.where(filter as (row: T) => boolean))
	}
	select<O>(_s: (entry: T) => O): Queryable<O> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.select(_s)) as unknown as Queryable<O>
	}
	async toArray(): Promise<T[]> {
		return this.rows()
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<T, void, void> {
		for (const row of await this.rows()) yield row
	}
	async first(predicate?: Predicate<T>): Promise<T> {
		const filter = normalizeOptionalPredicate(predicate, 'first')
		const r = await this.rows()
		const row = filter ? r.find(filter) : r[0]
		if (row === undefined)
			throw new InvalidOperationException('Sequence contains no elements (first)')
		return row
	}
	async single(predicate?: Predicate<T>): Promise<T> {
		const filter = normalizeOptionalPredicate(predicate, 'single')
		const r = filter ? (await this.rows()).filter(filter) : await this.rows()
		if (r.length === 0)
			throw new InvalidOperationException('Sequence contains no elements (single)')
		if (r.length > 1)
			throw new InvalidOperationException('Sequence contains more than one element (single)')
		return r[0]
	}
	async last(predicate?: Predicate<T>): Promise<T> {
		const filter = normalizeOptionalPredicate(predicate, 'last')
		const r = filter ? (await this.rows()).filter(filter) : await this.rows()
		if (r.length === 0) throw new InvalidOperationException('Sequence contains no elements (last)')
		return r[r.length - 1]
	}
	async elementAt(i: number): Promise<T> {
		const r = await this.rows()
		if (i < 0 || i >= r.length)
			throw new InvalidOperationException(`Index ${i} is out of range (elementAt)`)
		return r[i]
	}
	async any(p?: Predicate<T>): Promise<boolean> {
		const filter = normalizeOptionalPredicate(p, 'any')
		const r = await this.rows()
		return filter ? r.some(filter) : r.length > 0
	}
	async all(p: Predicate<T>): Promise<boolean> {
		const filter = normalizeRequiredPredicate(p, 'all')
		return (await this.rows()).every(filter)
	}
	async contains(v: T): Promise<boolean> {
		return (await this.rows()).some((x) => JSON.stringify(x) === JSON.stringify(v))
	}
	firstOrDefault(predicate?: Predicate<T> | null, dft?: T | null): Promise<T | null> {
		return firstOrDefaultImpl(this, predicate, dft)
	}
	singleOrDefault(predicate?: Predicate<T> | null, dft?: T | null): Promise<T | null> {
		return singleOrDefaultImpl(this, predicate, dft)
	}
	lastOrDefault(predicate?: Predicate<T> | null, dft?: T | null): Promise<T | null> {
		return lastOrDefaultImpl(this, predicate, dft)
	}
	elementAtOrDefault(index: number, dft?: T | null): Promise<T | null> {
		return elementAtOrDefaultImpl(this, index, dft)
	}
	unionBy<Key>(
		other: Queryable<T> | IterableRoot<T>,
		keySelector: (entry: T) => Key
	): Queryable<T> {
		assertReadableQueryable(other, 'unionBy')
		return KnexClientRowsQueryable.fromSyncFull<T>(this.rows(), this.owner, (s) =>
			s.unionBy(other as unknown as SyncQueryable<T>, keySelector)
		)
	}
	intersectBy<Key>(
		other: Queryable<T> | IterableRoot<T>,
		keySelector: (entry: T) => Key
	): Queryable<T> {
		assertReadableQueryable(other, 'intersectBy')
		return KnexClientRowsQueryable.fromSyncFull<T>(this.rows(), this.owner, (s) =>
			s.intersectBy(other as unknown as SyncQueryable<T>, keySelector)
		)
	}
	exceptBy<Key>(
		other: Queryable<T> | IterableRoot<T>,
		keySelector: (entry: T) => Key
	): Queryable<T> {
		assertReadableQueryable(other, 'exceptBy')
		return KnexClientRowsQueryable.fromSyncFull<T>(this.rows(), this.owner, (s) =>
			s.exceptBy(other as unknown as SyncQueryable<T>, keySelector)
		)
	}
	distinctBy<Key>(keySelector: (entry: T) => Key): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.distinctBy(keySelector))
	}
	groupJoin<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		outerKey: (entry: T) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: T, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		assertReadableQueryable(inner, 'groupJoin')
		return KnexClientRowsQueryable.fromSyncFull<T>(this.rows(), this.owner, (s) =>
			s.groupJoin(inner as unknown as SyncQueryable<Inner>, outerKey, innerKey, result)
		) as unknown as Queryable<Result>
	}
	selectMany<Output>(
		selector: (entry: T) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		return KnexClientRowsQueryable.fromSync(this, (s) =>
			s.selectMany(selector)
		) as unknown as Queryable<Output>
	}
	orderBy(selector: (entry: T) => any): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.orderBy(selector))
	}
	orderByDescending(selector: (entry: T) => any): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.orderByDescending(selector))
	}
	thenBy(selector: (entry: T) => any): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.thenBy(selector))
	}
	thenByDescending(selector: (entry: T) => any): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.thenByDescending(selector))
	}
	async sequenceEqual(o: Queryable<T> | IterableRoot<T>): Promise<boolean> {
		assertReadableQueryable(o, 'sequenceEqual')
		const a = await this.rows()
		let b: T[]
		if (isKnexQueryable(o)) b = await (o as Queryable<T>).toArray()
		else if (isSyncQueryable(o)) b = (o as unknown as { toArray(): T[] }).toArray()
		else b = [...(o as Iterable<T>)]
		return a.length === b.length && a.every((v, i) => JSON.stringify(v) === JSON.stringify(b[i]))
	}
	concat(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side set op are not supported on Knex: materialize with toArray() first'
		)
	}
	union(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side set op are not supported on Knex: materialize with toArray() first'
		)
	}
	intersect(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side set op are not supported on Knex: materialize with toArray() first'
		)
	}
	except(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side set op are not supported on Knex: materialize with toArray() first'
		)
	}
	skip(_n: number): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.skip(_n))
	}
	take(_n: number): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.take(_n))
	}
	distinct(): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.distinct())
	}
	order(): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.order())
	}
	orderDescending(): Queryable<T> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.orderDescending())
	}
	countBy<Key>(k: (entry: T) => Key): Queryable<{ key: Key; count: number }> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.countBy(k)) as unknown as Queryable<{
			key: Key
			count: number
		}>
	}
	cast<O>(fn: (entry: T) => O): Queryable<O> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.cast(fn)) as unknown as Queryable<O>
	}
	ofType<O extends T>(guard: (entry: T) => entry is O): Queryable<O> {
		return KnexClientRowsQueryable.fromSync(this, (s) => s.ofType(guard)) as unknown as Queryable<O>
	}
	average(s?: (entry: T) => number): Promise<number> {
		return this.avg(s)
	}
	/**
	 * Wrap already-known rows plus one in-memory op as a new client-side source.
	 * Used by operators that stay lazy after the SQL boundary: the parent rows are
	 * awaited, run through `f` on a throwaway `DirectQueryable`, and the result
	 * becomes the new cached row set.
	 *
	 * @param rows - parent row promise (or array) feeding the op
	 * @param owner - provenance token carried to the new source
	 * @param f - one sync op applied in memory (e.g. `(s) => s.where(p)`)
	 * @returns new `KnexClientRowsQueryable` over the op result
	 */
	static fromSyncFull<T>(
		rows: Promise<T[]> | T[],
		owner: object,
		f: (s: DirectQueryable<T>) => SyncQueryable<T> | SyncQueryable<unknown>
	): KnexClientRowsQueryable<T> {
		return new KnexClientRowsQueryable<T>(
			null,
			'__client',
			async () => {
				const sub = new DirectQueryable<T>(await rows, [], owner)
				return (f(sub) as unknown as SyncQueryable<T>).toArray()
			},
			[],
			owner
		)
	}
	/**
	 * Chain one more in-memory op onto this source without fetching yet.
	 * `f` runs later, against the cached rows (`await parent.rows()`), on a
	 * throwaway `DirectQueryable` — so `where`/`select`/`skip`/`take` after a
	 * client-side set op stay deferred and composable.
	 *
	 * @param parent - source whose cached rows feed the op
	 * @param f - one sync op applied in memory when rows are pulled
	 * @returns new `KnexClientRowsQueryable` chaining the op
	 */
	static fromSync<T>(
		parent: KnexClientRowsQueryable<T>,
		f: (s: DirectQueryable<T>) => SyncQueryable<T> | SyncQueryable<unknown>
	): KnexClientRowsQueryable<T> {
		return new KnexClientRowsQueryable<T>(
			parent.knex,
			parent.table,
			async () => {
				const sub = new DirectQueryable<T>(await parent.rows(), [], parent.owner)
				return (f(sub) as unknown as SyncQueryable<T>).toArray()
			},
			parent.ord,
			parent.owner
		)
	}
	join<Inner, Key, Result>(
		_a: Queryable<Inner> | IterableRoot<Inner>,
		_b: (entry: T) => Key,
		_c: (inner: Inner) => Key,
		_d: (outer: T, inner: Inner | null) => Result,
		_m?: JoinKind
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side set op are not supported on Knex: materialize with toArray() first'
		)
	}
	groupBy<Key extends LxValue, Result>(
		_k: (entry: T) => Key,
		_r: (key: Key, entries: SyncQueryable<T>) => Result
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side set op are not supported on Knex: materialize with toArray() first'
		)
	}
	async count(p?: Predicate<T>): Promise<number> {
		const filter = normalizeOptionalPredicate(p, 'count')
		const r = await this.rows()
		return filter ? r.filter(filter).length : r.length
	}
	async sum(s?: (entry: T) => number): Promise<number> {
		const r = await this.rows()
		return s
			? r.reduce((a, x) => a + s(x), 0)
			: (r as unknown as number[]).reduce((a, x) => a + x, 0)
	}
	defaultIfEmpty(...dft: [T?]): Queryable<T> {
		const hasDefault = dft.length > 0
		return new KnexClientRowsQueryable<T>(
			this.knex,
			this.table,
			async () => {
				const r = await this.rows()
				if (r.length > 0) return r
				return hasDefault ? [dft[0] as T] : []
			},
			this.ord,
			this.owner
		)
	}
	async avg(s?: (entry: T) => number): Promise<number> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('avg')
		const t = s
			? r.reduce((a, x) => a + s(x), 0)
			: (r as unknown as number[]).reduce((a, x) => a + x, 0)
		return t / r.length
	}
	async min(s?: (entry: T) => number): Promise<number> {
		const r = await this.rows()
		const vs = s ? r.map(s) : (r as unknown as number[])
		if (vs.length === 0) throwEmpty('min')
		return Math.min(...vs)
	}
	async max(s?: (entry: T) => number): Promise<number> {
		const r = await this.rows()
		const vs = s ? r.map(s) : (r as unknown as number[])
		if (vs.length === 0) throwEmpty('max')
		return Math.max(...vs)
	}
	async toDictionary<Key, Element = T>(
		keySelector: (entry: T) => Key,
		elementSelector?: (entry: T) => Element
	): Promise<Map<Key, Element>> {
		return buildDictionary(await this.rows(), keySelector, elementSelector)
	}
	async toLookup<Key, Element = T>(
		keySelector: (entry: T) => Key,
		elementSelector?: (entry: T) => Element
	): Promise<Map<Key, Element[]>> {
		return buildLookup(await this.rows(), keySelector, elementSelector)
	}
	async toHashSet(): Promise<Set<T>> {
		return buildHashSet(await this.rows())
	}
	async toList(): Promise<T[]> {
		return this.rows()
	}
	longCount(p?: Predicate<T>): Promise<number> {
		return this.count(p)
	}
	aggregateBy<Key, Acc>(
		_k: (entry: T) => Key,
		_s: Acc,
		_f: (acc: Acc, entry: T) => Acc,
		_c?: (a: Key, b: Key) => boolean
	): Queryable<{ key: Key; value: Acc }> {
		throw new Error(
			'aggregateBy() with an arbitrary fold is not supported on Knex: use groupBy() plus sum/count/avg/min/max, or materialize with toArray() first'
		)
	}
	async aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: T) => Acc,
		resultSelector?: (acc: Acc) => any
	): Promise<any> {
		let acc = seed
		for (const r of await this.rows()) acc = func(acc, r)
		return resultSelector ? resultSelector(acc) : acc
	}
	async minBy<Key>(_k: (entry: T) => Key): Promise<T | null> {
		throw new Error(
			'minBy is not supported after a client-side op: materialize with toArray() first'
		)
	}
	async maxBy<Key>(_k: (entry: T) => Key): Promise<T | null> {
		throw new Error(
			'maxBy is not supported after a client-side op: materialize with toArray() first'
		)
	}
	voidTable(): string {
		return this.table
	}
}
/**
 * SQL provider root factory. `from(tableName)` starts a deferred `KnexQueryable`;
 * `range` / `repeat` / `empty` are DB-side (recursive-CTE / literal statements, no
 * client-side arrays). One instance per `Knex` connection; its `owner` token is shared
 * by every root and derived view.
 *
 * @example
 * ```ts
 * const provider = new KnexStore(db)
 * await provider.from<User>('users').where((u) => u.age > 21).toArray()
 * ```
 */
export class KnexStore extends AStore<string> implements QueryProvider {
	/**
	 * Stable provenance shared by every root and derived view from this provider.
	 * The provider itself is the owner token (transactions capture it).
	 */
	get owner(): this {
		return this
	}
	constructor(protected knex: Knex) {
		super()
	}
	/** @internal Raw connection for the shadow-receiver settlement path. */
	get __knexConn(): Knex {
		return this.knex
	}
	/** Whether the configured dialect serves full returning snapshots (pg-family only). */
	supportsWriteReturning(): boolean {
		const raw =
			(this.knex as unknown as { client?: { dialect?: string; config?: { client?: string } } })
				.client?.dialect ??
			(this.knex as unknown as { client?: { config?: { client?: string } } }).client?.config
				?.client ??
			''
		const dialect = String(raw).toLowerCase()
		return (
			dialect === 'pg' ||
			dialect === 'postgres' ||
			dialect === 'postgresql' ||
			dialect === 'redshift' ||
			dialect === 'cockroachdb' ||
			dialect === 'pglite' ||
			dialect === 'sqlite3' ||
			dialect === 'better-sqlite3'
		)
	}
	from<Entry extends object>(tableName: string): KnexTable<Entry>
	from<Entry>(tableName: never): Queryable<Entry>
	from<Entry>(tableName: string): KnexTable<Entry & object> {
		return this.table<Entry & object>(tableName)
	}
	/**
	 * DB-side sequence generation: a single recursive-CTE statement
	 * (`WITH RECURSIVE __r(x) AS ... SELECT x FROM __r`) — no client-side array.
	 * Paging composes in the same statement (`skip/take` → `LIMIT/OFFSET`).
	 * `count === 0` yields the anchorless base `SELECT ... WHERE 1 = 0`.
	 */
	range(start: number, count: number): Queryable<number> {
		if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0)
			throw new Error(
				`range(start, count) requires integers with count >= 0, got ${start}, ${count}`
			)
		if (count === 0) return this.empty<number>()
		const knex = this.knex
		const last = start + count - 1
		const body = knex.raw('select ? as value union all select value + 1 from __r where value < ?', [
			start,
			last,
		])
		const query = knex.queryBuilder().withRecursive('__r', body).select('value').from('__r')
		const src = new KnexQueryable<number>(
			knex,
			'__range',
			{
				...initialKnexState<number>(knex, '__range'),
				composed: true,
				query,
				scalarMode: true,
			},
			this.owner
		)
		return src as unknown as Queryable<number>
	}
	/**
	 * DB-side constant repetition: one statement selecting the literal once per
	 * generated row (`CROSS JOIN` against the recursive counter — no client array).
	 */
	repeat<T>(value: T, count: number): Queryable<T> {
		if (!Number.isInteger(count) || count < 0)
			throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
		const knex = this.knex
		const counter =
			count === 0
				? knex.queryBuilder().select(knex.raw('1 as value')).whereRaw('1 = 0')
				: knex
						.queryBuilder()
						.withRecursive(
							'__r',
							knex.raw('select 1 as value union all select value + 1 from __r where value < ?', [
								count,
							])
						)
						.select('value')
						.from('__r')
		const query = knex.queryBuilder().select(knex.raw('? as value', [value] as never[]))
		if (count > 0) query.from(counter.as('__c'))
		else query.whereRaw('1 = 0')
		const src = new KnexQueryable<T>(
			knex,
			'__repeat',
			{
				...initialKnexState<T>(knex, '__repeat'),
				composed: true,
				query,
				scalarMode: true,
			},
			this.owner
		)
		return src as unknown as Queryable<T>
	}
	/**
	 * DB-side empty root: a single `SELECT ... WHERE 1 = 0` statement — rows flow
	 * through the same composed pipeline (skip/take still emit LIMIT/OFFSET).
	 */
	empty<T>(): Queryable<T> {
		const knex = this.knex
		const query = knex.queryBuilder().select(knex.raw('1 as value')).whereRaw('1 = 0')
		const src = new KnexQueryable<T>(
			knex,
			'__empty',
			{
				...initialKnexState<T>(knex, '__empty'),
				composed: true,
				query,
				scalarMode: true,
			},
			this.owner
		)
		return src as unknown as Queryable<T>
	}
	/** @internal Execution knex connection (base or transaction). */
	get __knex(): Knex {
		return this.knex
	}
	/** @internal Normalized dialect name for capability checks. */
	get __dialect(): string {
		if (this.knex == null) throw new Error('Knex provider has no connection.')
		return executionContext(this.knex).dialect
	}
	/**
	 * Writable table root: query behavior inherited, writes mutate the table
	 * through this provider. Derived views (`where`/`select`/…) keep the
	 * provider owner but are plain `KnexQueryable` reads.
	 */
	table<Entry extends object>(tableName: string): KnexTable<Entry> {
		return new KnexTable<Entry>(this, this.knex, tableName)
	}
	/** Start a staged transaction sharing this provider's owner. */
	beginTransaction(): Promise<KnexTransaction> {
		return this.knex.transaction().then((trx: Knex.Transaction) => new KnexTransaction(this, trx))
	}
	/**
	 * Start a transaction scoped to the declared writable targets, validating
	 * ownership before any connection work. All targets must share this
	 * provider's owner; foreign or invalid targets reject before mutation.
	 */
	beginScopedTransaction(
		targets: readonly WriteTarget<object, string>[]
	): Promise<KnexTransaction> {
		if (this.knex == null) throw new Error('Knex provider has no connection.')
		for (const target of targets) {
			if (target == null || typeof target !== 'object' || !('handle' in target)) {
				throw new Error('Transaction target must be a writable table root with a handle.')
			}
			if ((target as WriteTarget<object, string>).owner !== this.owner) {
				throw new Error('Write target belongs to another CUD executor.')
			}
		}
		return this.knex
			.transaction()
			.then((trx: Knex.Transaction) => new KnexTransaction(this, trx, this.owner, this.__dialect))
	}
	protected async doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Promise<number>
	protected async doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		this.guardTarget(target as ATable<Target, string>, command)
		const ctx = executionContext(this.knex)
		return runKnexCommand(ctx, target, command, result) as Promise<number | readonly Target[]>
	}
	/** Count fast path: row counts without fetching snapshots. */
	override async execute<Target extends object, Source = any>(
		target: ATable<Target, string>,
		command: WriteCommand<Target, Source>
	): Promise<number> {
		this.guardTarget(target, command)
		const ctx = executionContext(this.knex)
		return runKnexCommand(ctx, target, command, 'count') as Promise<number>
	}
	private guardTarget<Target extends object, Source>(
		t: ATable<Target, string>,
		c: WriteCommand<Target, Source>
	): void {
		const store: AStore<string> = t.store
		if (store !== (this as unknown as AStore<string>) || t.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(c)
	}
}

/**
 * Writable Knex root: an `ATable` delegating queries to an internal
 * `KnexQueryable` and writes to the owning `KnexStore`. Derived views are
 * plain `KnexQueryable` reads (verb-free, same owner).
 */
export class KnexTable<Entry extends object> extends ATable<Entry, string> {
	private readonly query: KnexQueryable<Entry>
	constructor(
		readonly owner: KnexStore,
		knex: Knex,
		private readonly tableNameValue: string
	) {
		super()
		this.query = new KnexQueryable<Entry>(knex, tableNameValue, undefined, this.owner)
	}
	/** Table this root reads and writes. */
	get handle(): string {
		return this.tableNameValue
	}
	get store(): KnexStore {
		return this.owner
	}
	/** @internal Backing query pipeline (module helpers unwrap tables through this). */
	get __query(): KnexQueryable<Entry> {
		return this.query
	}
	protected queryable(): Queryable<Entry> {
		return this.query
	}
	toSQL(): { sql: string; bindings: unknown[] } {
		return this.query.toSQL()
	}
	toQueryPlan(): { sql: string; bindings: unknown[] }[] {
		return this.query.toQueryPlan()
	}
	override join: <Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		mode?: JoinKind
	) => Queryable<Result> = (inner, outerKey, innerKey, result, mode) =>
		this.query.join(inner, outerKey, innerKey, result, mode)
	override groupJoin: <Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	) => Queryable<Result> = (inner, outerKey, innerKey, result) =>
		this.query.groupJoin(inner, outerKey, innerKey, result)
	override selectMany: <Output>(
		selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	) => Queryable<Output> = (selector) => this.query.selectMany(selector)
}
/** Execution-scoped knex connection plus normalized dialect name. */
interface KnexExecutionContext {
	knex: Knex
	dialect: string
}

function executionContext(knex: Knex): KnexExecutionContext {
	const raw =
		(knex.client as unknown as { dialect?: string; config?: { client?: string } })?.dialect ??
		(knex.client as unknown as { config?: { client?: string } })?.config?.client ??
		''
	return { knex, dialect: String(raw).toLowerCase() }
}

/** dialects where knex `.returning()` yields full row snapshots */
function supportsReturning(dialect: string): boolean {
	return (
		dialect === 'pg' ||
		dialect === 'postgresql' ||
		dialect === 'pglite' ||
		dialect === 'cockroachdb' ||
		dialect === 'sqlite3' ||
		dialect === 'better-sqlite3'
	)
}

/** pg-family dialects (share MERGE + RETURNING syntax) */
function isPostgresDialect(dialect: string): boolean {
	return (
		dialect === 'pg' ||
		dialect === 'postgres' ||
		dialect === 'postgresql' ||
		dialect === 'pglite' ||
		dialect === 'cockroachdb'
	)
}

/** sqlite-family dialects */
function isSqliteDialect(dialect: string): boolean {
	return dialect === 'sqlite3' || dialect === 'better-sqlite3'
}

/** clone a decoded row so stored and returned snapshots never alias */
function cloneKnexRow<Entry extends object>(row: Entry): Entry {
	const sc = (globalThis as { structuredClone?: <T>(value: T) => T }).structuredClone
	if (typeof sc === 'function') return sc(row)
	return JSON.parse(JSON.stringify(row)) as Entry
}

/** Apply a knex write query to `partial` matches: `undefined` skipped, `null` → `whereNull`. */
function applyPartialMatch(
	qb: Knex.QueryBuilder,
	partial: Record<string, unknown>
): Knex.QueryBuilder {
	for (const [key, value] of Object.entries(partial)) {
		if (value === undefined) continue
		if (value === null) qb = qb.whereNull(key)
		else qb = qb.where(key, value as never)
	}
	return qb
}

/** Apply a match (partial object or predicate) to a write query builder. */
function applyMatch<Target extends object>(
	qb: Knex.QueryBuilder,
	match: Match<Target>
): Knex.QueryBuilder {
	if (typeof match === 'function') {
		const expr = toKnexExpr(parsePredicate(match as (entry: Target) => boolean), true)
		return qb.whereRaw(expr.text, expr.bindings as string[])
	}
	return applyPartialMatch(qb, match as Record<string, unknown>)
}

/** Drop `undefined` patch fields so they never overwrite existing values. */
function definedKnexPatch<Target extends object>(patch: Partial<Target>): Partial<Target> {
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(patch)) {
		if (value !== undefined) out[key] = value
	}
	return out as Partial<Target>
}

/** Resolve a patch: objects drop `undefined`; functions evaluate against a cloned current row. */
function resolveKnexPatch<Target extends object>(
	patch: Patch<Target>,
	current: Target
): Partial<Target> {
	if (typeof patch === 'function') {
		const computed = (patch as (row: Target) => Partial<Target>)(cloneKnexRow(current))
		return definedKnexPatch(computed)
	}
	return definedKnexPatch(patch)
}

/** Count rows a match selects, in the given execution scope. */
async function countKnexMatches<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	match: Match<Target>
): Promise<number> {
	const row = (await applyMatch(ctx.knex(table), match).count('* as count').first()) as unknown as
		| { count?: number | string }
		| undefined
	return Number(row?.count ?? 0)
}

function assertSingleKnex(expected: 'one' | undefined, count: number, op: string): void {
	if (expected !== 'one') return
	if (count === 0) throw new Error(`Expected exactly one row for ${op}, but no rows matched.`)
	if (count > 1) throw new Error(`Expected exactly one row for ${op}, but ${count} rows matched.`)
}

/** Locate rows for per-row function patches: needs unique `id` values. */
async function locateRowsForKnexPatch<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	match: Match<Target>
): Promise<Target[]> {
	const rows = (await postProcessKnexQuery<Target>(
		applyMatch(ctx.knex(table), match).select('*') as unknown as Promise<Target[]>
	)) as Target[]
	if (rows.length === 0) return rows
	const keyOf = (row: Target): string | null => {
		const id = (row as Record<string, unknown>).id
		if (id === null || id === undefined) return null
		if (typeof id !== 'number' && typeof id !== 'string') return null
		return `${typeof id}:${String(id)}`
	}
	const keys = rows.map(keyOf)
	if (keys.some((k) => k === null)) {
		throw new Error(
			'Function patch requires rows identifiable by a unique `id` column; refusing to change the target.'
		)
	}
	if (new Set(keys).size !== keys.length) {
		throw new Error(
			'Function patch matched rows that cannot be updated unambiguously; refusing to change the target.'
		)
	}
	return rows
}

/**
 * Shared write runner for the provider and its transactions. `expected: 'one'` is
 * checked by counting matches before mutation in the same execution scope. Function
 * patches run inside an explicit transaction (unless already on one) so snapshot and
 * writes are atomic; without a unique `id` row locator they reject before writing.
 */
type KnexCommandHandler = (
	ctx: KnexExecutionContext,
	target: WriteTarget<any, string>,
	command: any,
	result: 'count' | 'rows',
	inTransaction: boolean
) => Promise<number | readonly any[]>

const knexCommandHandlers: Record<WriteCommand<any, any>['kind'], KnexCommandHandler> = {
	insert: (ctx, target, command, result) =>
		runKnexInsert(ctx, target.handle as string, command.rows, result),
	update: (ctx, target, command, result, inTransaction) =>
		runKnexUpdate(ctx, target.handle as string, command, result, inTransaction),
	delete: (ctx, target, command, result, inTransaction) =>
		runKnexDeleteFull(ctx, target.handle as string, command, result, inTransaction),
	deleteFrom: (ctx, target, command, result, inTransaction) =>
		runKnexDeleteFrom(ctx, target, command, result, inTransaction),
	upsert: (ctx, target, command, result, inTransaction) =>
		runKnexUpsert(ctx, target.handle as string, command, result, inTransaction),
	mergeFrom: (ctx, target, command, result, inTransaction) =>
		runKnexMergeFrom(ctx, target, command, result, inTransaction),
}

async function runKnexCommand<Target extends object, Source>(
	ctx: KnexExecutionContext,
	target: WriteTarget<Target, string>,
	command: WriteCommand<Target, Source>,
	result: 'count' | 'rows',
	inTransaction = false
): Promise<number | readonly Target[]> {
	const table = target.handle
	if (typeof table !== 'string' || table.length === 0) {
		throw new Error('Knex write target must carry a table name handle.')
	}
	return knexCommandHandlers[command.kind](ctx, target, command, result, inTransaction)
}

async function runKnexInsert<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	rows: readonly Target[],
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	if (rows.length === 0) return result === 'count' ? 0 : []
	if (!supportsReturning(ctx.dialect) && result === 'rows') {
		throw new Error(
			`executeReturning insert is not supported on dialect '${ctx.dialect}': returning is unavailable before mutation.`
		)
	}
	const stored = rows.map(cloneKnexRow)
	const inserted = (await ctx
		.knex(table)
		.insert(stored as never)
		.returning('*')) as unknown as Target[] | number[] | number
	if (result === 'count') {
		if (Array.isArray(inserted)) return inserted.length
		if (typeof inserted === 'number') return inserted
		return stored.length
	}
	if (Array.isArray(inserted) && inserted.length > 0 && typeof inserted[0] === 'object') {
		return (await postProcessKnexQuery<Target>(
			Promise.resolve(inserted as Target[])
		)) as readonly Target[]
	}
	if (Array.isArray(inserted) && inserted.length === stored.length) {
		return stored.map(cloneKnexRow)
	}
	throw new Error(
		`executeReturning insert is not supported on dialect '${ctx.dialect}': could not produce affected row snapshots.`
	)
}

async function runKnexUpdate<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	command: Extract<WriteCommand<Target, any>, { kind: 'update' }>,
	result: 'count' | 'rows',
	inTransaction: boolean
): Promise<number | readonly Target[]> {
	if (!supportsReturning(ctx.dialect) && result === 'rows') {
		throw new Error(
			`executeReturning update is not supported on dialect '${ctx.dialect}': returning is unavailable before mutation.`
		)
	}
	if (typeof command.patch === 'function') {
		return runKnexFunctionUpdate(ctx, table, command, result, inTransaction)
	}
	const run = async (exec: KnexExecutionContext): Promise<number | readonly Target[]> => {
		const matched = await countKnexMatches(exec, table, command.match)
		assertSingleKnex(command.expected, matched, 'update')
		if (matched === 0 && result === 'count') return 0
		const patch = definedKnexPatch(command.patch as Partial<Target>)
		if (Object.keys(patch).length === 0) {
			if (result === 'count') return matched
			return (await postProcessKnexQuery<Target>(
				applyMatch(exec.knex(table), command.match).select('*') as unknown as Promise<Target[]>
			)) as readonly Target[]
		}
		if (result === 'rows') {
			const returning = (await applyMatch(exec.knex(table), command.match)
				.update(patch as never)
				.returning('*')) as unknown as Target[]
			return (await postProcessKnexQuery<Target>(Promise.resolve(returning))) as readonly Target[]
		}
		await applyMatch(exec.knex(table), command.match).update(patch as never)
		return matched
	}
	if (inTransaction) return run(ctx)
	return ctx.knex.transaction(async (trx) =>
		run({ knex: trx as unknown as Knex, dialect: ctx.dialect })
	)
}

async function runKnexFunctionUpdate<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	command: Extract<WriteCommand<Target, any>, { kind: 'update' }>,
	result: 'count' | 'rows',
	inTransaction: boolean
): Promise<number | readonly Target[]> {
	const run = async (exec: KnexExecutionContext): Promise<number | readonly Target[]> => {
		const current = await locateRowsForKnexPatch(exec, table, command.match)
		assertSingleKnex(command.expected, current.length, 'update')
		const patches = current.map((row) => resolveKnexPatch(command.patch, row))
		const out: Target[] = []
		for (let i = 0; i < current.length; i++) {
			const id = (current[i] as Record<string, unknown>).id as number | string
			const patch = patches[i]
			if (Object.keys(patch).length === 0) {
				out.push(cloneKnexRow(current[i]))
				continue
			}
			if (result === 'rows') {
				const next = (await exec
					.knex(table)
					.where('id', id)
					.update(patch as never)
					.returning('*')) as unknown as Target[]
				const decoded = (await postProcessKnexQuery<Target>(Promise.resolve(next))) as Target[]
				if (decoded.length === 0) {
					throw new Error(
						'Function patch target row disappeared during the write; refusing to leave a partial update.'
					)
				}
				out.push(cloneKnexRow(decoded[0]))
			} else {
				await exec
					.knex(table)
					.where('id', id)
					.update(patch as never)
				out.push(cloneKnexRow({ ...current[i], ...patch }))
			}
		}
		return result === 'count' ? out.length : out
	}
	if (inTransaction) return run(ctx)
	return ctx.knex.transaction(async (trx) =>
		run({ knex: trx as unknown as Knex, dialect: ctx.dialect })
	)
}

async function runKnexDeleteFull<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	command: Extract<WriteCommand<Target, any>, { kind: 'delete' }>,
	result: 'count' | 'rows',
	inTransaction: boolean
): Promise<number | readonly Target[]> {
	if (result === 'rows') {
		if (isSqliteDialect(ctx.dialect)) {
			// sqlite `delete().returning('*')` resolves to the affected count, not rows —
			// pre-read pre-images in the same transaction instead.
			const run = async (exec: KnexExecutionContext): Promise<number | readonly Target[]> => {
				const matched = await countKnexMatches(exec, table, command.match)
				assertSingleKnex(command.expected, matched, 'delete')
				const pre = (await postProcessKnexQuery<Target>(
					applyMatch(exec.knex(table), command.match).select('*') as unknown as Promise<Target[]>
				)) as Target[]
				await applyMatch(exec.knex(table), command.match).delete()
				return pre.map(cloneKnexRow)
			}
			if (inTransaction) return run(ctx)
			return ctx.knex.transaction(async (trx) =>
				run({ knex: trx as unknown as Knex, dialect: ctx.dialect })
			)
		}
		if (!supportsReturning(ctx.dialect)) {
			throw new Error(
				`executeReturning delete is not supported on dialect '${ctx.dialect}': returning is unavailable before mutation.`
			)
		}
	}
	const run = async (exec: KnexExecutionContext): Promise<number | readonly Target[]> => {
		const matched = await countKnexMatches(exec, table, command.match)
		assertSingleKnex(command.expected, matched, 'delete')
		if (result === 'rows') {
			const removed = (await applyMatch(exec.knex(table), command.match)
				.delete()
				.returning('*')) as unknown as Target[]
			return (await postProcessKnexQuery<Target>(Promise.resolve(removed))) as readonly Target[]
		}
		await applyMatch(exec.knex(table), command.match).delete()
		return matched
	}
	if (inTransaction) return run(ctx)
	return ctx.knex.transaction(async (trx) =>
		run({ knex: trx as unknown as Knex, dialect: ctx.dialect })
	)
}

async function runKnexUpsert<Target extends object>(
	ctx: KnexExecutionContext,
	table: string,
	command: Extract<WriteCommand<Target, any>, { kind: 'upsert' }>,
	result: 'count' | 'rows',
	inTransaction: boolean
): Promise<number | readonly Target[]> {
	const run = async (exec: KnexExecutionContext): Promise<number | readonly Target[]> => {
		const matched = await countKnexMatches(exec, table, command.match)
		if (matched > 0) {
			if (typeof command.patch === 'function') {
				return runKnexFunctionUpdate(
					exec,
					table,
					{ kind: 'update', match: command.match, patch: command.patch },
					result,
					true
				)
			}
			if (result === 'rows' && !supportsReturning(ctx.dialect)) {
				throw new Error(
					`executeReturning upsert is not supported on dialect '${ctx.dialect}': returning is unavailable before mutation.`
				)
			}
			const patch = definedKnexPatch(command.patch as Partial<Target>)
			if (Object.keys(patch).length === 0) {
				if (result === 'count') return matched
				return (await postProcessKnexQuery<Target>(
					applyMatch(exec.knex(table), command.match).select('*') as unknown as Promise<Target[]>
				)) as readonly Target[]
			}
			if (result === 'rows') {
				const rows = (await applyMatch(exec.knex(table), command.match)
					.update(patch as never)
					.returning('*')) as unknown as Target[]
				return (await postProcessKnexQuery<Target>(Promise.resolve(rows))) as readonly Target[]
			}
			await applyMatch(exec.knex(table), command.match).update(patch as never)
			return matched
		}
		return runKnexInsert(exec, table, [cloneKnexRow(command.insert)], result)
	}
	if (inTransaction) return run(ctx)
	return ctx.knex.transaction(async (trx) =>
		run({ knex: trx as unknown as Knex, dialect: ctx.dialect })
	)
}

async function runKnexMergeFrom<Target extends object, Source>(
	ctx: KnexExecutionContext,
	target: WriteTarget<Target, string>,
	command: Extract<WriteCommand<Target, Source>, { kind: 'mergeFrom' }>,
	result: 'count' | 'rows',
	inTransaction: boolean
): Promise<number | readonly Target[]> {
	if (!isPostgresDialect(ctx.dialect)) {
		throw new Error(
			`mergeFrom is not supported on dialect '${ctx.dialect}': PostgreSQL 15+ is required for database-side SQL merge.`
		)
	}
	if (command.whenMatched == null && command.whenNotMatched == null) {
		throw new Error('mergeFrom requires whenMatched and/or whenNotMatched.')
	}
	// Compile before opening a transaction: unsupported owners/expressions reject
	// without touching the database or acquiring a connection.
	const plan = compileMergePlan(target, command)
	const run = async (exec: Knex): Promise<number | readonly Target[]> => {
		const versionRow = (await exec.raw('SHOW server_version_num')) as unknown as {
			rows?: { server_version_num?: string }[]
		}
		const versionNum = Number(versionRow?.rows?.[0]?.server_version_num ?? 0)
		if (!Number.isFinite(versionNum) || versionNum < 150000) {
			throw new Error(
				`mergeFrom requires PostgreSQL 15 or later (found ${versionRow?.rows?.[0]?.server_version_num ?? 'unknown'}); refusing to change the target.`
			)
		}
		if (result === 'rows' && versionNum < 170000) {
			throw new Error(
				'mergeFrom executeReturning requires PostgreSQL 17+ MERGE ... RETURNING; refusing to change the target.'
			)
		}
		const lockRows = (await exec(plan.table).select('*').forUpdate()) as unknown as Target[]
		assertMergeKeysPresent(lockRows[0], plan.keys, 'target')
		assertMergeUnique(lockRows, plan.keys, 'target')
		const srcRows = (await exec.raw(
			`select * from (${plan.sourceSql}) as __s`,
			plan.sourceBindings as never[]
		)) as unknown as { rows?: Record<string, unknown>[] }
		const sourceRows = srcRows?.rows ?? []
		assertMergeKeysPresent(sourceRows[0], plan.keys, 'source')
		assertMergeUnique(sourceRows, plan.keys, 'source')
		assertMergeCrossUnique(lockRows, sourceRows, plan.keys)
		if (result === 'rows') {
			const out = (await exec.raw(
				`${plan.head} returning __t.*`,
				plan.bindings as never[]
			)) as unknown as {
				rows?: Target[]
			}
			return ((out?.rows ?? []) as Target[]).map(cloneKnexRow)
		}
		const out = (await exec.raw(plan.head, plan.bindings as never[])) as unknown as {
			rows?: Target[]
			rowCount?: number
		}
		if (typeof out?.rowCount === 'number') return out.rowCount
		return out?.rows?.length ?? 0
	}
	if (inTransaction) return run(ctx.knex)
	return ctx.knex.transaction(async (trx) => run(trx as unknown as Knex))
}

interface CompiledDeleteFrom {
	table: string
	sourceSql: string
	sourceBindings: unknown[]
	condText: string
	condBindings: unknown[]
	staticWholeTable: boolean
}

/**
 * Compile a `deleteFrom` match into a correlated `WHERE EXISTS` predicate without
 * touching the database. Rejects incompatible sources and untranslatable matches
 * before any mutation. The outer scope is the deleted table itself (knex cannot
 * alias a DELETE target portably), so `__outer.*` compiles to `"<table>"."<col>"`
 * correlated references while `__inner.*` addresses the `__s` source subquery.
 */
function compileDeleteFromPlan<Target extends object, Source>(
	target: WriteTarget<Target, string>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): CompiledDeleteFrom {
	const table = target.handle
	const rawSource = command.source as unknown
	assertReadableQueryable(rawSource, 'deleteFrom')
	const source = asKnexQuery<Source>(rawSource)
	if (!source) {
		throw new Error(
			'deleteFrom source must be a compatible Knex queryable from the same provider; refusing to change the target.'
		)
	}
	const owner = (source as KnexQueryable<Source>).owner as object | undefined
	if (owner !== undefined && owner !== (target.owner as object)) {
		throw new Error(
			'deleteFrom source belongs to an incompatible provider; refusing to change the target.'
		)
	}
	let matchIr: DbValue
	try {
		matchIr = parseBinaryPredicate(command.match)
	} catch (e) {
		throw new Error(
			`deleteFrom match expression cannot be compiled to SQL: ${(e as Error).message}`
		)
	}
	const staticWholeTable = matchIr instanceof DbAtom && matchIr.value === true
	let cond: { text: string; bindings: unknown[] }
	try {
		cond = toKnexExpr(matchIr, true, { outerAlias: table, innerAlias: '__s' })
	} catch (e) {
		throw new Error(
			`deleteFrom match expression cannot be compiled to SQL: ${(e as Error).message}`
		)
	}
	if (typeof cond.text !== 'string' || cond.text.trim().length === 0) {
		throw new Error('deleteFrom match produced no SQL condition; refusing to change the target.')
	}
	const built = (source as KnexQueryable<Source>).toSQL()
	return {
		table,
		sourceSql: built.sql,
		sourceBindings: [...(built.bindings as unknown[])],
		condText: cond.text,
		condBindings: cond.bindings,
		staticWholeTable,
	}
}

/** Build a fresh correlated `EXISTS (SELECT 1 FROM (<source>) AS __s WHERE <cond>)`. */
function buildDeleteFromExists(
	exec: KnexExecutionContext,
	plan: CompiledDeleteFrom
): Knex.QueryBuilder {
	return exec.knex
		.queryBuilder()
		.select(exec.knex.raw('1'))
		.from(exec.knex.raw(`(${plan.sourceSql}) as ??`, [...plan.sourceBindings, '__s'] as never))
		.whereRaw(plan.condText, plan.condBindings as never)
}

async function countDeleteFromHits(
	exec: KnexExecutionContext,
	plan: CompiledDeleteFrom
): Promise<number> {
	const rows = (await exec
		.knex(plan.table)
		.count('* as count')
		.whereExists(buildDeleteFromExists(exec, plan))) as unknown as
		| Record<string, unknown>[]
		| Record<string, unknown>
	const first = Array.isArray(rows) ? rows[0] : rows
	return Number((first as Record<string, unknown>)?.count ?? 0)
}

/**
 * One-statement source-driven delete on every dialect: `DELETE WHERE EXISTS`.
 * Counts hits first (drives `expected`, the dynamic whole-table guard, and the
 * count result), then deletes — all inside one transaction unless already staged.
 * `rows` mode uses `RETURNING *` on pg-family dialects and a pre-read snapshot on
 * sqlite-family ones; other dialects reject returning before mutation.
 */
async function runKnexDeleteFrom<Target extends object, Source>(
	ctx: KnexExecutionContext,
	target: WriteTarget<Target, string>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>,
	result: 'count' | 'rows',
	inTransaction: boolean
): Promise<number | readonly Target[]> {
	// Preflight: fail unsupported returning before touching the database.
	if (result === 'rows' && !supportsReturning(ctx.dialect)) {
		// sqlite reaches here as supported; the pre-read path below serves it.
		// Non-returning dialects (mysql) reject like runKnexDeleteFull.
		if (!isSqliteDialect(ctx.dialect)) {
			throw new Error(
				`executeReturning deleteFrom is not supported on dialect '${ctx.dialect}': returning is unavailable before mutation.`
			)
		}
	}
	const plan = compileDeleteFromPlan(target, command)
	if (!command.allowFullTable && plan.staticWholeTable) {
		throw new Error(
			'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
		)
	}
	const run = async (exec: KnexExecutionContext): Promise<number | readonly Target[]> => {
		const hitCount = await countDeleteFromHits(exec, plan)
		if (!command.allowFullTable && hitCount > 0) {
			const totalRow = (await exec.knex(plan.table).count('* as count').first()) as unknown as
				| { count?: number | string }
				| undefined
			const total = Number(totalRow?.count ?? 0)
			if (total > 0 && hitCount === total) {
				throw new Error(
					'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
				)
			}
		}
		assertSingleKnex(command.expected, hitCount, 'deleteFrom')
		if (result === 'rows' && isPostgresDialect(ctx.dialect)) {
			const raw = (await exec
				.knex(plan.table)
				.whereExists(buildDeleteFromExists(exec, plan))
				.delete()
				.returning('*')) as unknown as Target[]
			return (await postProcessKnexQuery<Target>(Promise.resolve(raw))) as readonly Target[]
		}
		if (result === 'rows') {
			const pre = (await postProcessKnexQuery<Target>(
				exec
					.knex(plan.table)
					.select('*')
					.whereExists(buildDeleteFromExists(exec, plan)) as unknown as Promise<Target[]>
			)) as Target[]
			await exec.knex(plan.table).whereExists(buildDeleteFromExists(exec, plan)).delete()
			return pre.map(cloneKnexRow)
		}
		await exec.knex(plan.table).whereExists(buildDeleteFromExists(exec, plan)).delete()
		return hitCount
	}
	if (inTransaction) return run(ctx)
	return ctx.knex.transaction(async (trx) =>
		run({ knex: trx as unknown as Knex, dialect: ctx.dialect })
	)
}

interface MergeKey {
	targetColumn: string
	sourceColumn: string
}

interface CompiledMerge {
	table: string
	keys: MergeKey[]
	sourceSql: string
	sourceBindings: unknown[]
	head: string
	bindings: unknown[]
}

/** Extract `target.<col> === source.<col>` conjuncts from a merge match IR. */
function extractMergeKeys(match: DbValue): MergeKey[] | null {
	const conjuncts: DbValue[] =
		match instanceof DbOperator && match.operator === '&&'
			? [...(match.operands as DbValue[])]
			: [match]
	const keys: MergeKey[] = []
	for (const c of conjuncts) {
		if (!(c instanceof DbOperator) || c.operator !== '=' || c.operands.length !== 2) return null
		const [left, right] = c.operands as DbValue[]
		const lName = left instanceof DbVariable ? left.name : null
		const rName = right instanceof DbVariable ? right.name : null
		if (lName === null || rName === null) return null
		const lTarget = lName.startsWith('__outer.')
		const lSource = lName.startsWith('__inner.')
		const rTarget = rName.startsWith('__outer.')
		const rSource = rName.startsWith('__inner.')
		if (lTarget && rSource) {
			keys.push({
				targetColumn: lName.slice('__outer.'.length),
				sourceColumn: rName.slice('__inner.'.length),
			})
		} else if (lSource && rTarget) {
			keys.push({
				targetColumn: rName.slice('__outer.'.length),
				sourceColumn: lName.slice('__inner.'.length),
			})
		} else {
			return null
		}
	}
	if (keys.some((k) => k.targetColumn.length === 0 || k.sourceColumn.length === 0)) return null
	return keys.length > 0 ? keys : null
}

/** Rewrite `__outer.*` → `__t.*` and `__inner.*` → `__s.*` inside a compiled IR. */
function scopeMergeAliases(node: DbValue | DbObject<unknown>): DbValue | DbObject<unknown> {
	if (node instanceof DbVariable) {
		if (node.name.startsWith('__outer.'))
			return new DbVariable(`__t.${node.name.slice('__outer.'.length)}`, {})
		if (node.name.startsWith('__inner.'))
			return new DbVariable(`__s.${node.name.slice('__inner.'.length)}`, {})
		return node
	}
	if (node instanceof DbObject) {
		const properties: Record<string, DbValue | DbObject<unknown>> = {}
		for (const [key, value] of Object.entries(node.properties)) {
			properties[key] = scopeMergeAliases(value as DbValue | DbObject<unknown>) as DbValue
		}
		return new DbObject(properties as never)
	}
	if (node instanceof DbOperator) {
		return new DbOperator(
			node.operator,
			...(node.operands.map((o) => {
				if (o instanceof DbObject)
					throw new Error('nested objects are not supported in merge expressions')
				return scopeMergeAliases(o as DbValue)
			}) as never[])
		)
	}
	return node
}
/** Compile match + actions without touching the database. Throws before any write on unsupported shapes. */
function compileMergePlan<Target extends object, Source>(
	target: WriteTarget<Target, string>,
	command: Extract<WriteCommand<Target, Source>, { kind: 'mergeFrom' }>
): CompiledMerge {
	const table = target.handle
	const rawSource = command.source as unknown
	assertReadableQueryable(rawSource, 'mergeFrom')
	const source = asKnexQuery<Source>(rawSource)
	if (!source) {
		throw new Error(
			'mergeFrom source must be a compatible Knex queryable from the same provider; refusing to change the target.'
		)
	}
	const owner = (source as KnexQueryable<Source>).owner as object | undefined
	if (owner !== undefined && owner !== (target.owner as object)) {
		throw new Error(
			'mergeFrom source belongs to an incompatible provider; refusing to change the target.'
		)
	}
	let matchIr: DbValue
	try {
		matchIr = parseBinaryPredicate(command.match)
	} catch (e) {
		throw new Error(`mergeFrom match expression cannot be compiled to SQL: ${(e as Error).message}`)
	}
	const keys = extractMergeKeys(matchIr)
	if (keys === null) {
		throw new Error(
			'mergeFrom match must be one or more `target.<col> === source.<col>` equality conjuncts; refusing to change the target.'
		)
	}
	const scope = { outerAlias: '__t', innerAlias: '__s' }
	let matchSql: { text: string; bindings: unknown[] }
	try {
		matchSql = toKnexExpr(scopeMergeAliases(matchIr) as DbValue, true, scope)
	} catch (e) {
		throw new Error(`mergeFrom match expression cannot be compiled to SQL: ${(e as Error).message}`)
	}
	const setClauses: { text: string; bindings: unknown[] }[] = []
	if (command.whenMatched != null) {
		let patchIr: DbObject<Partial<Target>>
		try {
			patchIr = parseBinaryObject(command.whenMatched as (t: Target, s: Source) => Partial<Target>)
		} catch (e) {
			throw new Error(
				`mergeFrom whenMatched expression cannot be compiled to SQL: ${(e as Error).message}`
			)
		}
		try {
			for (const [alias, value] of Object.entries(patchIr.properties)) {
				const compiled = toKnexExpr(scopeMergeAliases(value as DbValue) as DbValue, false, scope)
				setClauses.push({ text: `?? = ${compiled.text}`, bindings: [alias, ...compiled.bindings] })
			}
		} catch (e) {
			throw new Error(
				`mergeFrom whenMatched expression cannot be compiled to SQL: ${(e as Error).message}`
			)
		}
		if (setClauses.length === 0) {
			throw new Error(
				'mergeFrom whenMatched produced no column assignments; refusing to change the target.'
			)
		}
	}
	let insertClause: { text: string; bindings: unknown[] } | null = null
	if (command.whenNotMatched != null) {
		let insertIr: DbObject<Target>
		try {
			insertIr = parseSourceObject(command.whenNotMatched as (source: Source) => Target)
		} catch (e) {
			throw new Error(
				`mergeFrom whenNotMatched expression cannot be compiled to SQL: ${(e as Error).message}`
			)
		}
		const columns = Object.keys(insertIr.properties)
		if (columns.length === 0) {
			throw new Error(
				'mergeFrom whenNotMatched must return a full row object; refusing to change the target.'
			)
		}
		try {
			const props = insertIr.properties as Record<string, DbValue>
			const values = columns.map((column) => {
				const compiled = toKnexExpr(scopeMergeAliases(props[column]) as DbValue, false, scope)
				return compiled
			})
			insertClause = {
				text: `when not matched then insert (${columns.map(() => '??').join(', ')}) values (${values.map((v) => v.text).join(', ')})`,
				bindings: [...columns, ...values.flatMap((v) => v.bindings)],
			}
		} catch (e) {
			throw new Error(
				`mergeFrom whenNotMatched expression cannot be compiled to SQL: ${(e as Error).message}`
			)
		}
	}
	const srcBuilt = (source as KnexQueryable<Source>).toSQL()
	const parts: string[] = [
		`merge into ?? as __t using (${srcBuilt.sql}) as __s on ${matchSql.text}`,
	]
	const bindings: unknown[] = [table, ...(srcBuilt.bindings as unknown[]), ...matchSql.bindings]
	if (setClauses.length > 0) {
		parts.push(`when matched then update set ${setClauses.map((c) => c.text).join(', ')}`)
		for (const c of setClauses) bindings.push(...c.bindings)
	}
	if (insertClause !== null) {
		parts.push(insertClause.text)
		bindings.push(...insertClause.bindings)
	}
	return {
		table,
		keys,
		sourceSql: srcBuilt.sql,
		sourceBindings: [...(srcBuilt.bindings as unknown[])],
		head: parts.join(' '),
		bindings,
	}
}

function mergeRowKey(
	row: Record<string, unknown> | undefined,
	keys: MergeKey[],
	side: 'target' | 'source'
): string {
	const obj = (row ?? {}) as Record<string, unknown>
	return keys
		.map((k) => JSON.stringify(obj[side === 'target' ? k.targetColumn : k.sourceColumn] ?? null))
		.join('|')
}

function assertMergeKeysPresent(row: unknown, keys: MergeKey[], side: 'target' | 'source'): void {
	if (row == null || typeof row !== 'object') return
	const obj = row as Record<string, unknown>
	for (const k of keys) {
		const column = side === 'target' ? k.targetColumn : k.sourceColumn
		if (obj[column] === undefined) {
			throw new Error(
				`mergeFrom match columns must exist on the ${side}; refusing to change the target.`
			)
		}
	}
}

function assertMergeUnique(rows: unknown[], keys: MergeKey[], side: 'target' | 'source'): void {
	const seen = new Set<string>()
	for (const row of rows) {
		const key = mergeRowKey(row as Record<string, unknown>, keys, side)
		if (seen.has(key)) {
			throw new Error(
				side === 'source'
					? 'mergeFrom source rows contain duplicate match keys; refusing to change the target.'
					: 'mergeFrom target rows contain duplicate match keys; refusing to change the target.'
			)
		}
		seen.add(key)
	}
}

function assertMergeCrossUnique<Target extends object>(
	targetRows: Target[],
	sourceRows: Record<string, unknown>[],
	keys: MergeKey[]
): void {
	const targetCounts = new Map<string, number>()
	for (const row of targetRows) {
		const key = mergeRowKey(row as unknown as Record<string, unknown>, keys, 'target')
		targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1)
	}
	for (const row of sourceRows) {
		const key = mergeRowKey(row, keys, 'source')
		if ((targetCounts.get(key) ?? 0) > 1) {
			throw new Error(
				'mergeFrom source row matches multiple target rows; refusing to change the target.'
			)
		}
	}
	const sourceCounts = new Map<string, number>()
	for (const row of sourceRows) {
		const key = mergeRowKey(row, keys, 'source')
		sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1)
	}
	for (const row of targetRows) {
		const key = mergeRowKey(row as unknown as Record<string, unknown>, keys, 'target')
		if ((sourceCounts.get(key) ?? 0) > 1) {
			throw new Error(
				'mergeFrom target row matches multiple source rows; refusing to change the target.'
			)
		}
	}
}

/**
 * Transaction write executor: shares the parent provider's owner and runs every
 * supported command on the transaction connection. `query()` returns a guarded
 * root on that same connection with the parent owner, so reads observe staged
 * writes and reject after settlement (including iterators already in progress).
 */
export class KnexTransaction extends AExecutor<string> implements Transaction<string> {
	private settled = false
	constructor(
		private readonly parent: KnexStore,
		private readonly trx: Knex.Transaction,
		private readonly ownerOverride?: AExecutor<string>,
		private readonly dialectOverride?: string
	) {
		super()
	}
	get owner(): AExecutor<string> {
		return this.ownerOverride ?? this.parent.owner
	}
	/** Whether commit/rollback already ran (drives scoped-query guards). */
	get isSettled(): boolean {
		return this.settled
	}
	/**
	 * Query the transaction's view of a writable table root.
	 *
	 * @param target - writable table root owned by the parent provider
	 * @returns guarded `KnexQueryable` on the transaction connection (rejects after settlement)
	 */
	query<Entry extends object>(target: WriteTarget<Entry, string>): Queryable<Entry> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		if ((target as WriteTarget<Entry, string>).owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		const table = (target as { handle?: unknown }).handle
		if (typeof table !== 'string' || table.length === 0) {
			throw new Error('Knex write target must carry a table name handle.')
		}
		const scoped = new KnexQueryable<Entry>(
			this.trx as unknown as Knex,
			table,
			undefined,
			this.owner
		)
		return guardScopedQuery(scoped as unknown as Queryable<Entry>, () => this.settled)
	}
	protected async doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Promise<number>
	protected async doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		if (this.settled) {
			return Promise.reject(new Error('Transaction has already been committed or rolled back.'))
		}
		const ctx: KnexExecutionContext = {
			knex: this.trx as unknown as Knex,
			dialect: this.dialectOverride ?? this.parent.__dialect,
		}
		const table = target.handle
		if (typeof table !== 'string' || table.length === 0) {
			throw new Error('Knex write target must carry a table name handle.')
		}
		if (command.kind === 'update') {
			return runKnexUpdate(ctx, table, command, result, true)
		}
		if (command.kind === 'delete') {
			return runKnexDeleteFull(ctx, table, command, result, true)
		}
		return runKnexCommand(ctx, target, command, result, true)
	}
	async commit(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
		await this.trx.commit()
	}
	async rollback(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
		await this.trx.rollback()
	}
}
