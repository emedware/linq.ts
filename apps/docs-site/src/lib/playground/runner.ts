/**
 * Client-only playground runner: compiles the lq body (`compileBody`), runs
 * the emitted chain twice — once with `table(name)` bound to
 * `KnexStore.from(name)` (stub knex → `toSQL()` display, never executed),
 * once with `table(name)` bound to `mem.from(sampleRows[name])` (real rows).
 *
 * Everything here runs in the visitor's browser only: dynamic imports behind
 * `typeof window`/`onMount` keep SSR/QJS from touching knex/acorn. IDB plan
 * comes from pure `extractKeyRange`/`describePlan` (no IndexedDB needed).
 *
 * Template model: the lq pane holds a body (no backticks/tag). `${...}`
 * positions stay user-typed; bare value identifiers surface as eval-scope
 * errors with a "declare in scope" hint.
 */
import type { IterableRoot, Queryable } from '@linq.ts/core'

export interface PlaygroundError {
	message: string
	clauseIndex?: number
	fragment?: string
}

export interface PlaygroundResult {
	js: string
	sql: string
	bindings: unknown[]
	rows: unknown[]
	plan: string | null
	error: PlaygroundError | null
}

export interface PlaygroundModules {
	formatJs: (js: string, printWidth?: number) => Promise<string>
	formatSql: (sql: string, printWidth?: number) => Promise<string>
	parsePredicate: (fn: (entry: never) => boolean) => unknown
	extractKeyRange: (
		predicates: unknown[],
		keyPath: string | null,
		indexes: Map<string, string>
	) => unknown
	describePlan: (plan: unknown) => string
	compileBody: (body: string, options?: any) => string | null
	splitFromFragment: (fragment: string) => { rangeVar: string; source: string } | null
	LqSyntaxError: new (
		...args: never[]
	) => Error & {
		clauseIndex?: number
		clauseKind?: string
		fragment?: string
	}
	parseLqBody: (body: string, count: number) => { clauses: { kind: string; text: string }[] }
	from: <Entry>(source: IterableRoot<Entry>) => Queryable<Entry>
	KnexStore: new (knex: unknown) => { from(name: string): Queryable<unknown> }
	createStubKnex: () => unknown
	sampleRows: Record<string, Record<string, unknown>[]>
}

export async function loadPlaygroundModules(): Promise<PlaygroundModules> {
	const [
		{ compileBody, splitFromFragment, parseLqBody },
		{ LqSyntaxError },
		{ from },
		{ parsePredicate },
		{ KnexStore },
		{ extractKeyRange, describePlan },
		{ createStubKnex },
		{ sampleRows },
		{ format: prettierFormat },
		{ default: babelPlugin },
		{ default: estreePlugin },
		{ format: formatSqlQuery },
	] = await Promise.all([
		import('@linq.ts/lq/plugin'),
		import('@linq.ts/lq'),
		import('@linq.ts/core'),
		import('@linq.ts/core/provide'),
		import('@linq.ts/knex'),
		import('@linq.ts/idb'),
		import('./stub-knex.js'),
		import('./samples.js'),
		import('prettier/standalone'),
		import('prettier/plugins/babel'),
		import('prettier/plugins/estree'),
		import('sql-formatter'),
	])
	return {
		formatJs: (src: string, printWidth = 80) =>
			prettierFormat(src, {
				parser: 'babel',
				plugins: [babelPlugin, estreePlugin],
				printWidth,
			}),
		// sql-formatter is width-insensitive (fixed exploded layout), so
		// printWidth is accepted for interface symmetry but unused.
		formatSql: (sql: string, _printWidth = 80) =>
			Promise.resolve(formatSqlQuery(sql, { language: 'postgresql' })),
		parsePredicate: parsePredicate as PlaygroundModules['parsePredicate'],
		extractKeyRange: extractKeyRange as PlaygroundModules['extractKeyRange'],
		describePlan: describePlan as PlaygroundModules['describePlan'],
		compileBody,
		splitFromFragment,
		LqSyntaxError: LqSyntaxError as PlaygroundModules['LqSyntaxError'],
		parseLqBody,
		from,
		KnexStore: KnexStore as PlaygroundModules['KnexStore'],
		createStubKnex,
		sampleRows,
	}
}

function isQueryableLike(source: unknown): boolean {
	return (
		source !== null &&
		typeof source === 'object' &&
		typeof (source as { where?: unknown }).where === 'function' &&
		typeof (source as { select?: unknown }).select === 'function'
	)
}

/** Strip trailing statement terminators so prettier-formatted chains round-trip. */
function sanitizeJsExpression(js: string): string {
	const trimmed = js.trim()
	if (!trimmed) throw { message: 'Empty JS expression — write a `from(...)...` chain.' }
	// `return (expr;)` is a SyntaxError; the pane holds one expression, so only
	// trailing `;`s are statement noise. Interior `;`s stay a syntax error.
	return trimmed.replace(/;+$/, '').trim()
}

function evalChain(
	js: string,
	table: (name: string) => unknown,
	from: (source: unknown) => unknown,
	scopeNames: string[],
	scopeValues: unknown[]
): unknown {
	const expr = sanitizeJsExpression(js)
	const factory = new Function('table', 'from', ...scopeNames, `return (${expr});`) as (
		...args: unknown[]
	) => unknown
	try {
		return factory(table, from, ...scopeValues)
	} catch (e) {
		const message = (e as Error).message ?? String(e)
		if (/is not defined/.test(message)) {
			const name = message.split(' ')[0]
			throw {
				message: `${message} — declare "${name}" in scope (add a JS const above, or use table("name") for sources).`,
			}
		}
		throw { message }
	}
}

/** Playground `from`: pass Queryables through, else delegate to mem `from`. */
function makePlaygroundFrom(mods: PlaygroundModules): (source: unknown) => unknown {
	const memFrom = mods.from as (source: unknown) => unknown
	return (source: unknown) => {
		if (isQueryableLike(source)) return source
		return memFrom(source)
	}
}

export function normalizeError(
	mods: PlaygroundModules,
	e: unknown
): { message: string; clauseIndex?: number; fragment?: string } {
	if (e !== null && typeof e === 'object' && 'message' in e && !((e as object) instanceof Error)) {
		return e as { message: string }
	}
	const err = e as Error
	try {
		if (err instanceof mods.LqSyntaxError) {
			const withClause = err as Error & { clauseIndex?: number; fragment?: string }
			return {
				message: err.message,
				clauseIndex: withClause.clauseIndex,
				fragment: withClause.fragment,
			}
		}
	} catch {
		// cross-realm instanceof — fall through to message
	}
	if (err?.name === 'LqSyntaxError') {
		const withClause = err as Error & { clauseIndex?: number; fragment?: string }
		return {
			message: err.message,
			clauseIndex: withClause.clauseIndex,
			fragment: withClause.fragment,
		}
	}
	return { message: err?.message ?? String(e) }
}

function describeIdbPlan(
	mods: PlaygroundModules,
	body: string,
	js: string,
	rowsScope: Record<string, unknown>
): string | null {
	// Pure analysis (no IndexedDB needed): extract the `.where(...)` argument
	// sources from the emitted chain, eval each in the playground scope (same
	// trust level as the Rows tab — the visitor's own browser), parse with
	// `parsePredicate`, and run the real `extractKeyRange`/`describePlan`.
	// Stand-in schema: keyPath `id`, index on `department`.
	const outer = findWhereArgs(js)
	if (outer.length === 0) {
		try {
			const parsed = mods.parseLqBody(body, 0)
			if (!parsed.clauses.some((c) => c.kind === 'where'))
				return (
					'Full store scan — no `where` clause, so there is no predicate to push into a key range.\n' +
					'IndexedDB still avoids materializing more than needed: ordering / paging apply on the cursor.'
				)
		} catch {
			return null
		}
		return 'Full store scan — the `where` clause is not statically analyzable.'
	}
	const names = Object.keys(rowsScope)
	const values = names.map((k) => rowsScope[k])
	const preds: unknown[] = []
	for (const src of outer) {
		const trimmed = src.trim()
		if (/^(true|1)$/.test(trimmed)) continue
		let fn: unknown
		try {
			fn = new Function(...names, `return (${trimmed});`)(...values)
		} catch (e) {
			return `where ${trimmed} — ${(e as Error).message}, residual filter`
		}
		if (typeof fn !== 'function') return `where ${trimmed} — not a function, residual filter`
		try {
			preds.push(mods.parsePredicate(fn as (entry: never) => boolean))
		} catch (e) {
			return `where ${trimmed} — ${(e as Error).message}, residual filter`
		}
	}
	if (preds.length === 0) {
		try {
			const parsed = mods.parseLqBody(body, 0)
			if (!parsed.clauses.some((c) => c.kind === 'where'))
				return (
					'Full store scan — no `where` clause, so there is no predicate to push into a key range.\n' +
					'IndexedDB still avoids materializing more than needed: ordering / paging apply on the cursor.'
				)
		} catch {
			// fall through to generic miss below
		}
		return 'Full store scan — the `where` predicate is trivially true.'
	}
	let plan: { field: string } | null = null
	try {
		plan = mods.extractKeyRange(preds, 'id', new Map([['department', 'department']])) as {
			field: string
		} | null
	} catch (e) {
		return `plan analysis failed: ${(e as Error).message}`
	}
	if (plan === null)
		return (
			'Full store scan + residual filter — no predicate targets an indexed field.\n' +
			'Playground schema: keyPath `id`, index on `department`. Try `where u.id == 2` for a key hit.'
		)
	const described = mods.describePlan(plan)
	return `Key-range scan: ${described} · field "${plan.field}" (keyPath \`id\`, index \`department\`)`
}

/** Top-level `.where(...)` argument spans in chain order (paren-balanced). */
function findWhereArgs(js: string): string[] {
	const out: string[] = []
	const needle = '.where'
	let from = 0
	while (true) {
		const at = js.indexOf(needle, from)
		if (at === -1) return out
		let i = at + needle.length
		while (i < js.length && /\s/.test(js[i])) i++
		if (js[i] !== '(') {
			from = i
			continue
		}
		let depth = 0
		let inStr: string | null = null
		let start = -1
		for (let j = i; j < js.length; j++) {
			const ch = js[j]
			if (inStr) {
				if (ch === '\\') {
					j++
					continue
				}
				if (ch === inStr) inStr = null
				continue
			}
			if (ch === '"' || ch === "'" || ch === '`') {
				inStr = ch
				continue
			}
			if (ch === '(') {
				if (depth === 0) start = j + 1
				depth++
			} else if (ch === ')') {
				depth--
				if (depth === 0 && start !== -1) {
					out.push(js.slice(start, j))
					from = j + 1
					break
				}
			}
		}
		if (from <= at) break
	}
	return out
}

/**
 * Display form of the emitted chain for the JS tab/pane.
 *
 * `compileBody` emits `((__base) => guard)(baseExpr).where(...).select(...)` so
 * the same code runs against Queryables and raw iterables. For display that
 * guard is ~200 chars of plumbing noise burying the actual query, so strip it
 * and show the fluent chain readers recognize: `from(users).where(...).select(...)`.
 * Evaluation always uses the raw chain — this is presentation only.
 */
function displayChain(js: string): string {
	const guardHead =
		"((__base) => ((__base !== null && typeof __base === 'object' && typeof __base.where === 'function' && typeof __base.select === 'function') ? __base : from(__base))"
	const headVariants = [guardHead, guardHead.replaceAll("'", '"')]
	for (const head of headVariants) {
		if (!js.startsWith(head)) continue
		// Shape is `HEAD.op(...).op(...))(base)`: the whole chain is the IIFE
		// body applied to the source. Split trailing `)(base)` off the end,
		// lift the source into the `from(...)` head the docs teach.
		const rest = js.slice(head.length)
		const split = splitTrailingCall(rest)
		if (!split) return rest
		return `from(${split.arg})${split.ops}`
	}
	return js
}

/** Split `OPS...)(arg)` into ops + arg; null when the shape doesn't match. */
function splitTrailingCall(rest: string): { ops: string; arg: string } | null {
	const trimmed = rest.trimEnd()
	if (!trimmed.endsWith(')')) return null
	// Walk backwards from the final `)` to its matching `(` (string-aware);
	// the char before it must be `)` for the `)(arg)` IIFE-call shape.
	let depth = 0
	let inStr: string | null = null
	for (let i = trimmed.length - 1; i >= 0; i--) {
		const ch = trimmed[i]
		if (inStr) {
			if (ch === inStr) {
				// Count preceding backslashes: escaped quote doesn't close.
				let bs = 0
				let j = i - 1
				while (j >= 0 && trimmed[j] === '\\') {
					bs++
					j--
				}
				if (bs % 2 === 0) inStr = null
			}
			continue
		}
		if (ch === '"' || ch === "'" || ch === '`') inStr = ch
		else if (ch === ')') depth++
		else if (ch === '(') {
			depth--
			if (depth === 0) {
				if (i === 0 || trimmed[i - 1] !== ')') return null
				return { ops: trimmed.slice(0, i - 1), arg: trimmed.slice(i + 1, -1) }
			}
		}
	}
	return null
}

/** Run the lq → JS+SQL+Rows+plan pipeline. */
export async function runLq(
	mods: PlaygroundModules,
	body: string,
	scope: Record<string, unknown> = {},
	printWidth = 80
): Promise<PlaygroundResult> {
	let js: string | null = null
	try {
		js = mods.compileBody(body)
	} catch (e) {
		throw normalizeError(mods, e)
	}
	if (js === null) {
		throw {
			message: 'This shape is not statically analyzable — try a filter/project/join/group query.',
		}
	}
	// `${name}` placeholders resolve via eval scope: SQL scope binds knex
	// tables (display only), rows scope binds mem queryables over sampleRows.
	const stubKnex = mods.createStubKnex() as unknown
	const knexStore = new mods.KnexStore(stubKnex)
	const sqlScope: Record<string, unknown> = { ...scope }
	const rowsScope: Record<string, unknown> = { ...scope }
	for (const [name, rows] of Object.entries(mods.sampleRows)) {
		if (!(name in sqlScope)) sqlScope[name] = knexStore.from(name)
		if (!(name in rowsScope)) rowsScope[name] = rows // raw arrays: mem join takes IterableRoot inners
	}
	const sqlNames = Object.keys(sqlScope)
	const sqlValues = sqlNames.map((k) => sqlScope[k])
	const rowsNames = Object.keys(rowsScope)
	const rowsValues = rowsNames.map((k) => rowsScope[k])
	const dummyTable = () => {
		throw { message: 'Unknown source — use ${users} or ${departments}.' }
	}
	const playgroundFrom = makePlaygroundFrom(mods)
	const sqlQueryable = evalChain(js, dummyTable, playgroundFrom, sqlNames, sqlValues)
	const rowsQueryable = evalChain(js, dummyTable, playgroundFrom, rowsNames, rowsValues)
	let sql = ''
	let bindings: unknown[] = []
	try {
		const built = (
			sqlQueryable as unknown as { toSQL: () => { sql: string; bindings: unknown[] } }
		).toSQL()
		sql = built.sql
		bindings = built.bindings
	} catch (e) {
		throw normalizeError(mods, e)
	}
	let rows: unknown[] = []
	try {
		rows = await (rowsQueryable as unknown as { toArray: () => Promise<unknown[]> }).toArray()
	} catch (e) {
		throw normalizeError(mods, e)
	}
	let plan: string | null = null
	try {
		plan = describeIdbPlan(mods, body, js, rowsScope)
	} catch {
		plan = null
	}
	const pretty = await mods.formatJs(displayChain(js), printWidth).catch(() => js)
	const prettySql = await mods.formatSql(sql, printWidth).catch(() => sql)
	return { js: pretty, sql: prettySql, bindings, rows, plan, error: null }
}

/** Run a raw JS chain (`JS → SQL` button) through both scopes. */
export async function runJs(
	mods: PlaygroundModules,
	js: string,
	scope: Record<string, unknown> = {},
	printWidth = 80
): Promise<PlaygroundResult> {
	// Same dual scope as runLq: `users`/`departments` names resolve to knex
	// tables for SQL and mem queryables for rows.
	const stubKnex = mods.createStubKnex() as unknown
	const knexStore = new mods.KnexStore(stubKnex)
	const sqlScope: Record<string, unknown> = { ...scope }
	const rowsScope: Record<string, unknown> = { ...scope }
	for (const [name, rows] of Object.entries(mods.sampleRows)) {
		if (!(name in sqlScope)) sqlScope[name] = knexStore.from(name)
		if (!(name in rowsScope)) rowsScope[name] = rows // raw arrays: mem join takes IterableRoot inners
	}
	const sqlNames = Object.keys(sqlScope)
	const sqlValues = sqlNames.map((k) => sqlScope[k])
	const rowsNames = Object.keys(rowsScope)
	const rowsValues = rowsNames.map((k) => rowsScope[k])
	const dummyTable = () => {
		throw { message: 'Unknown source — use ${users} or ${departments}.' }
	}
	const playgroundFrom = makePlaygroundFrom(mods)
	const sqlQueryable = evalChain(js, dummyTable, playgroundFrom, sqlNames, sqlValues)
	const rowsQueryable = evalChain(js, dummyTable, playgroundFrom, rowsNames, rowsValues)
	let sql = ''
	let bindings: unknown[] = []
	try {
		const built = (
			sqlQueryable as unknown as { toSQL: () => { sql: string; bindings: unknown[] } }
		).toSQL()
		sql = built.sql
		bindings = built.bindings
	} catch (e) {
		throw normalizeError(mods, e)
	}
	let rows: unknown[] = []
	try {
		rows = await (rowsQueryable as unknown as { toArray: () => Promise<unknown[]> }).toArray()
	} catch (e) {
		throw normalizeError(mods, e)
	}
	// User JS is already clean — format as-is.
	const pretty = await mods.formatJs(js, printWidth).catch(() => js)
	const prettySql = await mods.formatSql(sql, printWidth).catch(() => sql)
	return { js: pretty, sql: prettySql, bindings, rows, plan: null, error: null }
}
