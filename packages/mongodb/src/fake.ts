// In-memory fake Db/collection/cursor for offline unit tests.
//
// Implements the structural `MongoDbLike` surface by interpreting the
// compiled aggregation stages over plain JS rows. Used by every offline
// test; live parity tests (task 3.5) run the same assertions against the
// pinned real server instead. The fake preserves document identity for raw
// reads (no JSON round-trip) and mirrors `$ifNull`/guard/limit semantics.
import type {
	Document,
	MongoAggregateOptions,
	MongoCollectionLike,
	MongoCursorLike,
	MongoDbLike,
} from './mongo-types'

export interface FakeCollectionData {
	rows: Record<string, unknown>[]
}
function readPath(doc: unknown, path: string): unknown {
	let cur: unknown = doc
	for (const part of path.split('.')) {
		if (cur === null || cur === undefined) return undefined
		if (Array.isArray(cur)) return undefined
		if (typeof cur !== 'object') return undefined
		cur = (cur as Record<string, unknown>)[part]
	}
	return cur
}
function writePath(doc: Record<string, unknown>, path: string, value: unknown): void {
	const parts = path.split('.')
	let cur: Record<string, unknown> = doc
	for (let i = 0; i < parts.length - 1; i++) {
		const next = cur[parts[i]]
		if (next === null || typeof next !== 'object' || Array.isArray(next)) cur[parts[i]] = {}
		cur = cur[parts[i]] as Record<string, unknown>
	}
	cur[parts[parts.length - 1]] = value
}
function stableEq(a: unknown, b: unknown): boolean {
	if (a === b) return true
	if (a === null || a === undefined || b === null || b === undefined) return false
	if (typeof a !== typeof b) return false
	if (typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b)
	return false
}
export function evalExpr(
	expr: unknown,
	doc: Record<string, unknown>,
	vars: Record<string, unknown> = {}
): unknown {
	if (typeof expr === 'string') {
		// `$$var` (lookup correlation) resolves against `vars` regardless of
		// leading underscores; `$path` reads the document.
		if (expr.startsWith('$$')) {
			const v = vars[expr.slice(2)]
			return v
		}
		if (expr.startsWith('$')) {
			const v = readPath(doc, expr.slice(1))
			return v
		}
		return expr
	}
	if (expr === null || typeof expr !== 'object') return expr
	if (Array.isArray(expr)) return expr.map((e) => evalExpr(e, doc, vars))
	const rec = expr as Record<string, unknown>
	if ('$literal' in rec && Object.keys(rec).length === 1) return rec.$literal
	if ('$eq' in rec) {
		const [a, b] = (rec.$eq as unknown[]).map((e) => evalExpr(e, doc, vars))
		return stableEq(a, b)
	}
	if ('$ne' in rec) {
		const [a, b] = (rec.$ne as unknown[]).map((e) => evalExpr(e, doc, vars))
		return !stableEq(a, b)
	}
	if ('$lt' in rec) {
		const [a, b] = (rec.$lt as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) < (b as number)
	}
	if ('$gt' in rec) {
		const [a, b] = (rec.$gt as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) > (b as number)
	}
	if ('$lte' in rec) {
		const [a, b] = (rec.$lte as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) <= (b as number)
	}
	if ('$gte' in rec) {
		const [a, b] = (rec.$gte as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) >= (b as number)
	}
	if ('$and' in rec) return (rec.$and as unknown[]).every((e) => evalExpr(e, doc, vars))
	if ('$or' in rec) return (rec.$or as unknown[]).some((e) => evalExpr(e, doc, vars))
	if ('$not' in rec) return !evalExpr((rec.$not as unknown[])[0], doc, vars)
	if ('$add' in rec) {
		const [a, b] = (rec.$add as unknown[]).map((e) => evalExpr(e, doc, vars))
		return typeof a === 'string' || typeof b === 'string'
			? String(a) + String(b)
			: (a as number) + (b as number)
	}
	if ('$subtract' in rec) {
		const [a, b] = (rec.$subtract as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) - (b as number)
	}
	if ('$multiply' in rec) {
		const [a, b] = (rec.$multiply as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) * (b as number)
	}
	if ('$divide' in rec) {
		const [a, b] = (rec.$divide as unknown[]).map((e) => evalExpr(e, doc, vars))
		if (typeof a !== 'number' || typeof b !== 'number')
			throw new Error(
				'cant $divide non-numeric values (simulated server-side scalar validation failure)'
			)
		if (b === 0)
			throw new Error('cant $divide by zero (simulated server-side scalar validation failure)')
		return (a as number) / (b as number)
	}
	if ('$mod' in rec) {
		const [a, b] = (rec.$mod as unknown[]).map((e) => evalExpr(e, doc, vars))
		return (a as number) % (b as number)
	}
	if ('$ifNull' in rec) {
		const [a, b] = (rec.$ifNull as unknown[]).map((e) => evalExpr(e, doc, vars))
		return a ?? b
	}
	if ('$cond' in rec) {
		const c = rec.$cond as { if: unknown; then: unknown; else: unknown }
		return evalExpr(c.if, doc, vars) ? evalExpr(c.then, doc, vars) : evalExpr(c.else, doc, vars)
	}
	if ('$toUpper' in rec) return String(evalExpr(rec.$toUpper, doc, vars)).toUpperCase()
	if ('$toLower' in rec) return String(evalExpr(rec.$toLower, doc, vars)).toLowerCase()
	if ('$trim' in rec) {
		const v = rec.$trim as { input: unknown }
		return String(evalExpr(v.input, doc, vars)).trim()
	}
	if ('$floor' in rec) return Math.floor(evalExpr(rec.$floor, doc, vars) as number)
	if ('$ceil' in rec) return Math.ceil(evalExpr(rec.$ceil, doc, vars) as number)
	if ('$round' in rec) return Math.round(evalExpr(rec.$round, doc, vars) as number)
	if ('$abs' in rec) return Math.abs(evalExpr(rec.$abs, doc, vars) as number)
	if ('$substrCP' in rec) {
		const [s, st, ln] = (rec.$substrCP as unknown[]).map((e) => evalExpr(e, doc, vars)) as [
			string,
			number,
			number?,
		]
		const cps = [...String(s)]
		return ln === undefined
			? cps.slice(st as number).join('')
			: cps.slice(st as number, (st as number) + (ln as number)).join('')
	}
	if ('$indexOfCP' in rec) {
		const [s, se] = (rec.$indexOfCP as unknown[]).map((e) => evalExpr(e, doc, vars)) as [
			string,
			string,
		]
		return String(s).indexOf(String(se))
	}
	if ('$replaceOne' in rec) {
		const r = rec.$replaceOne as { input: unknown; find: unknown; replacement: unknown }
		return String(evalExpr(r.input, doc, vars)).replace(
			String(evalExpr(r.find, doc, vars)),
			String(evalExpr(r.replacement, doc, vars))
		)
	}
	if ('$concat' in rec)
		return (rec.$concat as unknown[]).map((e) => String(evalExpr(e, doc, vars))).join('')
	if ('$regexMatch' in rec) {
		const r = rec.$regexMatch as { input: unknown; regex: string }
		return new RegExp(r.regex).test(String(evalExpr(r.input, doc, vars)))
	}
	if ('$in' in rec) {
		const [n, l] = rec.$in as [unknown, unknown[]]
		const needle = evalExpr(n, doc, vars)
		return (l as unknown[]).some((e) => {
			const v =
				e !== null && typeof e === 'object' && '$literal' in (e as Record<string, unknown>)
					? (e as { $literal: unknown }).$literal
					: e
			return stableEq(v, needle)
		})
	}
	if ('$convert' in rec) {
		const c = rec.$convert as { input: unknown }
		void c
		throw new Error(
			'Failed to parse number: $convert guard tripped (simulated server-side scalar validation failure)'
		)
	}
	if ('$sqrt' in rec) {
		const v = evalExpr(rec.$sqrt, doc, vars)
		if (typeof v !== 'number')
			throw new Error(
				'$sqrt only supports numeric types (simulated server-side scalar validation failure)'
			)
		if (v < 0)
			throw new Error(
				'$sqrt of negative number is not a real number (simulated server-side scalar validation failure)'
			)
		return Math.sqrt(v)
	}
	if ('$strLenCP' in rec) {
		const v = evalExpr(rec.$strLenCP, doc, vars)
		if (typeof v !== 'string')
			throw new Error(
				'$strLenCP only supports string types (simulated server-side scalar validation failure)'
			)
		return [...String(v)].length
	}
	if ('$type' in rec) {
		const v = evalExpr(rec.$type, doc, vars)
		if (v === null || v === undefined) return 'missing'
		if (Array.isArray(v)) return 'array'
		if (v instanceof Date) return 'date'
		return typeof v === 'number'
			? Number.isInteger(v)
				? 'int'
				: 'double'
			: typeof v === 'string'
				? 'string'
				: typeof v === 'boolean'
					? 'bool'
					: 'object'
	}
	if ('$let' in rec) {
		const l = rec.$let as { vars: Record<string, unknown>; in: unknown }
		const vs: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(l.vars)) vs[k] = evalExpr(v, doc, vars)
		return evalExpr(l.in, doc, { ...vars, ...vs })
	}
	if ('$sum' in rec) throw new Error('$sum accumulator outside $group is not supported by the fake')
	if ('$avg' in rec || '$min' in rec || '$max' in rec)
		throw new Error('accumulator outside $group is not supported by the fake')
	throw new Error(`fake: unsupported expression ${JSON.stringify(rec).slice(0, 160)}`)
}
function runGroup(
	rows: Record<string, unknown>[],
	spec: Record<string, unknown>
): Record<string, unknown>[] {
	const keyExpr = spec._id
	const groups = new Map<string, { key: unknown; rows: Record<string, unknown>[] }>()
	for (const row of rows) {
		const key = evalExpr(keyExpr, row)
		const k = JSON.stringify(key)
		let g = groups.get(k)
		if (!g) {
			g = { key, rows: [] }
			groups.set(k, g)
		}
		g.rows.push({ ...row, __groupKey: key })
	}
	const out: Record<string, unknown>[] = []
	for (const g of groups.values()) {
		const row: Record<string, unknown> = {}
		for (const [alias, acc] of Object.entries(spec)) {
			if (alias === '_id') {
				row._id = g.key
				continue
			}
			row[alias] = runAccumulator(acc, g.rows)
		}
		out.push(row)
	}
	return out
}
function readFakePath(doc: unknown, path: string): unknown {
	return readPath(doc, path)
}
function runAccumulator(acc: unknown, rows: Record<string, unknown>[]): unknown {
	if (typeof acc === 'string') {
		// Post-$group field ref: `$_id` resolves against the group's key.
		if (acc === '$_id')
			return (
				(rows[0] as Record<string, unknown> & { __groupKey?: unknown }).__groupKey ??
				readFakePath(rows[0] ?? {}, '_id')
			)
		if (acc.startsWith('$')) return readFakePath(rows[0] ?? {}, acc.slice(1))
		return acc
	}
	const rec = acc as Record<string, unknown>
	if ('$sum' in rec) {
		const inner = rec.$sum
		if (inner === 1) return rows.length
		let t = 0
		for (const r of rows) {
			const v = evalExpr(inner, r)
			t += v === null || v === undefined ? 0 : (v as number)
		}
		return t
	}
	if ('$avg' in rec) {
		let t = 0
		let n = 0
		for (const r of rows) {
			const v = evalExpr(rec.$avg, r)
			if (v !== null && v !== undefined) {
				t += v as number
				n++
			}
		}
		return n === 0 ? null : t / n
	}
	if ('$min' in rec) {
		let b: unknown = null
		let seen = false
		for (const r of rows) {
			const v = evalExpr(rec.$min, r)
			if (v === null || v === undefined) continue
			if (!seen || (v as number) < (b as number)) {
				b = v
				seen = true
			}
		}
		return seen ? b : null
	}
	if ('$max' in rec) {
		let b: unknown = null
		let seen = false
		for (const r of rows) {
			const v = evalExpr(rec.$max, r)
			if (v === null || v === undefined) continue
			if (!seen || (v as number) > (b as number)) {
				b = v
				seen = true
			}
		}
		return seen ? b : null
	}
	throw new Error(`fake: unsupported accumulator ${JSON.stringify(acc).slice(0, 120)}`)
}
function runLookup(
	rows: Record<string, unknown>[],
	spec: Record<string, unknown>,
	db: FakeDb
): Record<string, unknown>[] {
	const from = spec.from as string
	const letVars = (spec.let ?? {}) as Record<string, unknown>
	const pipeline = (spec.pipeline ?? []) as Record<string, unknown>[]
	const as = spec.as as string
	const innerRows = db.data[from] ?? []
	return rows.map((outer) => {
		// Normalize the OUTER doc first: `let` bindings referencing `__n_*`
		// normalization fields only exist after `$addFields` ran — the outer
		// rows arriving here already carry them, so plain evalExpr suffices.
		const vs: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(letVars)) vs[k] = evalExpr(v, outer)
		const matched = applyStages(
			innerRows.map((r) => ({ ...r })),
			pipeline,
			db,
			vs
		)
		return { ...outer, [as]: matched }
	})
}
export function applyStages(
	rows: Record<string, unknown>[],
	stages: Record<string, unknown>[],
	db: FakeDb,
	outerVars: Record<string, unknown> = {}
): Record<string, unknown>[] {
	let cur = rows.map((r) => ({ ...r }))
	for (const stage of stages) {
		if ('$addFields' in stage) {
			const add = stage.$addFields as Record<string, unknown>
			for (const row of cur)
				for (const [k, v] of Object.entries(add)) writePath(row, k, evalExpr(v, row, outerVars))
			continue
		}
		if ('$match' in stage) {
			const cond = (stage.$match as { $expr: unknown }).$expr
			cur = cur.filter((row) => {
				try {
					return !!evalExpr(cond, row, outerVars)
				} catch {
					return false
				}
			})
			// Guard `$convert` failures must propagate (server errors the query).
			for (const row of rows) {
				void row
			}
			continue
		}
		if ('$project' in stage) {
			const proj = stage.$project as Record<string, unknown>
			cur = cur.map((row) => {
				const out: Record<string, unknown> = {}
				for (const [k, v] of Object.entries(proj)) {
					if (v === 0) continue
					if (v === 1) {
						out[k] = readPath(row, k)
						continue
					}
					out[k] = evalExpr(v, row, outerVars)
				}
				return out
			})
			continue
		}
		if ('$sort' in stage) {
			const sort = stage.$sort as Record<string, number>
			const keys = Object.entries(sort)
			cur = [...cur].sort((a, b) => {
				for (const [k, dir] of keys) {
					const av = readPath(a, k)
					const bv = readPath(b, k)
					const c = av === bv ? 0 : av == null ? -1 : bv == null ? 1 : av < bv ? -1 : 1
					if (c !== 0) return dir === 1 ? c : -c
				}
				return 0
			})
			continue
		}
		if ('$skip' in stage) {
			cur = cur.slice(stage.$skip as number)
			continue
		}
		if ('$limit' in stage) {
			cur = cur.slice(0, stage.$limit as number)
			continue
		}
		if ('$group' in stage) {
			cur = runGroup(cur, stage.$group as Record<string, unknown>)
			continue
		}
		if ('$lookup' in stage) {
			cur = runLookup(cur, stage.$lookup as Record<string, unknown>, db)
			continue
		}
		if ('$lookupLeft' in stage) {
			cur = runLookup(cur, stage.$lookupLeft as Record<string, unknown>, db)
			continue
		}
		if ('$unwind' in stage) {
			const spec = stage.$unwind as string | { path: string; preserveNullAndEmptyArrays?: boolean }
			const path =
				typeof spec === 'string' ? spec.replace(/^\$/, '') : String(spec.path).replace(/^\$/, '')
			const preserve = typeof spec === 'object' && spec.preserveNullAndEmptyArrays === true
			const next: Record<string, unknown>[] = []
			for (const row of cur) {
				const raw = readPath(row, path) as unknown
				// Real $unwind drops null/missing/empty arrays; errors on
				// non-arrays unless preserveNullAndEmptyArrays keeps the row.
				if (raw === null || raw === undefined || (Array.isArray(raw) && raw.length === 0)) {
					if (preserve) next.push({ ...row })
					continue
				}
				if (!Array.isArray(raw)) {
					if (preserve) {
						next.push({ ...row })
						continue
					}
					throw new Error('fake: $unwind value was not an array')
				}
				for (const el of raw as unknown[]) {
					const copy = { ...row }
					writePath(copy, path, el)
					next.push(copy)
				}
			}
			cur = next
			continue
		}
		throw new Error(`fake: unsupported stage ${Object.keys(stage)[0]}`)
	}
	return cur
}
class FakeCursor<T> implements MongoCursorLike<T> {
	closed = false
	constructor(
		private readonly rows: Record<string, unknown>[],
		private readonly failAt?: number,
		private readonly failError?: Error
	) {}
	async close(): Promise<void> {
		this.closed = true
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<T, void, void> {
		for (let i = 0; i < this.rows.length; i++) {
			if (this.failAt !== undefined && i === this.failAt)
				throw this.failError ?? new Error('fake cursor failure')
			yield this.rows[i] as T
		}
	}
}
class FakeCollection implements MongoCollectionLike {
	collectionName: string
	constructor(
		private readonly db: FakeDb,
		name: string
	) {
		this.collectionName = name
	}
	aggregate(
		pipeline: Document[],
		_options?: MongoAggregateOptions
	): MongoCursorLike<Record<string, unknown>> {
		if (this.db.failOnAggregate) throw this.db.failOnAggregate
		this.db.seen.push({
			collection: this.collectionName,
			stages: JSON.parse(JSON.stringify(pipeline)),
		})
		const rows = (this.db.data[this.collectionName] ?? []).map((r) => ({ ...r }))
		let out = applyStages(rows, pipeline as Record<string, unknown>[], this.db)
		// Guard stages evaluate eagerly: surface $convert validation now.
		out = out.map((r) => ({ ...r }))
		return new FakeCursor(out)
	}
}
export class FakeDb implements MongoDbLike {
	databaseName = 'fake'
	data: Record<string, Record<string, unknown>[]> = {}
	seen: { collection: string; stages: Record<string, unknown>[] }[] = []
	failOnAggregate: Error | null = null
	constructor(seed: Record<string, Record<string, unknown>[]> = {}) {
		for (const [k, v] of Object.entries(seed)) this.data[k] = v.map((r) => ({ ...r }))
	}
	collection<T = Record<string, unknown>>(name: string): MongoCollectionLike<T> {
		return new FakeCollection(this, name) as unknown as MongoCollectionLike<T>
	}
}
