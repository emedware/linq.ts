/**
 * Unified host-independent analysis: scopes + diagnostics + completion/hover.
 * Browser safe (no Node/VSCode/TS imports).
 */
import { mapMarkedToSource, parseLqBody } from '@linq.ts/lq/plugin'
import { structuredDiagnostics } from './diagnostics'
import { enrichScopeGraph } from './enrich'
import { buildScopeGraph, type ScopeGraph, type TypeResolver } from './scopes'
import type { LqTypeHandle } from './types'
import { displayWithNullability, resolvePath, unionSharedMembers, unionType } from './types'

export interface AnalysisDiagnostic {
	start: number
	end: number
	message: string
	clauseIndex: number
	kind: string
}
export interface AnalysisCompletion {
	name: string
	detail: string
	replacementStart: number
	replacementEnd: number
}
export interface AnalysisHover {
	label: string
	start: number
	end: number
	typeDisplay?: string | undefined
}
export interface LqAnalysis {
	graph: ScopeGraph
	diagnostics(): AnalysisDiagnostic[]
	completeAt(cursorBody: number): AnalysisCompletion[]
	hoverAt(cursorBody: number): AnalysisHover | null
	visibleAtClause(clauseIndex: number): string[]
}
const ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
function awaitedUnion(types: LqTypeHandle[]): LqTypeHandle | null {
	if (types.length === 0) return null
	if (types.length === 1) return types[0]
	return unionType(types)
}
/**
 * Key-side environment for completion/hover inside a `join ...` fragment.
 * The scope graph records `keyEnvs.on` (outer bindings) and
 * `keyEnvs.equals` (join variable); the plain `before` env would offer the
 * wrong side. The cursor is on the `equals` side once it passes the
 * top-level `equals` keyword in the raw fragment text.
 */
function keyEnvForClause(
	clause: ScopeGraph['clauses'][number],
	body: string,
	anchorBody: number,
	cursorBody: number
): ScopeGraph['clauses'][number]['before'] {
	if (clause.kind !== 'join' || !clause.keyEnvs) return clause.before
	try {
		const map = mapMarkedToSource(body)
		// Marked offsets: anchor/cursor are source offsets; map back by scan.
		const markedLen = map.marked.length
		const toMarked = (srcOff: number): number => {
			for (let m = 0; m <= markedLen; m++) if (map.markedToSource(m) >= srcOff) return m
			return markedLen
		}
		const mAnchor = toMarked(anchorBody)
		// Locate this join clause's marked fragment.
		let parsed: ReturnType<typeof parseLqBody> | null = null
		try {
			parsed = parseLqBody(map.marked, 64)
		} catch {
			parsed = null
		}
		const found = parsed?.clauses.find((c) => c.index === clause.clauseIndex)
		const fragStart = found?.fragmentStart ?? 0
		const rel = mAnchor - fragStart
		const frag = map.marked.slice(fragStart, fragStart + Math.max(0, rel))
		// Top-level `equals` splits the sides (string/placeholder aware via
		// the parser helper on the tail; fallback to the raw cursor check).
		const eqAt = frag.search(/\bequals\b/)
		void cursorBody
		return eqAt !== -1 ? clause.keyEnvs.equals : clause.keyEnvs.on
	} catch {
		return clause.keyEnvs.on
	}
}
function isIdentChar(ch: string): boolean {
	return /[A-Za-z0-9_]/.test(ch ?? '')
}

/**
 * Trim an incomplete trailing member fragment to its last dotted prefix so
 * clause boundaries still parse (`... where u.address.ci` -> `... where u.`).
 * Operates on the marked body (NUL sentinels intact).
 */
function trimTrailingFragment(marked: string): string {
	// Find the last clause keyword boundary and rewind the fragment after it
	// to the last `.` (keeping the dot); without a dot, drop the fragment.
	const lower = marked.toLowerCase()
	const kinds = ['from', 'where', 'select', 'orderby', 'join', 'group', 'on', 'equals', 'let']
	let cut = -1
	let kindLen = 0
	const isWord = (ch: string): boolean => /[A-Za-z0-9_]/.test(ch ?? '')
	for (const k of kinds) {
		let idx = lower.lastIndexOf(` ${k} `)
		while (idx !== -1) {
			const s = idx + 1
			const beforeOk = s === 0 || !isWord(marked[s - 1])
			if (beforeOk) {
				if (s > cut) {
					cut = s
					kindLen = k.length
				}
				break
			}
			idx = lower.lastIndexOf(` ${k} `, idx - 1)
		}
		// Also match ` ${k}` at the very end (cursor at end of incomplete path).
		const tail = ` ${k} `
		void tail
	}
	if (cut === -1) return marked
	const fragStart = cut + kindLen
	const frag = marked.slice(fragStart)
	const dot = frag.lastIndexOf('.')
	if (dot === -1) return marked.slice(0, fragStart)
	return marked.slice(0, fragStart + dot + 1)
}
function inQuoted(body: string, off: number): boolean {
	let q: string | null = null
	let i = 0
	while (i < body.length && i < off) {
		const ch = body[i]
		if (q === null) {
			if (ch === '"' || ch === "'") q = ch
		} else if (ch === '\\') i++
		else if (ch === q) q = null
		i++
	}
	if (q !== null) return true
	const at = body[off]
	return at === '"' || at === "'"
}
function interpSpans(body: string): { start: number; end: number }[] {
	const out: { start: number; end: number }[] = []
	let i = 0
	while (i < body.length) {
		if (body[i] === '$' && body[i + 1] === '{') {
			const s = i
			let d = 1
			i += 2
			while (i < body.length && d > 0) {
				if (body[i] === '{') d++
				else if (body[i] === '}') d--
				i++
			}
			out.push({ start: s, end: i })
		} else i++
	}
	return out
}
function inSpans(spans: { start: number; end: number }[], off: number): boolean {
	return spans.some((s) => off >= s.start && off < s.end)
}
function fullPathAt(body: string, memberStart: number): { base: string; segs: string[] } | null {
	let e = memberStart
	while (e < body.length && isIdentChar(body[e])) e++
	const segs: string[] = [body.slice(memberStart, e)]
	let cur = memberStart
	while (cur > 0 && body[cur - 1] === '.') {
		cur--
		let vs = cur
		while (vs > 0 && isIdentChar(body[vs - 1])) vs--
		const ident = body.slice(vs, cur)
		if (!ID_RE.test(ident)) return null
		segs.unshift(ident)
		cur = vs
	}
	const base = segs.shift()
	if (!base) return null
	return { base, segs }
}
export function analyzeQuery(body: string, resolve: TypeResolver): LqAnalysis | null {
	const graph = buildScopeGraph(body, resolve)
	if (!graph) return null
	try {
		enrichScopeGraph(graph)
	} catch {
		/* ignore */
	}
	const map = mapMarkedToSource(body)
	let parsed: ReturnType<typeof parseLqBody> | null = null
	try {
		parsed = parseLqBody(map.marked, 64)
	} catch {
		// Incomplete member paths (`u.address.ci`) leave the trailing fragment
		// unparsable as an expression but the clause boundaries still resolve:
		// retry with the trailing fragment trimmed to its last dotted prefix.
		try {
			parsed = parseLqBody(trimTrailingFragment(map.marked), 64)
		} catch {
			parsed = null
		}
	}
	const clauseOf = (bodyOff: number): ScopeGraph['clauses'][number] | null => {
		if (!parsed) return null
		for (const c of parsed.clauses) {
			const fs = c.fragmentStart ?? c.span?.start ?? 0
			const fe = c.fragmentEnd ?? c.span?.end ?? map.marked.length
			const s = map.markedToSource(fs)
			const e = map.markedToSource(fe)
			if (bodyOff >= s && bodyOff <= e) {
				const g = graph.clauses.find((x) => x.clauseIndex === c.index)
				if (g) return g
			}
		}
		// Cursor past the last parsed fragment (incomplete trailing member path
		// trimmed for parsing): fall back to the last clause so partial paths
		// still complete against the nearest scope.
		const lastParsed = parsed.clauses[parsed.clauses.length - 1]
		if (lastParsed) {
			const g = graph.clauses.find((x) => x.clauseIndex === lastParsed.index)
			if (g) return g
		}
		return null
	}
	const completeAt = (cursorBody: number): AnalysisCompletion[] => {
		if (inQuoted(body, cursorBody)) return []
		if (inSpans(interpSpans(body), cursorBody)) return []
		let cur = cursorBody
		while (cur > 0 && isIdentChar(body[cur - 1])) cur--
		const partial = body.slice(cur, cursorBody)
		if (partial !== '' && !ID_RE.test(partial)) return []
		const segs: string[] = []
		if (partial !== '') segs.unshift(partial)
		let p = cur
		while (p > 0 && body[p - 1] === '.') {
			p--
			let vs = p
			while (vs > 0 && isIdentChar(body[vs - 1])) vs--
			const ident = body.slice(vs, p)
			if (!ID_RE.test(ident)) return []
			segs.unshift(ident)
			p = vs
		}
		if (segs.length === 0) return []
		const base = segs[0]
		const full = segs.slice(1)
		// The last segment is the partial name being completed (or empty for a
		// trailing dot); traverse only the preceding path, then filter members.
		const hasPartial = partial !== ''
		const path = hasPartial ? full.slice(0, -1) : full
		const clause = clauseOf(cur > 0 ? cur - 1 : 0) ?? clauseOf(cursorBody)
		if (!clause) return []
		// Join keys are scoped per side (`on` sees outer bindings, `equals`
		// sees the join variable). The fragment cursor may sit inside the raw
		// join text while `clause.before` (outer-only) excludes the join
		// variable; select the key-side env when the cursor is past `on`.
		const env = keyEnvForClause(clause, body, cur > 0 ? cur - 1 : 0, cursorBody)
		const b = env.find((x) => x.name === base)
		if (!b) return []
		let holder: LqTypeHandle = b.type
		for (const s of path) {
			if (holder.kind === 'nullable') holder = holder.nullableInner() ?? holder
			if (holder.kind === 'union') {
				const shared = unionSharedMembers(holder)
				if (!shared.includes(s)) return []
				const alts = holder
					.unionAlternatives()
					.map((a) => (a.kind === 'nullable' ? (a.nullableInner() ?? a) : a))
					.filter((a) => a.kind !== 'unknown')
				const found = alts.map((a) => a.lookupMember(s)).filter(Boolean) as { type: LqTypeHandle }[]
				if (found.length === 0) return []
				// Union member traversal: combine every alternative's result
				// type (first-only would invent `a` from `{a,both}|{b,both}`).
				holder =
					found.length === 1
						? found[0].type
						: (awaitedUnion(found.map((f) => f.type)) ?? found[0].type)
				continue
			}
			if (holder.kind === 'grouping') {
				if (s === 'key') {
					holder = holder.groupKey() ?? holder
					continue
				}
				return []
			}
			if (holder.kind !== 'object') return []
			const d = holder.lookupMember(s)
			if (!d) return []
			holder = d.type
		}
		let target: LqTypeHandle = holder
		if (target.kind === 'nullable') target = target.nullableInner() ?? target
		let names: string[]
		if (target.kind === 'union') names = unionSharedMembers(target)
		else if (target.kind === 'object') names = target.memberNames()
		else if (target.kind === 'grouping') names = ['key']
		else return []
		return names
			.filter((m) => m.startsWith(partial))
			.map((m) => {
				// Detail stays cheap (unknown placeholder): the entry-details
				// path materializes the single requested member's type.
				// Eager per-member rendering here would defeat the
				// optimise-lq-langserv 2.3 lazy-render budget.
				const detail = 'unknown'
				return { name: m, detail, replacementStart: cur, replacementEnd: Math.max(cursorBody, cur) }
			})
	}
	const hoverAt = (cursorBody: number): AnalysisHover | null => {
		if (inQuoted(body, cursorBody)) return null
		if (inSpans(interpSpans(body), cursorBody)) return null
		let s = cursorBody
		let e = cursorBody
		while (s > 0 && isIdentChar(body[s - 1])) s--
		while (e < body.length && isIdentChar(body[e])) e++
		if (s >= e) return null
		const ident = body.slice(s, e)
		if (!ID_RE.test(ident)) return null
		const clause = clauseOf(s)
		if (!clause) return null
		const env = keyEnvForClause(clause, body, s, s)
		if (s > 0 && body[s - 1] === '.') {
			const full = fullPathAt(body, s)
			if (!full) return null
			const b = env.find((x) => x.name === full.base)
			if (!b) return null
			const r = resolvePath(b.type, full.segs)
			if (r.unknownAt !== null) return null
			return {
				label: `${full.base}.${full.segs.join('.')}: ${displayWithNullability(r.type, r.nullable)}`,
				start: s,
				end: e,
				typeDisplay: displayWithNullability(r.type, r.nullable),
			}
		}
		const b = env.find((x) => x.name === ident)
		if (!b) return null
		return { label: `${ident}: ${b.type.display}`, start: s, end: e }
	}
	return {
		graph,
		diagnostics: () => {
			try {
				return structuredDiagnostics(body, graph).map((d) => ({
					start: d.start,
					end: d.end,
					message: d.message,
					clauseIndex: d.clauseIndex,
					kind: d.kind,
				}))
			} catch {
				return []
			}
		},
		completeAt,
		hoverAt,
		visibleAtClause: (i: number) =>
			(graph.clauses.find((c) => c.clauseIndex === i)?.before ?? []).map((b) => b.name),
	}
}
