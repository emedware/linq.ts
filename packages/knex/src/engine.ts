import {
	DbAtom,
	DbCollection,
	DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
	isArithmeticOperator,
	isBooleanStringOperator,
	isComparisonOperator,
	isSupportedPartialValue,
	type Predicate,
	parsePredicate,
	snapshotPartial,
} from '@linq.ts/core/provide'
import type { Knex } from 'knex'

// Private Use Area characters boolean markers
const booleanMarkers = { false: '\uEE10', true: '\uEE11' }
const usedMarkers = { '\uEE10': false, '\uEE11': true }

/**
 * Run one composed query promise through post-processing: boolean-marker columns
 * (`CASE … THEN <P_EE10> ELSE <P_EE11>`) map back to `true`/`false`, `_<col>_values`
 * CSV columns collapse to arrays, and `_count` strings become numbers.
 *
 * @param output - promise of raw driver rows
 * @returns rows with decoded booleans / arrays / counts
 */
export async function postProcessKnexQuery<Output>(output: Promise<Output[]>): Promise<Output[]> {
	const results = await output
	return results.map((row: Output) => {
		if (row === null || typeof row !== 'object') return row
		const convertedRow: Record<string, unknown> = {}
		for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
			if (key.startsWith('_') && key.endsWith('_values')) {
				const originalKey = key.slice(1, -7)
				convertedRow[originalKey] =
					typeof value === 'string' && value ? (value as string).split(',') : []
			} else if (key === '_count') {
				convertedRow.count = Number.parseInt(value as string, 10)
			} else {
				convertedRow[key] =
					(usedMarkers as Record<string, unknown>)[value as string] ?? (value as unknown)
			}
		}
		return convertedRow as Output
	})
}
/** Parameterized SQL fragment: `text` with `?`/`??` placeholders plus ordered `bindings`. */
export interface SqlExpr {
	text: string
	bindings: string[] | number[] | (string | number | boolean | null)[] | any[]
}

/** Table aliases available when compiling inside a join projection/keys.
 * `__outer.col` resolves against `outerAlias`, `__inner.col` against `innerAlias`.
 */
export interface KnexScope {
	outerAlias?: string
	innerAlias?: string
	groupKey?: SqlExpr
}

function boolMarker(value: boolean): string {
	return value ? booleanMarkers.true : booleanMarkers.false
}

function combine(parts: SqlExpr[], sep: string): SqlExpr {
	return {
		text: parts.map((p) => p.text).join(sep),
		bindings: parts.flatMap((p) => p.bindings),
	}
}

function paren(e: SqlExpr): SqlExpr {
	return { text: `(${e.text})`, bindings: e.bindings }
}

/** `client.raw` with our `SqlExpr` bindings (knex types want `string[]`-ish). */
function knexRaw(
	client: { raw: Knex['raw'] },
	text: string,
	bindings: SqlExpr['bindings']
): Knex.Raw {
	return client.raw(text, bindings as string[])
}

/** `alias.column` for join-scoped compilation; unscoped → error (no alias yet). */
function qualified(alias: string | undefined, column: string): SqlExpr {
	if (!alias) {
		throw new Error(
			`Join-scoped column '${column}' compiled outside a join: this is a provider bug.`
		)
	}
	return { text: '??.??', bindings: [alias, column] }
}

/** CASE WHEN <cond> THEN <marker-true> ELSE <marker-false> END — the
 *  cross-dialect boolean encoding until native booleans land. */
function booleanCase(cond: SqlExpr): SqlExpr {
	return {
		text: `CASE WHEN ${cond.text} THEN ? ELSE ? END`,
		bindings: [...cond.bindings, boolMarker(true), boolMarker(false)],
	}
}

/**
 * Total translation of a `DbValue` AST to parameterized SQL.
 * Identifiers → `??`, values → `?`. Never interpolates a value.
 *
 * @param node - IR to compile (`DbVariable` column, `DbAtom` literal, `DbOperator` op, `DbObject` select shape)
 * @param whereMode - `true` inside `WHERE`: boolean string predicates stay bare conditions, otherwise wrapped in marker `CASE`
 * @param scope - join aliases resolving `__outer.*` / `__inner.*`
 * @returns parameterized SQL fragment
 * @throws on bare `__outer`/`__inner` (use `__outer.<col>`), `DbObject` in scalar position, or unsupported operators
 * @example
 * ```ts
 * toSQL(provider.from<User>('users').where((u) => u.age > 21).take(1))
 * ```
 */
export function toKnexExpr(
	node: DbValue | DbObject<any>,
	whereMode = false,
	scope?: KnexScope
): SqlExpr {
	if (node instanceof DbVariable) {
		if (scope?.groupKey && node.name === '__key') return scope.groupKey
		if (scope?.groupKey && node.name.startsWith('__')) {
			throw new Error(`Unsupported HAVING group reference '${node.name}'`)
		}
		// Inside join projections/keys, `__outer.col` / `__inner.col`
		// qualify the column with the table alias so `inner join ... as j1`
		// doesn't produce ambiguous column references.
		if (node.name.startsWith('__outer.')) {
			return qualified(scope?.outerAlias, node.name.slice('__outer.'.length))
		}
		if (node.name.startsWith('__inner.')) {
			return qualified(scope?.innerAlias, node.name.slice('__inner.'.length))
		}
		if (node.name === '__outer' || node.name === '__inner') {
			throw new Error(
				`Bare '${node.name}' has no column: use '${node.name}.<column>' (e.g. o => o.id).`
			)
		}
		return { text: '??', bindings: [node.name] }
	}

	if (node instanceof DbAtom) {
		return { text: '?', bindings: [node.value] }
	}

	if (node instanceof DbObject) {
		throw new Error('DbObject cannot be compiled to a scalar SQL expression')
	}

	if (node instanceof DbOperator) {
		const op = node.operator
		const operands = node.operands
		if (scope?.groupKey) {
			const aggregate = lowerGroupAggregate(node)
			if (aggregate) return aggregate
		}

		// --- comparison: =, !=, <, >, <=, >= (incl. column-vs-column, null) ---
		if (isComparisonOperator(op)) {
			if (operands.length !== 2) {
				throw new Error(`Comparison operator '${op}' requires exactly 2 operands`)
			}
			const [left, right] = operands as DbValue[]
			const l = toKnexExpr(left, whereMode, scope)
			const r = toKnexExpr(right, whereMode, scope)
			if (right instanceof DbAtom && right.value === null) {
				return { text: `${l.text} IS NULL`, bindings: l.bindings }
			}
			if (left instanceof DbAtom && left.value === null) {
				return { text: `${r.text} IS NULL`, bindings: r.bindings }
			}
			return combine([l, r], ` ${op} `)
		}

		// --- boolean: &&, ||, ! ---
		if (op === '&&' || op === '||') {
			if (operands.length < 2) {
				throw new Error(`Logical operator '${op}' requires at least 2 operands`)
			}
			const sep = op === '&&' ? ' AND ' : ' OR '
			return paren(
				combine(
					(operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope)),
					sep
				)
			)
		}
		if (op === '!') {
			if (operands.length !== 1) {
				throw new Error(`Operator '!' requires exactly 1 operand`)
			}
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			return { text: `(NOT ${inner.text})`, bindings: inner.bindings }
		}

		// --- arithmetic: + - * / % (nested ok) ---
		if (isArithmeticOperator(op)) {
			if (operands.length !== 2) {
				throw new Error(`Arithmetic operator '${op}' requires exactly 2 operands`)
			}
			const [left, right] = operands as DbValue[]
			// `+` on a string operand is JS concatenation, not SQL addition.
			// Note: column types are usually unknown (null-kind) at this stage,
			// so a string *literal* on either side also selects concatenation.
			const isStringConcat =
				left.type.kind === 'string' ||
				right.type.kind === 'string' ||
				(left instanceof DbAtom && typeof left.value === 'string') ||
				(right instanceof DbAtom && typeof right.value === 'string')
			if (op === '+' && isStringConcat) {
				const l = toKnexExpr(left, whereMode, scope)
				const r = toKnexExpr(right, whereMode, scope)
				return combine([l, r], ' || ')
			}
			const l = toKnexExpr(left, whereMode, scope)
			const r = toKnexExpr(right, whereMode, scope)
			return paren(combine([l, r], ` ${op} `))
		}

		// --- null checks / coalesce / ternary ---
		if (op === 'isNull' || op === 'isNotNull') {
			if (operands.length !== 1) {
				throw new Error(`Operator '${op}' requires exactly 1 operand`)
			}
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			const keyword = op === 'isNull' ? 'IS NULL' : 'IS NOT NULL'
			return { text: `(${inner.text} ${keyword})`, bindings: inner.bindings }
		}
		if (op === '??') {
			if (operands.length !== 2) {
				throw new Error(`Operator '??' requires exactly 2 operands`)
			}
			const parts = (operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope))
			return {
				text: `COALESCE(${parts[0].text}, ${parts[1].text})`,
				bindings: parts.flatMap((p) => p.bindings),
			}
		}
		if (op === '?:') {
			if (operands.length !== 3) {
				throw new Error(`Operator '?:' requires exactly 3 operands`)
			}
			const parts = (operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope))
			return {
				text: `(CASE WHEN ${parts[0].text} THEN ${parts[1].text} ELSE ${parts[2].text} END)`,
				bindings: parts.flatMap((p) => p.bindings),
			}
		}

		// --- string transforms → SQL functions ---
		if (op === 'toUpperCase' || op === 'toLowerCase') {
			if (operands.length !== 1) {
				throw new Error(`Operator '${op}' requires exactly 1 operand`)
			}
			const sqlFunc = op === 'toUpperCase' ? 'UPPER' : 'LOWER'
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			return { text: `${sqlFunc}(${inner.text})`, bindings: inner.bindings }
		}
		if (op === 'trim') {
			if (operands.length !== 1) {
				throw new Error(`Operator 'trim' requires exactly 1 operand`)
			}
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			return { text: `TRIM(${inner.text})`, bindings: inner.bindings }
		}
		if (op === 'length') {
			if (operands.length !== 1) {
				throw new Error(`Operator 'length' requires exactly 1 operand`)
			}
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			return { text: `LENGTH(${inner.text})`, bindings: inner.bindings }
		}
		if (op === 'substring') {
			if (operands.length < 2 || operands.length > 3) {
				throw new Error(`Operator 'substring' requires 2 or 3 operands`)
			}
			const parts = (operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope))
			// JS substring is 0-based, SQL SUBSTR is 1-based: shift start by +1
			const length = parts[2] ? `, ${parts[2].text}` : ''
			return {
				text: `SUBSTR(${parts[0].text}, ${parts[1].text} + 1${length})`,
				bindings: parts.flatMap((p) => p.bindings),
			}
		}
		if (op === 'indexOf') {
			if (operands.length !== 2) {
				throw new Error(`Operator 'indexOf' requires exactly 2 operands`)
			}
			const parts = (operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope))
			// SQL INSTR is 1-based (0 = not found), JS indexOf is 0-based (-1)
			return {
				text: `(INSTR(${parts[0].text}, ${parts[1].text}) - 1)`,
				bindings: parts.flatMap((p) => p.bindings),
			}
		}
		if (op === 'replace') {
			if (operands.length !== 3) {
				throw new Error(`Operator 'replace' requires exactly 3 operands`)
			}
			const parts = (operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope))
			return {
				text: `REPLACE(${parts[0].text}, ${parts[1].text}, ${parts[2].text})`,
				bindings: parts.flatMap((p) => p.bindings),
			}
		}
		if (op === 'concat') {
			if (operands.length === 0) {
				throw new Error(`Operator 'concat' requires at least 1 operand`)
			}
			return combine(
				(operands as DbValue[]).map((o) => toKnexExpr(o, whereMode, scope)),
				' || '
			)
		}

		// --- Math.floor/ceil/round/abs → SQL (also used for expression decade keys) ---
		if (op === 'floor' || op === 'ceil' || op === 'round' || op === 'abs') {
			if (operands.length !== 1) {
				throw new Error(`Operator '${op}' requires exactly 1 operand`)
			}
			const sqlFunc =
				op === 'floor' ? 'FLOOR' : op === 'ceil' ? 'CEIL' : op === 'round' ? 'ROUND' : 'ABS'
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			return { text: `${sqlFunc}(${inner.text})`, bindings: inner.bindings }
		}

		// --- string predicates → boolean CASE in select, bare condition in WHERE ---
		if (isBooleanStringOperator(op)) {
			if (operands.length !== 2) {
				throw new Error(`String operator '${op}' requires exactly 2 operands`)
			}
			const [str, search] = operands as DbValue[]
			if (!(search instanceof DbAtom)) {
				throw new Error(
					`String operator '${op}' requires a literal search argument, got a column or expression`
				)
			}
			const s = toKnexExpr(str, whereMode, scope)
			const cond: SqlExpr =
				op === 'contains'
					? { text: `INSTR(${s.text}, ?) > 0`, bindings: [...s.bindings, search.value] }
					: { text: `${s.text} LIKE ?`, bindings: [...s.bindings, likePattern(op, search.value)] }
			// In WHERE the bare condition filters rows; in select/order the
			// CASE wraps it so the boolean marker round-trips to true/false.
			return whereMode ? cond : booleanCase(cond)
		}
		if (op === 'isEmpty' || op === 'isNullOrEmpty' || op === 'like') {
			const inner = toKnexExpr(operands[0] as DbValue, whereMode, scope)
			const cond: SqlExpr =
				op === 'isEmpty'
					? { text: `LENGTH(${inner.text}) = 0`, bindings: inner.bindings }
					: op === 'isNullOrEmpty'
						? {
								text: `(${inner.text} IS NULL OR LENGTH(${inner.text}) = 0)`,
								bindings: [...inner.bindings, ...inner.bindings],
							}
						: {
								text: `${inner.text} LIKE ?`,
								bindings: [...inner.bindings, (operands[1] as DbAtom<never>).value],
							}
			return whereMode ? cond : booleanCase(cond)
		}

		if (op === 'includes') {
			return toKnexIncludes(operands as DbValue[], whereMode, scope)
		}

		throw new Error(`Unsupported expression for Knex: '${op}'`)
	}

	throw new Error(`Unsupported predicate structure for Knex: ${JSON.stringify(node)}`)
}

function likePattern(op: string, search: unknown): string {
	if (typeof search !== 'string') {
		throw new Error(`String operator '${op}' requires a string literal search argument`)
	}
	if (op === 'startsWith') {
		return `${search}%`
	}
	if (op === 'endsWith') {
		return `%${search}`
	}
	return `%${search}%`
}

/**
 * Lower bound collection membership to parameterized SQL with total boolean
 * semantics (never SQL unknown): for scalar SQL `x` and non-null values `V`,
 * `(x IS NOT NULL AND x IN (?, ...))`, ORed with `x IS NULL` when null is
 * present; `x IS NULL` for null-only lists; constant false for empty lists.
 * Each `x` occurrence preserves its expression bindings (joins, nested
 * scalars); `!`/projection reuse the boolean marker path.
 */
function toKnexIncludes(operands: DbValue[], whereMode: boolean, scope?: KnexScope): SqlExpr {
	if (operands.length !== 2 || !(operands[0] instanceof DbCollection)) {
		throw new Error(
			`Collection membership 'includes' requires a bound array/Set snapshot and exactly one scalar value expression.`
		)
	}
	const needle = operands[1]
	if (needle instanceof DbCollection || needle instanceof DbObject) {
		throw new Error(
			'Collection membership takes a scalar value expression; nested collections and object shapes are not supported.'
		)
	}
	if (needle instanceof DbOperator && needle.operator.startsWith('__')) {
		throw new Error(
			`Collection membership takes a scalar value expression; group aggregate '${needle.operator}' is not supported here.`
		)
	}
	const values = (operands[0] as DbCollection).snapshot()
	const nonNull = values.filter((v) => v !== null)
	const hasNull = values.length !== nonNull.length
	// Empty membership is always false (no empty IN syntax).
	if (values.length === 0) {
		return { text: '(1 = 0)', bindings: [] }
	}
	const x = toKnexExpr(needle, whereMode, scope)
	// Repeat `x` per branch: preserve its bindings each time it occurs.
	const inList =
		nonNull.length === 0
			? null
			: {
					text: `(${x.text} IS NOT NULL AND ${x.text} IN (${nonNull.map(() => '?').join(', ')}))`,
					bindings: [...x.bindings, ...x.bindings, ...nonNull],
				}
	const nullBranch = hasNull ? { text: `(${x.text} IS NULL)`, bindings: [...x.bindings] } : null
	const cond: SqlExpr =
		inList && nullBranch
			? {
					text: `(${inList.text} OR ${nullBranch.text})`,
					bindings: [...inList.bindings, ...nullBranch.bindings],
				}
			: ((inList ?? nullBranch) as SqlExpr)
	// `includes` SQL is already total: return the bare condition in both modes.
	// `where` uses it directly; `select`/`orderBy` wrap once via `booleanCase`
	// (see `toKnexSelect`), avoiding the double-CASE that collapses to false.
	return cond
}

/** `select` of a boolean flag wraps it in the marker CASE so the value
 *  round-trips to true/false through `postProcessKnexQuery`. In WHERE
 *  position the bare condition is used instead (see `whereMode`). */

/**
 * Lower a boolean predicate to a Knex `whereRaw` clause (bare condition, no marker `CASE`).
 *
 * @param predicate - parsed `where` IR
 * @returns mutator applying the `WHERE` to a `Knex.QueryBuilder`
 * @example
 * ```ts
 * cloneWith(toKnexWhere(parsePredicate((u) => u.age > 21)))
 * ```
 */
export function toKnexWhere(predicate: DbValue): (query: any) => any {
	return (query) => {
		if (predicate instanceof DbAtom && predicate.value === true) return query
		const expr = toKnexExpr(predicate, true)
		return query.whereRaw(expr.text, expr.bindings as string[])
	}
}

/**
 * Lower a unary partial-object predicate to a Knex `whereRaw` clause with
 * composition-time capture. Scalar/null values compile to bound equality
 * conditions (null → `IS NULL`); structured values reject explicitly at
 * composition time. Field names are literal top-level keys: dotted names are
 * quoted as a single identifier via `wrapIdentifier` (unlike `??` bindings,
 * which the formatter would split into `a`.`b`).
 *
 * Empty or undefined-only objects match every row (no condition emitted).
 * Functions compile via `parsePredicate`; anything else throws.
 *
 * @param predicate - `Predicate<Entry>` (function or `Partial<Entry>`)
 * @returns mutator applying the `WHERE` to a `Knex.QueryBuilder`
 */
export function toKnexPartialWhere<Entry>(
	predicate: Predicate<Entry>,
	bindings: import('@linq.ts/core/provide').Bindings = {}
): (query: any) => any {
	if (typeof predicate === 'function') {
		const parsed = parsePredicate(predicate, bindings)
		if (parsed instanceof DbAtom && parsed.value === true) return (query) => query
		return toKnexWhere(parsed)
	}
	if (predicate !== null && typeof predicate === 'object') {
		const snap = snapshotPartial(predicate as Partial<Entry>) as [string, unknown][]
		for (const [field, value] of snap) {
			if (value !== null && !isSupportedPartialValue(value)) {
				throw new Error(
					`Unsupported partial predicate value for field '${field}': only number, string, boolean, and null can be compared; got ${Array.isArray(value) ? 'array' : typeof value}.`
				)
			}
		}
		if (snap.length === 0) return (query) => query
		return (query) => {
			const wrap = (f: string): string =>
				typeof query?.client?.wrapIdentifier === 'function' ? query.client.wrapIdentifier(f) : '??'
			for (const [field, value] of snap) {
				const col = wrap(field)
				if (value === null) query = query.whereRaw(`${col} IS NULL`)
				else if (col === '??') query = query.where(field, value as never)
				else query = query.whereRaw(`${col} = ?`, [value])
			}
			return query
		}
	}
	throw new Error('predicate must be a function or a partial object')
}

/**
 * Lower a partial-object counterexample probe for `all()`: rows where the
 * conjunction fails. Null-valued fields mismatch on `IS NOT NULL`; scalar
 * fields mismatch on `!= value OR IS NULL` (SQL `NULL != ?` yields UNKNOWN,
 * so the explicit `IS NULL` arm keeps null names as counterexamples, in
 * agreement with local matching). Empty snapshots have no counterexamples.
 *
 * @param predicate - `Predicate<Entry>` (function or `Partial<Entry>`)
 * @returns mutator restricting the builder to counterexample rows
 */
export function toKnexNegatedPartialWhere<Entry>(
	predicate: Predicate<Entry>,
	bindings: import('@linq.ts/core/provide').Bindings = {}
): (query: any) => any {
	if (typeof predicate === 'function') {
		const expr = toKnexExpr(parsePredicate(predicate, bindings), true)
		return (q) =>
			q.whereNot((b: Knex.QueryBuilder) => {
				void b.whereRaw(expr.text, expr.bindings as string[])
			})
	}
	if (predicate !== null && typeof predicate === 'object') {
		const snap = snapshotPartial(predicate as Partial<Entry>) as [string, unknown][]
		for (const [field, value] of snap) {
			if (value !== null && !isSupportedPartialValue(value)) {
				throw new Error(
					`Unsupported partial predicate value for field '${field}': only number, string, boolean, and null can be compared; got ${Array.isArray(value) ? 'array' : typeof value}.`
				)
			}
		}
		return (query) => {
			if (snap.length === 0) return query.whereRaw('1 = 0')
			return query.where((b: Knex.QueryBuilder) => {
				for (const [field, value] of snap) {
					const wrap = (f: string): string =>
						typeof query?.client?.wrapIdentifier === 'function'
							? query.client.wrapIdentifier(f)
							: '??'
					if (value === null) {
						const col = wrap(field)
						if (col === '??') void b.orWhereNotNull(field)
						else void b.orWhereRaw(`${col} IS NOT NULL`)
					} else {
						const col = wrap(field)
						if (col === '??') {
							void b.orWhereNot(field, value as never).orWhereNull(field)
						} else {
							void b.orWhereRaw(`${col} != ? OR ${col} IS NULL`, [value as string])
						}
					}
				}
			})
		}
	}
	throw new Error('predicate must be a function or a partial object')
}

function isBooleanExpr(node: DbValue): boolean {
	return node.type.kind === 'boolean'
}

/**
 * Lower a projection to a Knex `select`: object shapes become one raw per key
 * (boolean expressions wrapped in the marker `CASE` so sqlite `0/1` decodes back
 * to `true/false`); scalar selectors project a single column.
 *
 * @param selector - parsed `select` IR (`DbObject` shape or scalar `DbValue`)
 * @returns mutator replacing the builder's projection
 */
export function toKnexSelect(selector: DbValue | DbObject<any>): (query: any) => any {
	return (query) => {
		if (selector instanceof DbObject) {
			const selectObj: Record<string, any> = {}
			for (const [key, value] of Object.entries(selector.properties)) {
				// Boolean-typed expressions need the marker CASE or sqlite
				// returns 0/1 and postProcess can't map them back to bools.
				const expr = isBooleanExpr(value) ? booleanCase(toKnexExpr(value)) : toKnexExpr(value)
				selectObj[key] = knexRaw(query.client, expr.text, expr.bindings)
			}
			return query.select(selectObj)
		}

		// Scalar selector (orderBy-style or single projection): wrap bools.
		const expr = isBooleanExpr(selector) ? booleanCase(toKnexExpr(selector)) : toKnexExpr(selector)
		return query.select(knexRaw(query.client, expr.text, expr.bindings))
	}
}

/**
 * Lower one field's ordering to `orderByRaw`. Object selectors order by every value.
 *
 * @param selector - parsed `orderBy` IR (`DbObject` values or scalar `DbValue`)
 * @param direction - `'asc'` or `'desc'`
 * @returns mutator appending the `ORDER BY` to a `Knex.QueryBuilder`
 */
export function toKnexOrderBy(
	selector: DbValue | DbObject<any>,
	direction: 'asc' | 'desc'
): (query: any) => any {
	return (query) => {
		if (selector instanceof DbObject) {
			for (const value of Object.values(selector.properties)) {
				const expr = toKnexExpr(value)
				query = query.orderByRaw(`${expr.text} ${direction}`, expr.bindings)
			}
		} else {
			const expr = toKnexExpr(selector)
			query = query.orderByRaw(`${expr.text} ${direction}`, expr.bindings)
		}

		return query
	}
}

/** One chained `orderBy/thenBy` entry awaiting Knex lowering. */
export interface KnexOrdering {
	selector: DbValue | DbObject<any>
	direction: 'asc' | 'desc'
}

/**
 * Lower the full chained ordering to Knex. Clears the builder's existing `order`
 * state first — the chain is the full truth.
 *
 * @param orders - one entry per `orderBy`/`thenBy` in chain order
 * @returns mutator resetting + reapplying `ORDER BY` on a `Knex.QueryBuilder`
 */
export function toKnexOrderChain(orders: KnexOrdering[]): (query: any) => any {
	return (query) => {
		// A previous orderBy on the cloned builder may already exist; the
		// chain is the full truth, so reset Knex's order state first.
		if (typeof query.clear === 'function') {
			query = query.clear('order')
		}
		for (const { selector, direction } of orders) {
			query = toKnexOrderBy(selector, direction)(query)
		}
		return query
	}
}

/** Aliased inner table for the next join (`__j0`, `__j1`, …).
 *
 * @param joinCount - joins already emitted on this query
 * @returns fresh alias disjoint from subquery aliases (`__sqN`)
 */
export function nextJoinAlias(joinCount: number): string {
	return `__j${joinCount}`
}

export interface KnexJoinSpec {
	/** Inner table name (aliased to `innerAlias` in the JOIN). */
	innerTable: string
	/** Pre-built inner subquery (when the inner is a composed query, not a plain table). */
	innerSubquery?: Knex.QueryBuilder
	innerAlias: string
	outerAlias: string
	outerKey: DbValue
	innerKey: DbValue
	result: DbObject<any>
	mode: 'inner' | 'left'
}

function isBooleanDbValue(value: DbValue | DbObject<any>): boolean {
	return !(value instanceof DbObject) && (value as DbValue).type.kind === 'boolean'
}

/**
 * `join(innerTable, outerKey, innerKey, result, mode)` for Knex.
 * The inner table is joined under a fresh alias and the result selector
 * projects scoped (`__outer.`/`__inner.`) columns. Re-selecting replaces
 * Knex's default `*` so the joined rows have exactly the result shape.
 */
export function toKnexJoin(spec: KnexJoinSpec): (query: any) => any {
	return (query) => {
		const scope: KnexScope = { outerAlias: spec.outerAlias, innerAlias: spec.innerAlias }
		const outerKey = toKnexExpr(spec.outerKey, false, scope)
		const innerKey = toKnexExpr(spec.innerKey, false, scope)
		// `joinRaw` (not `.join()`) so both tables can be aliased without
		// Knex quoting quirks; keys compile to `alias`.`col` pairs. A composed
		// inner embeds as `(<subquery SQL>) as <alias>` with its bindings
		// spliced first so parameter order matches the placeholders.
		const joinKeyword = spec.mode === 'left' ? 'left join' : 'inner join'
		let next: any
		if (spec.innerSubquery) {
			const built = spec.innerSubquery.toSQL()
			next = query.joinRaw(
				`${joinKeyword} (${built.sql}) as ?? on ${outerKey.text} = ${innerKey.text}`,
				[
					...(built.bindings as unknown[]),
					spec.innerAlias,
					...outerKey.bindings,
					...innerKey.bindings,
				] as string[]
			)
		} else {
			next = query.joinRaw(`${joinKeyword} ?? as ?? on ${outerKey.text} = ${innerKey.text}`, [
				spec.innerTable,
				spec.innerAlias,
				...outerKey.bindings,
				...innerKey.bindings,
			])
		}
		// Project the join result, replacing any inherited projection: `select
		// *` from a wrapped derived-table outer would otherwise leak the
		// subquery columns alongside the result shape. `clearSelect` first so
		// joined rows have exactly the result shape.
		const parts: string[] = []
		const selectBindings: unknown[] = []
		for (const [alias, value] of Object.entries(spec.result.properties)) {
			const compiled =
				value instanceof DbObject
					? toKnexJoinObject(value, scope)
					: isBooleanDbValue(value)
						? booleanCase(toKnexExpr(value, false, scope))
						: toKnexExpr(value, false, scope)
			parts.push(`${compiled.text} as ??`)
			selectBindings.push(...compiled.bindings, alias)
		}
		if (parts.length > 0) {
			next = next.clearSelect().select(knexRaw(next.client, parts.join(', '), selectBindings))
		}
		return next
	}
}

/** Nested object inside a join projection (`{ address: { city: o.city } }`). */
function toKnexJoinObject(obj: DbObject<any>, scope: KnexScope): SqlExpr {
	const parts: string[] = []
	const bindings: (string | number | boolean | null)[] = []
	for (const value of Object.values(obj.properties)) {
		const compiled =
			value instanceof DbObject
				? toKnexJoinObject(value, scope)
				: isBooleanDbValue(value)
					? booleanCase(toKnexExpr(value, false, scope))
					: toKnexExpr(value, false, scope)
		parts.push(compiled.text)
		bindings.push(...compiled.bindings)
	}
	// Nested objects have no SQL row shape; only their leaves matter here.
	// (Top-level aliases are applied by the caller.)
	return { text: parts.join(', '), bindings }
}

export interface KnexQueryState<_Input> {
	query: Knex.QueryBuilder
	bindings: import('@linq.ts/core/provide').Bindings
	tableName: string
	/** Display alias for the root. Equals `tableName` for plain tables; the
	 *  generated `__sqN` alias once the root is a composed subquery. Join
	 *  scopes qualify outer columns against this — it must match the alias
	 *  the root is actually addressable under. */
	rootAlias: string
	orders: KnexOrdering[]
	skipCount: number
	takeCount: number | null
	distinctFlag: boolean
	joinCount: number
	/** Set once any operator composes the builder (where/select/order/skip/take/distinct/join/group/set-op). Plain-table inners must be uncomposed. */
	composed: boolean
	/** Monotonic subquery-join aliases (`__sq0`, `__sq1`, …), disjoint from `__jN`. */
	subqueryCount: number
	/** True once the root builder is `from(subquery)` — informational; the
	 *  builder itself is the source of truth for SQL emission. */
	hasSubqueryRoot: boolean
	/** Scalar `select(u => u.col)` projects a single `value` column unwrapped by `toArray()`. */
	scalarMode?: boolean
}

/** Fresh state for a `from(table)` root (no paging/ordering/distinct/joins yet). */
export function initialKnexState<Entry>(knex: Knex, tableName: string): KnexQueryState<Entry> {
	return {
		query: knex(tableName),
		bindings: {},
		tableName,
		rootAlias: tableName,
		orders: [],
		skipCount: 0,
		takeCount: null,
		distinctFlag: false,
		joinCount: 0,
		composed: false,
		subqueryCount: 0,
		hasSubqueryRoot: false,
	}
}

/** Aliased subquery for the next composed-join inner (`__sq0`, `__sq1`, …). */
export function nextSubqueryAlias(subqueryCount: number): string {
	return `__sq${subqueryCount}`
}
export interface KnexGroupJoinSpec {
	/** Outer table alias in the joined query. */
	outerAlias: string
	innerTable: string
	/** Pre-built inner subquery (when the inner is a composed query, not a plain table). */
	innerSubquery?: Knex.QueryBuilder
	innerAlias: string
	outerKey: DbValue
	innerKey: DbValue
	keyColumn: string | null
	keyExpr: SqlExpr
	outerSelects: { alias: string; expr: DbValue | DbObject<unknown> }[]
	aggregates: { alias: string; op: string; arg: DbValue | null; filters: DbValue[] }[]
	mode: 'inner' | 'left'
}

/**
 * `groupJoin(inner, outerKey, innerKey, result)` for Knex: one statement.
 * `LEFT JOIN <inner> AS <alias> ON <outerKey> = <innerKey>`, `GROUP BY` the
 * outer key expression, outer (non-grouped) columns via `MIN()` (constant
 * within a group), and `g` entries aggregates (`count/sum/avg/min/max`,
 * incl. `entries.where(..)` filters) via `COUNT(CASE...)`/`SUM(CASE...)`.
 * Only the documented shape is supported; anything else throws explicitly.
 */
export function toKnexGroupJoin(
	spec: KnexGroupJoinSpec
): (query: Knex.QueryBuilder) => Knex.QueryBuilder {
	return (query) => {
		const scope: KnexScope = { outerAlias: spec.outerAlias, innerAlias: spec.innerAlias }
		const outerKey = toKnexExpr(spec.outerKey, false, scope)
		const innerKey = toKnexExpr(spec.innerKey, false, scope)
		const next: any = spec.innerSubquery
			? query.joinRaw(
					`left join (${spec.innerSubquery.toSQL().sql}) as ?? on ${outerKey.text} = ${innerKey.text}`,
					[
						...(spec.innerSubquery.toSQL().bindings as unknown[]),
						spec.innerAlias,
						...outerKey.bindings,
						...innerKey.bindings,
					] as string[]
				)
			: query.joinRaw(`left join ?? as ?? on ${outerKey.text} = ${innerKey.text}`, [
					spec.innerTable,
					spec.innerAlias,
					...outerKey.bindings,
					...innerKey.bindings,
				])
		const parts: string[] = []
		const bindings: unknown[] = []
		// Group key first (also the GROUP BY target).
		parts.push(`${spec.keyExpr.text} as ??`)
		bindings.push(...spec.keyExpr.bindings, '__gj_key')
		for (const { alias, expr } of spec.outerSelects) {
			const inner = toKnexExpr(expr, false, scope)
			parts.push(`MIN(${inner.text}) as ??`)
			bindings.push(...inner.bindings, alias)
		}
		for (const { alias, op, arg, filters } of spec.aggregates) {
			const filterExprs = filters.map((f) => toKnexExpr(f, true, scope))
			const cond = filterExprs.length > 0 ? combineFilterConds(filterExprs) : null
			if (op === '__count' && arg === null) {
				const text = cond ? `COUNT(CASE WHEN ${cond.text} THEN 1 END)` : 'COUNT(*)'
				parts.push(`${text} as ??`)
				bindings.push(...(cond?.bindings ?? []), alias)
				continue
			}
			if (arg === null)
				throw new Error(`Group aggregate '${op}' requires exactly one selector argument`)
			const inner = toKnexExpr(arg, false, scope)
			const target = cond ? `CASE WHEN ${cond.text} THEN ${inner.text} END` : inner.text
			const sqlAgg = { __sum: 'SUM', __avg: 'AVG', __min: 'MIN', __max: 'MAX' }[op] ?? null
			if (!sqlAgg) throw new Error(`Unsupported groupJoin aggregate '${op}'`)
			parts.push(`${sqlAgg}(${target}) as ??`)
			bindings.push(...(cond?.bindings ?? []), ...inner.bindings, alias)
		}
		const keyColumn = spec.keyColumn
		const grouped =
			keyColumn !== null
				? next.groupBy(`${spec.outerAlias}.${keyColumn}`)
				: next.groupByRaw(spec.keyExpr.text, spec.keyExpr.bindings as string[])
		return grouped.select(knexRaw(grouped.client, parts.join(', '), bindings))
	}
}

/* TODO: engines
✅ Databases that do support something equivalent

Database	Function	Since Version	Notes
PostgreSQL	json_agg()	9.4 (2014)	Very strong JSON aggregation support.
MySQL	JSON_ARRAYAGG()	5.7 (2015)	Native JSON aggregation.
MariaDB	JSON_ARRAYAGG()	10.2.7 (2017)	Compatible with MySQL syntax.
SQL Server	FOR JSON PATH	2016	Different syntax but full JSON generation.
SQLite	json_group_array()	3.38.0 (Feb 2022)	Very recent addition! Not in many Linux distros yet.
*/
export function toKnexGroupBy<_Input, _Key, Result extends object>(
	keySelector: DbValue,
	resultSelector: DbObject<Result>,
	having?: DbValue
): (query: Knex.QueryBuilder) => Knex.QueryBuilder {
	return (query) => {
		// The key may be a column or an expression (`Math.floor(age/10)*10`);
		// `groupByRaw` groups by the same compiled text we select. A bare
		// `key` result echoes that expression; `key.<col>` is valid only when
		// the key is that plain column.
		const keyExpr = toKnexExpr(keySelector)
		const keyColumn = keySelector instanceof DbVariable ? keySelector.name : null

		const selects: string[] = []
		const bindings: unknown[] = []
		const pushGroupKey = (alias: string) => {
			selects.push(`${keyExpr.text} as ??`)
			bindings.push(...keyExpr.bindings, alias)
		}
		for (const [alias, value] of Object.entries(resultSelector.properties)) {
			// Bare `key` in the result → the group key expression, aliased.
			if (value instanceof DbVariable && value.name === '__key') {
				pushGroupKey(alias)
				continue
			}
			// `key.<col>` — valid only when the key is that plain column.
			if (value instanceof DbVariable && value.name.startsWith('__key.')) {
				const col = value.name.slice('__key.'.length)
				if (col !== keyColumn) {
					throw new Error(
						`Unsupported group key reference '${col}': the key is ${keyColumn === null ? 'an expression' : `column '${keyColumn}'`}.`
					)
				}
				selects.push('?? as ??')
				bindings.push(keyColumn, alias)
				continue
			}
			// `entries.count/sum/avg/min/max(...)` (+ optional `where` filters).
			if (value instanceof DbOperator) {
				const lowered = lowerGroupAggregate(value, alias)
				if (lowered) {
					selects.push(lowered.text)
					bindings.push(...lowered.bindings)
					continue
				}
			}
			// Non-aggregate projections must reference the key column.
			if (value instanceof DbVariable && value.name === keyColumn && keyColumn !== null) {
				selects.push('?? as ??')
				bindings.push(keyColumn, alias)
				continue
			}
			// Key-derived expressions (e.g. `${key}-${key+9}`): substitute the
			// key expression text for each `__key` ref.
			if (value instanceof DbOperator || value instanceof DbAtom) {
				const rebuilt = substituteGroupKey(value, keyExpr)
				if (rebuilt) {
					selects.push(`${rebuilt.text} as ??`)
					bindings.push(...rebuilt.bindings, alias)
					continue
				}
			}
			throw new Error(
				`Unsupported groupBy projection '${alias}': only the key, key-derived expressions, and entries.count/sum/avg/min/max are supported.`
			)
		}

		// Knex `.select(raw)` replaces prior selects but keeps where/order
		// clauses; group by the same key text we select.
		const grouped =
			keyColumn !== null
				? query.groupBy(keyColumn)
				: query.groupByRaw(keyExpr.text, keyExpr.bindings as string[])
		if (having) {
			const predicate = toKnexExpr(having, true, { groupKey: keyExpr })
			grouped.havingRaw(predicate.text, predicate.bindings)
		}
		return grouped.select(knexRaw(query.client, selects.join(', '), bindings))
	}
}

/**
 * Lower one group-aggregate sentinel (`__count`/`__sum`/`__avg`/`__min`/`__max`,
 * incl. `entries.where(…)` filters as `aggFilters`) to SQL with its output alias.
 *
 * @param value - aggregate `DbOperator` IR
 * @param alias - output column name
 * @returns aliased aggregate SQL (`… as ??`), or `null` when `operator` is not an aggregate
 * @throws when the arity is wrong (e.g. arg-less `__sum`)
 */
export function lowerGroupAggregate(value: DbOperator<string>, alias?: string): SqlExpr | null {
	const op = value.operator
	const sqlAgg: Record<string, string> = {
		__count: 'COUNT',
		__sum: 'SUM',
		__avg: 'AVG',
		__min: 'MIN',
		__max: 'MAX',
	}
	if (!(op in sqlAgg)) {
		return null
	}
	const fn = sqlAgg[op]
	const filters = (value as unknown as { aggFilters?: DbValue[] }).aggFilters
	const filterExprs = (filters ?? []).map((f) => toKnexExpr(f, true))
	if (op === '__count' && value.operands.length === 0) {
		const arg = filterExprs.length > 0 ? combineFilterConds(filterExprs) : null
		const text = arg ? `COUNT(CASE WHEN ${arg.text} THEN 1 END)` : 'COUNT(*)'
		return {
			text: alias === undefined ? text : `${text} as ??`,
			bindings: [...(arg?.bindings ?? []), ...(alias === undefined ? [] : [alias])],
		}
	}
	if (value.operands.length !== 1) {
		throw new Error(`Group aggregate '${op}' requires exactly one selector argument`)
	}
	const inner = toKnexExpr(value.operands[0] as DbValue)
	const arg = filterExprs.length > 0 ? combineFilterConds(filterExprs) : null
	const target = arg ? `CASE WHEN ${arg.text} THEN ${inner.text} END` : inner.text
	return {
		text: `${fn}(${target})${alias === undefined ? '' : ' as ??'}`,
		bindings: [
			...(arg?.bindings ?? []),
			...inner.bindings,
			...(alias === undefined ? [] : [alias]),
		],
	}
}

/** `AND` several compiled filter conditions into one condition. */
function combineFilterConds(exprs: SqlExpr[]): SqlExpr {
	if (exprs.length === 1) {
		return exprs[0]
	}
	return paren(combine(exprs, ' AND '))
}

/**
 * Substitute the compiled group-key expression for every `__key` reference
 * inside a result expression (e.g. `` `${key}-${key+9}` `` → concat of the
 * key expr and literals). Returns null when the value doesn't reference the
 * key at all.
 */
function substituteGroupKey(value: DbValue | DbObject<any>, keyExpr: SqlExpr): SqlExpr | null {
	if (value instanceof DbVariable) {
		return value.name === '__key' ? keyExpr : null
	}
	if (value instanceof DbAtom) {
		return { text: '?', bindings: [value.value] }
	}
	if (value instanceof DbObject) {
		return null
	}
	if (value instanceof DbOperator) {
		let touched = false
		const parts = value.operands.map((operand) => {
			if (operand instanceof DbObject) {
				throw new Error('DbObject cannot be compiled to a scalar SQL expression')
			}
			const sub = substituteGroupKey(operand as DbValue, keyExpr)
			if (sub) {
				touched = true
				return sub
			}
			return toKnexExpr(operand as DbValue)
		})
		if (!touched) {
			return null
		}
		return rebuildOperator(value.operator, parts)
	}
	return null
}

const binaryRebuilder =
	(op: string) =>
	(parts: SqlExpr[], bindings: SqlExpr['bindings']): SqlExpr => ({
		text: `(${parts[0].text} ${op} ${parts[1].text})`,
		bindings,
	})

const operatorRebuilders: Record<
	string,
	(parts: SqlExpr[], bindings: SqlExpr['bindings']) => SqlExpr
> = {
	concat: (parts, bindings) => ({ text: parts.map((p) => p.text).join(' || '), bindings }),
	'+': binaryRebuilder('+'),
	'-': binaryRebuilder('-'),
	'*': binaryRebuilder('*'),
	'/': binaryRebuilder('/'),
	'%': binaryRebuilder('%'),
	'?:': (parts, bindings) => ({
		text: `(CASE WHEN ${parts[0].text} THEN ${parts[1].text} ELSE ${parts[2].text} END)`,
		bindings,
	}),
	'??': (parts, bindings) => ({ text: `COALESCE(${parts[0].text}, ${parts[1].text})`, bindings }),
}

/** Rebuild one operator node from already-compiled operand SQL. */
function rebuildOperator(op: string, parts: SqlExpr[]): SqlExpr {
	const bindings = parts.flatMap((p) => p.bindings)
	const rebuild = operatorRebuilders[op]
	if (!rebuild) throw new Error(`Unsupported key-derived groupBy expression operator '${op}'`)
	return rebuild(parts, bindings)
}

/** Scalar projection: `select(u => u.age)` returns a single column (aliased `value`).
 *
 * @param selector - parsed scalar selector IR
 * @returns mutator projecting exactly one column named `value`
 */
export function toKnexSelectScalar(selector: DbValue): (query: any) => any {
	return (query) => {
		const expr =
			selector.type.kind === 'boolean' ? booleanCase(toKnexExpr(selector)) : toKnexExpr(selector)
		return query.select(knexRaw(query.client, `${expr.text} as ??`, [...expr.bindings, 'value']))
	}
}

export interface KnexSetSpec {
	kind: 'union' | 'unionAll' | 'intersect' | 'except'
	left: Knex.QueryBuilder
	right: Knex.QueryBuilder
}

/** Combine two builders with a SQL set operator (single statement).
 *
 * @param spec - `kind` (`union`/`unionAll`/`intersect`/`except`) plus `left`/`right` builders
 * @returns chained builder emitting one set-op statement (order/limit branches wrapped as `select * from (<branch>)`)
 * @example
 * ```ts
 * toKnexSetOp({ kind: 'union', left, right })
 * ```
 */
export function toKnexSetOp(spec: KnexSetSpec): Knex.QueryBuilder {
	const op =
		spec.kind === 'union'
			? 'union'
			: spec.kind === 'unionAll'
				? 'unionAll'
				: spec.kind === 'intersect'
					? 'intersect'
					: 'except'
	// knex supports union/intersect/except chaining on the left builder.
	// Branches that already compose order/limit (e.g. orderBy().take())
	// cannot sit bare in a UNION — sqlite rejects `... union ... order by`.
	// Wrap such branches as `select * from (<branch sql>)` so the set-op
	// stays one valid statement. Plain branches chain directly (identical
	// SQL to before).
	const needsWrap = (qb: Knex.QueryBuilder): boolean => {
		const stmts = (qb as unknown as { _statements?: { grouping: string }[] })._statements ?? []
		return stmts.some((s) => s.grouping === 'order' || s.grouping === 'limit')
	}
	const maybeWrap = (qb: Knex.QueryBuilder): Knex.QueryBuilder => {
		if (!needsWrap(qb)) return qb
		const built = qb.toSQL()
		const knexInstance = qb.client as unknown as Knex
		return knexInstance
			.queryBuilder()
			.select('*')
			.from(knexInstance.raw(`(${built.sql})`, built.bindings as never))
	}
	const left = maybeWrap(spec.left)
	const right = maybeWrap(spec.right)
	const chained = (left as never as Record<string, (arg: unknown) => unknown>)[op](right)
	return chained as unknown as Knex.QueryBuilder
}
