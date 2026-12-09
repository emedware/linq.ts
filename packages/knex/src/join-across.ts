// Knex cross-source pushdown behind the join-across entry (Task 3.3).
//
// `installKnexJoinPushdown()` patches `KnexQueryable.prototype` with the
// bound scalar-membership and inline-relation fetch hooks. The default
// provider bundle carries no pushdown machinery: installed only via
// `@linq.ts/knex/join-across` (which itself imports `@linq.ts/core/join-across`
// so one import enables both sides).

import type { JoinAcrossInlineSpec } from '@linq.ts/core/provide'
import {
	DbAtom,
	DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
	destinationKeyShapeOf,
	parseBinaryPredicate,
	parseValue,
} from '@linq.ts/core/provide'
import type { Knex } from 'knex'
import type { KnexQueryState } from './engine'
import { postProcessKnexQuery } from './engine'
import { KnexQueryable } from './index'

/** Structural view of the internals the pushdown hooks read (no protected access). */
interface PushdownSelf {
	knex: Knex
	state: KnexQueryState<never> & { scalarMode?: boolean }
}

/** Collect `__inner.<col>` transfer columns referenced by a match predicate. */
function collectTransferColumns(node: DbValue | DbObject<unknown> | null): string[] {
	const out: string[] = []
	if (node === null) return out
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

function pushdownKind(this: PushdownSelf, kind: 'scalar-keys' | 'inline'): boolean {
	const dialect = String(
		(this.knex as unknown as { client?: { dialect?: string; config?: { client?: string } } }).client
			?.dialect ??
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

async function fetchByScalarKeys<Row>(
	this: PushdownSelf,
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
		(this.knex as unknown as { client?: { dialect?: string; config?: { client?: string } } }).client
			?.dialect ??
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
		out.push(...(rows as Row[]))
	}
	return out
}

/**
 * Bound inline-relation fetch for `joinAcross` (3.2) — part 1: key shapes.
 */

async function fetchByInlineKeys<Row>(
	this: PushdownSelf,
	spec: JoinAcrossInlineSpec<Row>
): Promise<Row[]> {
	return fetchInlinePart1.call(this, spec) as Promise<Row[]>
}

async function fetchInlinePart1<Row>(
	this: PushdownSelf,
	spec: JoinAcrossInlineSpec<Row>
): Promise<Row[]> {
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
	return fetchInlinePart2.call(this, spec, rows, destCols, transferCols) as Promise<Row[]>
}

async function fetchInlinePart2<Row>(
	this: PushdownSelf,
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
			if (matchIr !== null) validate(matchIr)
		} catch {
			// Operator/shape not translatable: keys-only SQL + local refinement.
			matchIr = null
			extraCols = []
		}
	}
	return fetchInlinePart3.call(
		this,
		spec,
		distinct,
		destCols,
		transferCols,
		extraCols,
		matchIr
	) as Promise<Row[]>
}

async function fetchInlinePart3<Row>(
	this: PushdownSelf,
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

/** Local key hash for candidate dedupe (index keeps its own copy for join multiplicity). */
function stableKeyOf(v: unknown): string {
	if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined'
	if (Array.isArray(v)) return `[${v.map(stableKeyOf).join(',')}]`
	const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0
	)
	return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${stableKeyOf(val)}`).join(',')}}`
}

/** Patch cross-source pushdown hooks onto `KnexQueryable.prototype`. Idempotent. */
export function installKnexJoinPushdown(): boolean {
	const proto = KnexQueryable.prototype as unknown as Record<string, unknown> & {
		__linqKnexPushdown?: boolean
	}
	if (proto.__linqKnexPushdown === true) return false
	Object.defineProperty(proto, '__linqKnexPushdown', { value: true })
	proto.__joinPushdownKind = pushdownKind
	proto.__fetchByScalarKeys = fetchByScalarKeys
	proto.__fetchByInlineKeys = fetchByInlineKeys
	return true
}
