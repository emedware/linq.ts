// Deferred query model + HTTP compiler for PostgREST GET requests.
//
// Operators are stored in composition order and validated/normalized here:
// filters, then ordering, then one field projection, then one normalized
// window (skip/take). Shapes needing a derived table (filter/reorder after a
// window, expressions over projected computations, a second projection)
// reject before any request instead of being silently reordered.

import { DbAtom, DbObject, DbOperator, type DbValue, DbVariable } from '@linq.ts/core/provide'
import { UnsupportedPostgrestExpressionError } from './errors'
import type { PostgrestResource } from './types'

export type PostgrestOp =
	| { kind: 'where'; parsed: DbValue }
	| { kind: 'order'; orders: readonly { field: string; direction: 'asc' | 'desc' }[] }
	| { kind: 'select'; parsed: DbObject<unknown> }
	| { kind: 'selectScalar'; parsed: DbValue }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }

export interface CompiledQuery {
	resource: string
	uniqueKeys: readonly string[]
	params: Array<readonly [string, string]>
	skip: number
	take: number | null
	projection: Record<string, string> | null
	scalarField: string | null
	hiddenKeys: string[]
}

export interface RequestPlan {
	resource: string
	path: string
	query: string
	params: Array<readonly [string, string]>
	terminal: 'rows' | 'count' | 'first' | 'single' | 'any' | 'elementAt'
	pagination: {
		strategy: 'range'
		pageSize: number
		maxPages: number
		uniqueKeys: readonly string[]
		window: { skip: number; take: number | null }
	}
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

export function assertFieldPath(field: string): void {
	if (!field || !IDENT.test(field)) {
		throw new UnsupportedPostgrestExpressionError(
			`Unsupported PostgREST field '${field}': only flat column names matching [A-Za-z_][A-Za-z0-9_]* are translatable (no dots, brackets, casts, or identifier expressions).`
		)
	}
}

function assertResource(resource: string): void {
	if (!resource || resource.includes('/') || resource.includes('?') || resource.includes('#')) {
		throw new Error(
			`PostgREST resource '${resource}' must be a plain exposed resource name (no path separators or query fragments).`
		)
	}
}

/**
 * Escape a literal for the PostgREST grammar, BEFORE URL encoding.
 *
 * Verified against the pinned PostgREST v13 fixture (live probes): in plain
 * column filters (eq/neq/...), v13 passes values containing commas/parens/
 * quotes/backslashes through verbatim, while a double-quoted value there
 * does NOT match (the quotes are not stripped in that context). Plain
 * column filters therefore emit the raw value. See splitFilters.
 */
export function escapeLiteral(value: string): string {
	return value
}

/**
 * Escape a literal for use inside an or=(...)/and=(...) logic fragment,
 * where `,` and `(` are structural. Per the v13 URL-grammar docs, such
 * values are wrapped in double quotes with embedded backslash/quote
 * escaped (`\` -> `\\`, `"` -> `\"`); verified live: the wrapped+escaped
 * form matches rows whose values contain separators, quotes, and
 * backslashes, while naive wrapping corrupts the fragment (PGRST100).
 * Values with none of the structural characters pass through unquoted.
 */
function escapeLogicLiteral(value: string): string {
	if (!/[(),\\"]/.test(value)) return value
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function literalToString(value: unknown, logic = false): string {
	if (value === null) return 'null'
	if (typeof value === 'boolean') return value ? 'true' : 'false'
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new UnsupportedPostgrestExpressionError(
				`Unsupported PostgREST literal ${value}: non-finite numbers cannot be translated.`
			)
		}
		return String(value)
	}
	if (typeof value === 'string') return logic ? escapeLogicLiteral(value) : escapeLiteral(value)
	throw new UnsupportedPostgrestExpressionError(
		`Unsupported PostgREST literal of type ${typeof value}: only number, string, boolean, and null compare.`
	)
}

const COMPARISON_OPS: Record<string, string> = {
	'=': 'eq',
	'!=': 'neq',
	'<': 'lt',
	'>': 'gt',
	'<=': 'lte',
	'>=': 'gte',
}

function isNullAtom(v: DbValue | undefined): boolean {
	return v instanceof DbAtom && v.value === null
}

function asField(v: DbValue | undefined): string {
	if (v instanceof DbVariable) {
		assertFieldPath(v.name)
		return v.name
	}
	throw new UnsupportedPostgrestExpressionError(
		`Unsupported PostgREST filter operand ${describe(v)}: comparisons must be column-to-literal (a computed/identifier expression cannot be pushed down).`
	)
}

function asLiteral(v: DbValue | undefined, logic = false): string {
	if (v instanceof DbAtom) return literalToString(v.value, logic)
	throw new UnsupportedPostgrestExpressionError(
		`Unsupported PostgREST filter operand ${describe(v)}: comparisons must be column-to-literal (a computed/identifier expression cannot be pushed down).`
	)
}

/**
 * Negate a filter subtree using v13-valid syntax (live-verified):
 * a leaf `field.op.value` becomes `field.not.op.value`; a logic group
 * gets a `not.` prefix (`not.or(...)` / `not.and(...)`). The old
 * `not.(...)` form is a PGRST100 parse error on v13, as is `not.field...`.
 */
function negateFilter(node: DbValue, logic: boolean): string {
	const inner = lowerFilter(node, true)
	if (inner === '') return ''
	if (inner.endsWith('.is.null')) return `${inner.slice(0, -'.is.null'.length)}.not.is.null`
	if (inner.endsWith('.not.is.null')) return `${inner.slice(0, -'.not.is.null'.length)}.is.null`
	if (inner.startsWith('and(') || inner.startsWith('or(')) return `not.${inner}`
	const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?((?:eq|neq|lt|gt|lte|gte|is)\.[\s\S]+)$/.exec(inner)
	if (m) {
		return m[2] ? `${m[1]}.${m[3]}` : `${m[1]}.not.${m[3]}`
	}
	if (inner.startsWith('not.')) {
		// Negating an already-negated group: strip the prefix. Leaves were
		// handled above; only group fragments reach this branch.
		return inner.slice('not.'.length)
	}
	// Only reachable for a bare leaf built from a flipped comparison whose
	// operator portion did not match the regex (should not happen).
	void logic
	throw new UnsupportedPostgrestExpressionError(
		`Unsupported PostgREST negation of '${inner}': cannot express NOT for this predicate shape. Materialize with toArray() first for local evaluation.`
	)
}

/**
 * Lower a boolean DbValue tree to a PostgREST logic fragment.
 * Top-level conjunctions are split into separate column filters by
 * `splitFilters`; nested trees become and(...)/or(...) fragments.
 * Negation uses v13-valid forms (live-verified): a leaf comparison becomes
 * `field.not.op.value`, a logic group becomes `not.or(...)`/`not.and(...)`,
 * and a negated null test flips `is.null` <-> `not.is.null`.
 */
function lowerFilter(node: DbValue, logic = false): string {
	if (node instanceof DbAtom) {
		if (node.value === true) return ''
		throw new UnsupportedPostgrestExpressionError(
			`Unsupported PostgREST predicate literal ${JSON.stringify(node.value)}: only column comparisons, null checks, and logical combinations are translatable.`
		)
	}
	if (!(node instanceof DbOperator)) {
		throw new UnsupportedPostgrestExpressionError(
			`Unsupported PostgREST predicate ${describe(node)}: only column comparisons, null checks, and logical combinations are translatable.`
		)
	}
	const op = node.operator
	const ops = node.operands as DbValue[]
	if (op === '=' || op === '!=') {
		if (isNullAtom(ops[1]) || (ops[0] instanceof DbAtom && ops[0].value === null)) {
			const fieldNode = isNullAtom(ops[1]) ? ops[0] : ops[1]
			const field = asField(fieldNode)
			return op === '=' ? `${field}.is.null` : `${field}.not.is.null`
		}
	}
	if (op === 'isNull' || op === 'isNotNull') {
		if (ops.length !== 1) {
			throw new UnsupportedPostgrestExpressionError(`Operator '${op}' requires exactly 1 operand.`)
		}
		const field = asField(ops[0])
		return op === 'isNull' ? `${field}.is.null` : `${field}.not.is.null`
	}
	if (op === '&&' || op === '||') {
		const parts = ops.map((o) => lowerFilter(o, true)).filter((p) => p !== '')
		if (parts.length === 0) return ''
		if (parts.length === 1) return parts[0] as string
		return `${op === '&&' ? 'and' : 'or'}(${parts.join(',')})`
	}
	if (op === '!') {
		if (ops.length !== 1) {
			throw new UnsupportedPostgrestExpressionError(`Operator '!' requires exactly 1 operand.`)
		}
		return negateFilter(ops[0] as DbValue, logic)
	}
	const pgOp = COMPARISON_OPS[op]
	if (pgOp !== undefined) {
		if (ops.length !== 2) {
			throw new UnsupportedPostgrestExpressionError(`Operator '${op}' requires exactly 2 operands.`)
		}
		const [a, b] = ops as [DbValue, DbValue]
		if (a instanceof DbVariable) return `${asField(a)}.${pgOp}.${asLiteral(b, logic)}`
		if (b instanceof DbVariable) {
			const flip: Record<string, string> = {
				eq: 'eq',
				neq: 'neq',
				lt: 'gt',
				gt: 'lt',
				lte: 'gte',
				gte: 'lte',
			}
			return `${asField(b)}.${flip[pgOp]}.${asLiteral(a, logic)}`
		}
	}
	throw new UnsupportedPostgrestExpressionError(
		`Unsupported PostgREST predicate operator '${op}' (${ops.map(describe).join(', ')}): only column-to-literal comparisons, null checks, and &&/||/! combinations are translatable. Materialize with toArray() first for local evaluation.`
	)
}

const SIMPLE_FRAG = /^([A-Za-z_][A-Za-z0-9_]*)\.((?:not\.)?(?:eq|neq|lt|gt|lte|gte|is)\..+)$/

/** A top-level logic fragment ready to emit as a query parameter. */
interface LogicParam {
	key: string
	value: string
}

/**
 * Normalize a top-level logic fragment into a valid v13 parameter:
 * - `or(...)` groups become the `or` param with the parenthesised group as
 *   its value: `or=(...)`. (Emitting the bare group text as the value —
 *   `or=or(...)` — is a PGRST100 on v13, live-verified.)
 * - `not.or(...)`/`not.and(...)` (negated groups) become `not.or=(...)`.
 * - Anything else (a single leaf fragment) is wrapped: `or=(leaf)`.
 */
function toLogicParam(frag: string): LogicParam {
	if (frag.startsWith('not.or(')) return { key: 'not.or', value: frag.slice('not.or'.length) }
	if (frag.startsWith('not.and(')) return { key: 'not.and', value: frag.slice('not.and'.length) }
	// The `or=`/`and=` param value is the parenthesised group itself;
	// emitting the bare `or(...)` text as the value (`or=or(...)`) is a
	// PGRST100 on v13 (live-verified), so strip the group keyword and let
	// the key carry it.
	if (frag.startsWith('or(')) return { key: 'or', value: frag.slice('or'.length) }
	if (frag.startsWith('and(')) return { key: 'and', value: frag.slice('and'.length) }
	return { key: 'or', value: `(${frag})` }
}

function splitFilters(node: DbValue): { columns: [string, string][]; logic: LogicParam[] } {
	const columns: [string, string][] = []
	const logic: LogicParam[] = []
	const push = (frag: string): void => {
		if (frag === '') return
		const m = SIMPLE_FRAG.exec(frag)
		if (m) {
			columns.push([m[1] as string, m[2] as string])
		} else {
			// v13 ANDs repeated logic parameters, so each non-column
			// fragment becomes its own parameter instead of nesting
			// `and(or(...),...)` under a single `or=` key.
			logic.push(toLogicParam(frag))
		}
	}
	if (node instanceof DbOperator && node.operator === '&&') {
		const walk = (n: DbValue): void => {
			if (n instanceof DbOperator && n.operator === '&&') {
				for (const o of n.operands as DbValue[]) walk(o)
				return
			}
			push(lowerFilter(n))
		}
		for (const o of node.operands as DbValue[]) walk(o)
		return { columns, logic }
	}
	push(lowerFilter(node))
	return { columns, logic }
}

export function describe(v: DbValue | undefined): string {
	if (v === undefined) return '<missing>'
	if (v instanceof DbVariable) return `column '${v.name}'`
	if (v instanceof DbAtom) return `literal ${JSON.stringify(v.value)}`
	if (v instanceof DbObject) return 'an object projection'
	if (v instanceof DbOperator) return `operator '${v.operator}'`
	return 'an unsupported expression'
}

export interface CompileOptions {
	terminal?: 'rows' | 'count'
}

export function compileQuery(
	resource: string,
	decl: PostgrestResource | undefined,
	ops: readonly PostgrestOp[],
	opts: CompileOptions = {}
): CompiledQuery {
	assertResource(resource)
	const uniqueKeys = [...(decl?.uniqueKeys ?? [])]
	for (const k of uniqueKeys) assertFieldPath(k)
	const filters: DbValue[] = []
	let orders: { field: string; direction: 'asc' | 'desc' }[] = []
	let projection: Record<string, string> | null = null
	let scalarField: string | null = null
	let seenWindow = false
	let skip = 0
	let take: number | null = null
	for (const op of ops) {
		if (op.kind === 'where') {
			if (seenWindow) {
				throw new UnsupportedPostgrestExpressionError(
					'Filter after skip/take is not supported on PostgREST: it would need a derived table (no subquery pushdown). Reorder the pipeline (filter before the window) or materialize with toArray() first.'
				)
			}
			if (projection !== null || scalarField !== null) {
				throw new UnsupportedPostgrestExpressionError(
					'Filter after select() is not supported on PostgREST: expressions on projected (possibly computed) fields cannot be pushed down. Filter on source columns before select(), or materialize with toArray() first.'
				)
			}
			filters.push(op.parsed)
			continue
		}
		if (op.kind === 'order') {
			if (seenWindow) {
				throw new UnsupportedPostgrestExpressionError(
					'Ordering after skip/take is not supported on PostgREST: it would need a derived table (no subquery pushdown). Order before the window, or materialize with toArray() first.'
				)
			}
			orders = op.orders.map((o) => ({ ...o }))
			continue
		}
		if (op.kind === 'select' || op.kind === 'selectScalar') {
			if (projection !== null || scalarField !== null) {
				throw new UnsupportedPostgrestExpressionError(
					'A second select() is not supported on PostgREST: project flat source fields once. Materialize with toArray() first for chained projections.'
				)
			}
			if (seenWindow) {
				throw new UnsupportedPostgrestExpressionError(
					'select() after skip/take is not supported on PostgREST: project before the window, or materialize with toArray() first.'
				)
			}
			if (op.kind === 'selectScalar') {
				if (!(op.parsed instanceof DbVariable)) {
					throw new UnsupportedPostgrestExpressionError(
						`Unsupported PostgREST scalar projection ${describe(op.parsed)}: select a single flat field (e.g. (u) => u.name); computed projections reject before requests.`
					)
				}
				assertFieldPath(op.parsed.name)
				scalarField = op.parsed.name
			} else {
				const proj: Record<string, string> = {}
				for (const [alias, value] of Object.entries(op.parsed.properties)) {
					if (!IDENT.test(alias)) {
						throw new UnsupportedPostgrestExpressionError(
							`Unsupported PostgREST projection alias '${alias}': aliases must be flat identifiers.`
						)
					}
					if (!(value instanceof DbVariable)) {
						throw new UnsupportedPostgrestExpressionError(
							`Unsupported PostgREST projection '${alias}': only flat field projections with aliases are translatable; computed or nested projections reject before requests.`
						)
					}
					assertFieldPath(value.name)
					proj[alias] = value.name
				}
				projection = proj
			}
			continue
		}
		if (op.kind === 'skip') {
			seenWindow = true
			skip += op.n
			continue
		}
		seenWindow = true
		take = take === null ? op.n : Math.min(take, op.n)
	}
	const sourceOrders = orders.map((o) => {
		if (projection !== null) {
			const src =
				projection[o.field] ?? (Object.values(projection).includes(o.field) ? o.field : undefined)
			if (src === undefined) {
				throw new UnsupportedPostgrestExpressionError(
					`Ordering field '${o.field}' is not part of the PostgREST projection: order by a projected field/alias or order before select().`
				)
			}
			return { field: src, direction: o.direction }
		}
		return o
	})
	const params: Array<readonly [string, string]> = []
	for (const f of filters) {
		const { columns, logic } = splitFilters(f)
		for (const c of columns) params.push(c)
		for (const p of logic) params.push([p.key, p.value])
	}
	const hiddenKeys: string[] = []
	let selectFields: string[] | null = null
	if (opts.terminal === 'count') {
		// Count needs no row bodies.
	} else if (scalarField !== null) {
		selectFields = [scalarField]
	} else if (projection !== null) {
		selectFields = Object.entries(projection).map(([alias, src]) =>
			alias === src ? src : `${alias}:${src}`
		)
		for (const k of uniqueKeys) {
			if (!Object.values(projection).includes(k) && !hiddenKeys.includes(k)) hiddenKeys.push(k)
		}
	}
	if (selectFields !== null) {
		for (const h of hiddenKeys) selectFields.push(h)
		params.push(['select', selectFields.join(',')])
	}
	if (opts.terminal !== 'count') {
		const orderedFields = new Set(sourceOrders.map((o) => o.field))
		for (const k of uniqueKeys) {
			if (!orderedFields.has(k)) sourceOrders.push({ field: k, direction: 'asc' })
		}
	}
	if (sourceOrders.length > 0) {
		params.push(['order', sourceOrders.map((o) => `${o.field}.${o.direction}`).join(',')])
	}
	return { resource, uniqueKeys, params, skip, take, projection, scalarField, hiddenKeys }
}

export function buildRequestPlan(
	compiled: CompiledQuery,
	terminal: RequestPlan['terminal'],
	pageSize: number,
	maxPages: number
): RequestPlan {
	const qs = new URLSearchParams(compiled.params.map(([k, v]) => [k, v])).toString()
	return {
		resource: compiled.resource,
		path: encodeURIComponent(compiled.resource),
		query: qs,
		params: compiled.params.map(([k, v]) => [k, v] as const),
		terminal,
		pagination: {
			strategy: 'range',
			pageSize,
			maxPages,
			uniqueKeys: compiled.uniqueKeys,
			window: { skip: compiled.skip, take: compiled.take },
		},
	}
}

export function decodeRow<T>(raw: unknown, compiled: CompiledQuery): T {
	if (compiled.scalarField !== null) {
		const rec = raw as Record<string, unknown>
		return rec[compiled.scalarField] as T
	}
	if (compiled.projection !== null) {
		const rec = raw as Record<string, unknown>
		const out: Record<string, unknown> = {}
		for (const alias of Object.keys(compiled.projection)) out[alias] = rec[alias]
		return out as T
	}
	return raw as T
}
