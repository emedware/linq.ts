// In-memory fake PostgREST server for unit tests.
//
// Implements the slice of the PostgREST HTTP contract the provider uses:
// column filters (eq/neq/lt/gt/lte/gte/is), or=(...) logic, select/order,
// limit/offset/Range, Prefer: count=exact with Content-Range, and 416 for
// out-of-range offsets. `serverCap` simulates a server-side row cap smaller
// than the requested limit. `omitRange` simulates CORS hiding Content-Range.

export interface RecordedRequest {
	url: string
	method: string
	headers: Record<string, string>
	params: URLSearchParams
}

export interface FakeResult {
	status: number
	headers: Record<string, string>
	body: string
}

function unescapeLiteral(raw: string): string {
	// Mirrors pinned PostgREST v13 (live-verified): inside a logic fragment,
	// a double-quoted value has \\ and \" unescaped to \ and ". In plain
	// (non-logic) column filters the server passes values through verbatim
	// and a quoted value does NOT match — handled by `compare` callers,
	// which only unquote in logic context. See parseAtom's `logic` flag.
	if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
		return raw.slice(1, -1).replace(/\\(.)/g, '$1')
	}
	return raw
}

function parseAtom(raw: string, logic = false): string | number | boolean | null {
	const v = logic ? unescapeLiteral(raw.trim()) : raw.trim()
	if (v === 'null') return null
	if (v === 'true') return true
	if (v === 'false') return false
	const n = Number(v)
	return v !== '' && !Number.isNaN(n) && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v) ? n : v
}

function compare(fieldVal: unknown, op: string, raw: string, logic = false): boolean {
	if (op === 'is') return raw === 'null' ? fieldVal === null || fieldVal === undefined : false
	if (op === 'not.is') return raw === 'null' ? fieldVal !== null && fieldVal !== undefined : false
	if (op.startsWith('not.')) {
		// SQL three-valued logic: NOT over a NULL comparison is not true.
		if (fieldVal === null || fieldVal === undefined) return false
		return !compare(fieldVal, op.slice('not.'.length), raw, logic)
	}
	const want = parseAtom(raw, logic)
	if (fieldVal === null || fieldVal === undefined) return op === 'neq' ? want !== null : false
	switch (op) {
		case 'eq':
			return fieldVal === want
		case 'neq':
			return fieldVal !== want
		case 'lt':
			return (fieldVal as number) < (want as number)
		case 'gt':
			return (fieldVal as number) > (want as number)
		case 'lte':
			return (fieldVal as number) <= (want as number)
		case 'gte':
			return (fieldVal as number) >= (want as number)
		default:
			return false
	}
}

function splitTopLevel(s: string): string[] {
	const out: string[] = []
	let depth = 0
	let cur = ''
	let inQuote = false
	for (let i = 0; i < s.length; i++) {
		const c = s[i] as string
		if (inQuote) {
			cur += c
			// v13 escapes embedded quotes/backslashes inside a quoted token;
			// an escaped quote must not toggle the in-quote state.
			if (c === '\\' && i + 1 < s.length) {
				cur += s[i + 1]
				i++
			} else if (c === '"') inQuote = false
			continue
		}
		if (c === '"') {
			inQuote = true
			cur += c
		} else if (c === '(') {
			depth++
			cur += c
		} else if (c === ')') {
			depth--
			cur += c
		} else if (c === ',' && depth === 0) {
			out.push(cur)
			cur = ''
		} else cur += c
	}
	if (cur !== '') out.push(cur)
	return out
}

function evalLogic(row: Record<string, unknown>, frag: string): boolean {
	const t = frag.trim()
	if (t.startsWith('not.and(') && t.endsWith(')')) {
		return !splitTopLevel(t.slice(8, -1)).every((p) => evalLogic(row, p))
	}
	if (t.startsWith('not.or(') && t.endsWith(')')) {
		return !splitTopLevel(t.slice(7, -1)).some((p) => evalLogic(row, p))
	}
	if (t.startsWith('and(') && t.endsWith(')')) {
		return splitTopLevel(t.slice(4, -1)).every((p) => evalLogic(row, p))
	}
	if (t.startsWith('or(') && t.endsWith(')')) {
		return splitTopLevel(t.slice(3, -1)).some((p) => evalLogic(row, p))
	}
	const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?(eq|neq|lt|gt|lte|gte|is)\.([\s\S]+)$/.exec(t)
	if (!m) throw new Error(`fake: unparseable logic fragment '${t}'`)
	const op = m[2] ? `not.${m[3]}` : (m[3] as string)
	return compare(row[m[1] as string], op, m[4] as string, true)
}

export class FakePostgrest {
	readonly requests: RecordedRequest[] = []
	serverCap = Number.POSITIVE_INFINITY
	omitRange = false
	failStatus: number | null = null
	failBody = ''
	brokenJson = false
	constructor(private readonly tables: Record<string, Record<string, unknown>[]>) {}

	get fetch() {
		return async (
			url: string,
			init: { method: string; headers: Record<string, string>; signal?: AbortSignal }
		): Promise<{
			status: number
			ok: boolean
			headers: { get(n: string): string | null }
			text(): Promise<string>
		}> => {
			const u = new URL(url)
			this.requests.push({
				url,
				method: init.method,
				headers: { ...init.headers },
				params: u.searchParams,
			})
			if (init.signal?.aborted) {
				throw new Error('The operation was aborted.', { cause: init.signal.reason })
			}
			const result = this.handle(u, init.headers)
			return {
				status: result.status,
				ok: result.status >= 200 && result.status < 300,
				headers: {
					get: (n: string) => {
						const key = Object.keys(result.headers).find((k) => k.toLowerCase() === n.toLowerCase())
						return key === undefined ? null : (result.headers[key] as string)
					},
				},
				text: async () => result.body,
			}
		}
	}

	private handle(u: URL, headers: Record<string, string>): FakeResult {
		if (this.failStatus !== null) {
			return { status: this.failStatus, headers: {}, body: this.failBody }
		}
		const resource = decodeURIComponent(u.pathname.split('/').pop() ?? '')
		const all = this.tables[resource]
		if (!all) {
			return {
				status: 404,
				headers: {},
				body: JSON.stringify({
					code: 'PGRST205',
					message: `Could not find the table '${resource}'`,
				}),
			}
		}
		let rows = [...all]
		for (const [key, value] of u.searchParams.entries()) {
			if (['select', 'order', 'limit', 'offset'].includes(key)) continue
			if (key === 'or' || key === 'and' || key === 'not.or' || key === 'not.and') {
				const frag =
					key === 'or' || key === 'and'
						? `${key}${value.startsWith('(') ? value : `(${value})`}`
						: `${key}${value.startsWith('(') ? value : `(${value})`}`
				rows = rows.filter((r) => evalLogic(r, frag))
				continue
			}
			const m = /^(not\.)?(eq|neq|lt|gt|lte|gte|is)\.([\s\S]+)$/.exec(value)
			if (!m) throw new Error(`fake: unparseable filter ${key}=${value}`)
			const op = m[1] ? `not.${m[2]}` : (m[2] as string)
			rows = rows.filter((r) => compare(r[key], op, m[3] as string))
		}
		const order = u.searchParams.get('order')
		if (order) {
			const specs = order.split(',').map((s) => {
				const [field, dir] = s.split('.')
				return { field: field as string, desc: dir === 'desc' }
			})
			rows.sort((a, b) => {
				for (const { field, desc } of specs) {
					const av = a[field]
					const bv = b[field]
					let c = 0
					if (av === bv) c = 0
					else if (av === null || av === undefined) c = -1
					else if (bv === null || bv === undefined) c = 1
					else c = (av as number) < (bv as number) ? -1 : 1
					if (c !== 0) return desc ? -c : c
				}
				return 0
			})
		}
		const total = rows.length
		const offset = Number(u.searchParams.get('offset') ?? '0')
		const limitParam = u.searchParams.get('limit')
		let limit = limitParam === null ? total : Number(limitParam)
		const range = headers.Range ?? headers.range
		if (range && /^\d+-\d*$/.test(range)) {
			const [, end] = range.split('-')
			if (end !== '') limit = Number(end) - offset + 1
		}
		limit = Math.min(limit, this.serverCap)
		const exact = (headers.Prefer ?? '').includes('count=exact')
		if (offset >= total && total > 0) {
			return {
				status: 416,
				headers: this.omitRange ? {} : { 'Content-Range': `*/${total}` },
				body: JSON.stringify({ code: 'PGRST103', message: 'Requested range not satisfiable' }),
			}
		}
		const page = rows.slice(offset, offset + Math.max(limit, 0))
		const from = offset
		const to = offset + page.length - 1
		const hdrs: Record<string, string> = {}
		if (!this.omitRange) {
			hdrs['Content-Range'] =
				page.length === 0 ? `*/${exact ? total : '*'}` : `${from}-${to}/${exact ? total : '*'}`
		}
		const select = u.searchParams.get('select')
		let out: Record<string, unknown>[] = page
		if (select) {
			const fields = select.split(',').map((s) => {
				const i = s.indexOf(':')
				return i === -1 ? { alias: s, src: s } : { alias: s.slice(0, i), src: s.slice(i + 1) }
			})
			out = page.map((r) => {
				const o: Record<string, unknown> = {}
				for (const f of fields) o[f.alias] = r[f.src]
				return o
			})
		}
		return { status: 200, headers: hdrs, body: this.brokenJson ? 'not-json{' : JSON.stringify(out) }
	}
}
