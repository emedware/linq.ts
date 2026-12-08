/**
 * Sample dataset for the playground: mirrors the knex parity-fixture rows
 * (insertion order) so the Rows tab agrees with every other docs page using
 * the same fixture.
 */
export interface PlaygroundUser {
	id: number
	name: string
	age: number
	department: string
}

export interface PlaygroundDepartment {
	id: number
	name: string
}

export const sampleRows: Record<string, Record<string, unknown>[]> = {
	users: [
		{ id: 1, name: 'Alice', age: 25, department: 'HR' },
		{ id: 2, name: 'Bob', age: 30, department: 'IT' },
		{ id: 3, name: 'Charlie', age: 35, department: 'HR' },
		{ id: 4, name: 'David', age: 28, department: 'IT' },
	],
	departments: [
		{ id: 1, name: 'HR' },
		{ id: 2, name: 'IT' },
		{ id: 3, name: 'Finance' },
	],
}

export interface SampleQuery {
	label: string
	lq: string
}

export const sampleQueries: SampleQuery[] = [
	{
		label: 'Filter + project',
		lq: 'from u in ${users}\nwhere u.age > 26\nselect u.name',
	},
	{
		label: 'Key lookup',
		lq: 'from u in ${users}\nwhere u.id == 2\nselect u',
	},
	{
		label: 'Join',
		lq: 'from u in ${users}\njoin d in ${departments} on u.department equals d.name\nselect { user: u.name, dept: d.name }',
	},
	{
		label: 'Group + aggregate',
		lq: 'from u in ${users}\ngroup u by u.department into g\nselect { dept: g.key, count: g.count() }',
	},
	{
		label: 'Order',
		lq: 'from u in ${users}\norderby u.age descending\nselect u.name',
	},
]

/**
 * Rewrite bare identifiers in `from`/`join … in <src>` positions to
 * `table("src")` markers. `from` splits via the public `splitFromFragment`
 * helper from `@linq.ts/lq/plugin`; `join` splits via a local top-level
 * `in` scan (the parser's `splitJoinFragment` is not a public export).
 */
export function rewriteSources(
	body: string,
	splitFrom: (fragment: string) => { rangeVar: string; source: string } | null
): string {
	// Split the body into clause lines, tracking the clause keyword from the
	// head word of each line (lq clauses are line-oriented here).
	const lines = body.split('\n')
	const out: string[] = []
	for (const line of lines) {
		const trimmed = line.trim()
		const head = trimmed.split(/\s+/, 1)[0]?.toLowerCase() ?? ''
		if (head === 'from') {
			const fragment = trimmed.slice('from'.length).trim()
			const parts = splitFrom(fragment)
			if (parts && isBareIdent(parts.source)) {
				out.push(line.replace(parts.source, `table("${parts.source}")`))
				continue
			}
			out.push(line)
			continue
		}
		if (head === 'join') {
			const fragment = trimmed.slice('join'.length).trim()
			const src = splitJoinSource(fragment)
			if (src && isBareIdent(src)) {
				out.push(line.replace(src, `table("${src}")`))
				continue
			}
			out.push(line)
			continue
		}
		out.push(line)
	}
	return out.join('\n')
}

function isBareIdent(src: string): boolean {
	const t = src.trim()
	if (/^table\s*\(/.test(t)) return false
	if (t.startsWith('${') && t.endsWith('}')) return false
	return /^[A-Za-z_][A-Za-z0-9_]*$/.test(t)
}

/** Top-level `in` scan for `join <var> in <src> on …`: returns `<src>`. */
export function splitJoinSource(fragment: string): string | null {
	let depth = 0
	let inString: string | null = null
	for (let i = 0; i < fragment.length; i++) {
		const ch = fragment[i]
		if (inString) {
			if (ch === '\\' && i + 1 < fragment.length) i++
			else if (ch === inString) inString = null
			continue
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			inString = ch
			continue
		}
		if (ch === '(' || ch === '[' || ch === '{') depth++
		else if (ch === ')' || ch === ']' || ch === '}') depth--
		else if (depth === 0 && fragment.startsWith('in', i)) {
			const before = fragment[i - 1]
			const after = fragment[i + 2]
			const beforeOk = i === 0 || !/[A-Za-z0-9_]/.test(before ?? '')
			const afterOk = i + 2 >= fragment.length || !/[A-Za-z0-9_]/.test(after ?? '')
			if (!beforeOk || !afterOk) continue
			const head = fragment.slice(0, i).trim()
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(head)) continue
			const rest = fragment.slice(i + 2)
			const onAt = rest.search(/\bon\b/)
			if (onAt === -1) continue
			const src = rest.slice(0, onAt).trim()
			if (src) return src
			return null
		}
	}
	return null
}
