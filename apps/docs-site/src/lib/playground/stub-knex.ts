/**
 * Browser-safe pg-dialect SQL formatter for the docs playground.
 *
 * Task 1 spike finding: importing the full `knex` package entry (even as a
 * dynamic import) fails `vite build` — `knex/knex.js` pulls node built-ins
 * (`__vite-browser-external`) that the swelte SSR-QJS pipeline cannot load.
 * `@linq.ts/knex` itself is type-only over `knex`, so its provider logic
 * tree-shakes clean — but there is no knex connection object in the browser.
 *
 * This stub implements exactly the `Knex.QueryBuilder` surface the provider
 * touches on the `toSQL()` path: chainable `select`/`whereRaw`/`joinRaw`/
 * `orderByRaw`/`groupBy*`/`limit`/`offset`/`distinct`/`clear`/`clearSelect`/
 * `clone`/`where`/`whereNot`/`from`/`as`/`union*`/`intersect`/`except`,
 * plus `raw` fragments and `toSQL()` with pg `$N` placeholders. Execution
 * methods (`then`/`stream`/`first`) throw — the playground never executes
 * SQL, it only displays it; rows come from the `mem` provider.
 *
 * Quoting follows pg: `"col"`, `"table"."col"` (knex `??` identifiers).
 */
export interface StubSql {
	sql: string
	bindings: unknown[]
}

export interface RawFragment {
	__raw: true
	text: string
	bindings: unknown[]
}

export interface SelectEntry {
	key: string | null
	text: string
	bindings: unknown[]
}

export function isStubRaw(v: unknown): v is RawFragment {
	return typeof v === 'object' && v !== null && (v as Record<string, unknown>).__raw === true
}

/** Format one identifier the way pg does: `"name"`, dots split segments. */
export function quoteIdent(name: string): string {
	return name
		.split('.')
		.map((part) => `"${part.replace(/"/g, '""')}"`)
		.join('.')
}

function splitSlots(text: string): ('ident' | 'value')[] {
	const slots: ('ident' | 'value')[] = []
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '?' && text[i + 1] === '?') {
			slots.push('ident')
			i++
		} else if (text[i] === '?') {
			slots.push('value')
		}
	}
	return slots
}

/**
 * Expand a `SqlExpr`-style raw fragment (`??` identifiers, `?` values) into
 * pg SQL with `$N` placeholders, appending value bindings in order.
 */
function expandRaw(
	text: string,
	bindings: unknown[],
	values: unknown[],
	nextParam: () => number
): string {
	const slots = splitSlots(text)
	let out = ''
	let bi = 0
	for (let j = 0; j < text.length; j++) {
		if (text[j] === '?' && text[j + 1] === '?') {
			slots.shift()
			const ident = bindings[bi++] as string
			out += quoteIdent(String(ident))
			j++
		} else if (text[j] === '?') {
			slots.shift()
			values.push(bindings[bi++])
			out += `$${nextParam()}`
		} else {
			out += text[j]
		}
	}
	return out
}

export interface StubClient {
	wrapIdentifier(name: string): string
	raw(text: string, bindings?: unknown[]): RawFragment
}

export class StubQueryBuilder {
	readonly client: StubClient
	private table: string
	private selects: SelectEntry[] | null = null
	private wheres: { text: string; bindings: unknown[] }[] = []
	private joins: { text: string; bindings: unknown[] }[] = []
	private groups: { text: string; bindings: unknown[] }[] = []
	private orders: { text: string; bindings: unknown[] }[] = []
	private limitCount: number | null = null
	private offsetCount: number | null = null
	private distinctFlag = false
	private fromSubquery: StubSql | null = null
	private fromAlias: string | null = null
	private setOps: { op: string; qb: StubQueryBuilder }[] = []

	constructor(table: string, client?: StubClient) {
		this.table = table
		this.client = client ?? {
			wrapIdentifier: (name: string) => quoteIdent(name),
			raw: (text: string, bindings: unknown[] = []) => ({ __raw: true, text, bindings }),
		}
	}

	raw(text: string, bindings?: unknown[]): RawFragment {
		return this.client.raw(text, bindings)
	}

	select(...args: unknown[]): this {
		const entries: SelectEntry[] = []
		for (const arg of args) {
			if (typeof arg === 'string') {
				if (arg === '*') entries.push({ key: null, text: '*', bindings: [] })
				else entries.push({ key: null, text: quoteIdent(arg), bindings: [] })
			} else if (isStubRaw(arg)) {
				entries.push({ key: null, text: arg.text, bindings: [...arg.bindings] })
			} else if (arg !== null && typeof arg === 'object' && !Array.isArray(arg)) {
				for (const [key, value] of Object.entries(arg as Record<string, unknown>)) {
					if (isStubRaw(value)) {
						entries.push({ key, text: value.text, bindings: [...value.bindings] })
					} else if (typeof value === 'string') {
						entries.push({ key, text: quoteIdent(value), bindings: [] })
					}
				}
			}
		}
		this.selects = entries
		return this
	}

	where(field: string, value: unknown): this
	where(fn: (b: StubQueryBuilder) => void): this
	where(arg1: unknown, arg2?: unknown): this {
		if (typeof arg1 === 'function') {
			const nested = new StubQueryBuilder(this.table, this.client)
			;(arg1 as (b: StubQueryBuilder) => void)(nested)
			const built = nested.buildWhereClause()
			if (built.text) this.wheres.push(built)
			return this
		}
		this.wheres.push({ text: '?? = ?', bindings: [arg1 as string, arg2] })
		return this
	}

	whereNot(fn: (b: StubQueryBuilder) => void): this {
		const nested = new StubQueryBuilder(this.table, this.client)
		fn(nested)
		const built = nested.buildWhereClause()
		if (built.text) {
			this.wheres.push({ text: `NOT (${built.text})`, bindings: built.bindings })
		}
		return this
	}

	whereIn(column: string, qb: StubQueryBuilder): this {
		const sub = qb.toSQL()
		this.wheres.push({ text: `?? in (${sub.sql})`, bindings: [column, ...sub.bindings] })
		return this
	}

	whereNotIn(column: string, qb: StubQueryBuilder): this {
		const sub = qb.toSQL()
		this.wheres.push({
			text: `?? not in (${sub.sql})`,
			bindings: [column, ...sub.bindings],
		})
		return this
	}

	whereRaw(text: string, bindings?: unknown[]): this {
		this.wheres.push({ text, bindings: [...(bindings ?? [])] })
		return this
	}

	joinRaw(text: string, bindings?: unknown[]): this {
		this.joins.push({ text, bindings: [...(bindings ?? [])] })
		return this
	}

	groupBy(column: string): this {
		this.groups.push({ text: '??', bindings: [column] })
		return this
	}

	groupByRaw(text: string, bindings?: unknown[]): this {
		this.groups.push({ text, bindings: [...(bindings ?? [])] })
		return this
	}

	orderBy(column: string, direction: 'asc' | 'desc' = 'asc'): this {
		this.orders.push({ text: `?? ${direction}`, bindings: [column] })
		return this
	}

	orderByRaw(text: string, bindings?: unknown[]): this {
		this.orders.push({ text, bindings: [...(bindings ?? [])] })
		return this
	}

	limit(n: number): this {
		this.limitCount = n
		return this
	}

	offset(n: number): this {
		this.offsetCount = n
		return this
	}

	distinct(): this {
		this.distinctFlag = true
		return this
	}

	clear(part: string): this {
		if (part === 'order') this.orders = []
		if (part === 'select') this.selects = null
		return this
	}

	clearSelect(): this {
		this.selects = null
		return this
	}

	from(sub: StubQueryBuilder | RawFragment | string): this {
		if (sub instanceof StubQueryBuilder) {
			this.fromSubquery = sub.toSQL()
			this.fromAlias = null
		} else if (isStubRaw(sub)) {
			const values: unknown[] = []
			let n = 0
			const expanded = expandRaw(sub.text, sub.bindings, values, () => ++n)
			this.fromSubquery = { sql: expanded, bindings: values }
		} else {
			this.table = sub
			this.fromSubquery = null
		}
		return this
	}

	as(alias: string): this {
		this.fromAlias = alias
		return this
	}

	union(qb: StubQueryBuilder): this {
		this.setOps.push({ op: 'union', qb })
		return this
	}

	unionAll(qb: StubQueryBuilder): this {
		this.setOps.push({ op: 'union all', qb })
		return this
	}

	intersect(qb: StubQueryBuilder): this {
		this.setOps.push({ op: 'intersect', qb })
		return this
	}

	except(qb: StubQueryBuilder): this {
		this.setOps.push({ op: 'except', qb })
		return this
	}

	clone(): StubQueryBuilder {
		const copy = new StubQueryBuilder(this.table, this.client)
		copy.selects = this.selects
			? this.selects.map((s) => ({ ...s, bindings: [...s.bindings] }))
			: null
		copy.wheres = this.wheres.map((w) => ({ ...w, bindings: [...w.bindings] }))
		copy.joins = this.joins.map((j) => ({ ...j, bindings: [...j.bindings] }))
		copy.groups = this.groups.map((g) => ({ ...g, bindings: [...g.bindings] }))
		copy.orders = this.orders.map((o) => ({ ...o, bindings: [...o.bindings] }))
		copy.limitCount = this.limitCount
		copy.offsetCount = this.offsetCount
		copy.distinctFlag = this.distinctFlag
		copy.fromSubquery = this.fromSubquery
			? { sql: this.fromSubquery.sql, bindings: [...this.fromSubquery.bindings] }
			: null
		copy.fromAlias = this.fromAlias
		copy.setOps = [...this.setOps]
		return copy
	}

	private buildWhereClause(): { text: string; bindings: unknown[] } {
		const bindings: unknown[] = []
		const parts = this.wheres.map((w) => {
			bindings.push(...w.bindings)
			return w.text
		})
		return { text: parts.join(' and '), bindings }
	}

	toSQL(): StubSql {
		const values: unknown[] = []
		let n = 0
		const nextParam = (): number => ++n
		const expand = (text: string, bindings: unknown[]): string =>
			expandRaw(text, bindings, values, nextParam)

		const selectPart =
			this.selects === null || this.selects.length === 0
				? '*'
				: this.selects
						.map((s) => {
							const body = expand(s.text, s.bindings)
							return s.key !== null ? `${body} as ${quoteIdent(s.key)}` : body
						})
						.join(', ')

		const fromPart = this.fromSubquery
			? `(${this.fromSubquery.sql})${this.fromAlias ? ` as ${quoteIdent(this.fromAlias)}` : ''}`
			: quoteIdent(this.table)
		if (this.fromSubquery) values.unshift(...this.fromSubquery.bindings)

		let sql = `select ${this.distinctFlag ? 'distinct ' : ''}${selectPart} from ${fromPart}`
		for (const j of this.joins) {
			sql += ` ${expand(j.text, j.bindings)}`
		}
		if (this.wheres.length > 0) {
			const parts = this.wheres.map((w) => expand(w.text, w.bindings))
			sql += ` where ${parts.join(' and ')}`
		}
		if (this.groups.length > 0) {
			sql += ` group by ${this.groups.map((g) => expand(g.text, g.bindings)).join(', ')}`
		}
		if (this.orders.length > 0) {
			sql += ` order by ${this.orders.map((o) => expand(o.text, o.bindings)).join(', ')}`
		}
		if (this.offsetCount !== null && this.offsetCount !== undefined) {
			sql += ' offset ?'
			values.push(this.offsetCount)
		}
		if (this.limitCount !== null && this.limitCount !== undefined) {
			if (this.limitCount === -1) {
				sql += ' limit -1'
			} else {
				sql += ' limit ?'
				values.push(this.limitCount)
			}
		}
		let out: StubSql = { sql, bindings: values }
		for (const { op, qb } of this.setOps) {
			const right = qb.toSQL()
			const rebased =
				out.bindings.length === 0
					? right.sql
					: right.sql.replace(
							/\$(\d+)/g,
							(_m: string, num: string) => `$${Number(num) + out.bindings.length}`
						)
			out = { sql: `${out.sql} ${op} ${rebased}`, bindings: [...out.bindings, ...right.bindings] }
		}
		return out
	}
}

/** Minimal `knex(table)` factory + `queryBuilder()` surface for `KnexStore`. */
export function createStubKnex(): {
	(table: string): StubQueryBuilder
	queryBuilder: () => StubQueryBuilder
	raw: (text: string, bindings?: unknown[]) => RawFragment
	client: { dialect: string; wrapIdentifier: (name: string) => string }
} {
	const factory = ((table: string) => new StubQueryBuilder(table)) as {
		(table: string): StubQueryBuilder
		queryBuilder: () => StubQueryBuilder
		raw: (text: string, bindings?: unknown[]) => RawFragment
		client: { dialect: string; wrapIdentifier: (name: string) => string }
	}
	factory.queryBuilder = () => new StubQueryBuilder('__stub')
	factory.raw = (text: string, bindings: unknown[] = []) => ({ __raw: true, text, bindings })
	factory.client = { dialect: 'pg', wrapIdentifier: (name: string) => quoteIdent(name) }
	return factory
}
