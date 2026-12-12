/**
 * Scope enrichment: assign let/projection/group types via inference.
 * Runs after buildScopeGraph; mutates binding types in place.
 */
import {
	expandReceiverBody,
	markSourcePlaceholders,
	matchDefaultIfEmpty,
	matchReceiverProjection,
	parseLqBody,
	projectionOutputKey,
	sourcePlaceholderIndex,
	splitFromFragment,
	splitGroupFragment,
	splitLetFragment,
	splitTopLevelEntries,
} from '@linq.ts/lq/plugin'
import { inferExprType } from './inference'
import type { ScopeGraph } from './scopes'
import type { LqTypeHandle } from './types'
import { groupingType, objectTypeHandles, unknownType } from './types'

function bindingsAt(
	graph: ScopeGraph,
	clauseIndex: number
): { name: string; type: LqTypeHandle }[] {
	const c = graph.clauses.find((x) => x.clauseIndex === clauseIndex)
	return (c?.before ?? []).map((b) => ({ name: b.name, type: b.type }))
}

/** Fill unknown let/group/projection binding types. Never throws. */
export function enrichScopeGraph(graph: ScopeGraph): void {
	try {
		const { marked } = (() => {
			try {
				return markSourcePlaceholders(graph.body)
			} catch {
				return { marked: graph.body }
			}
		})()
		let parsed: ReturnType<typeof parseLqBody> | null = null
		try {
			parsed = parseLqBody(marked, 64)
		} catch {
			return
		}
		if (!parsed) return
		// Two passes: let/projection/group types first (they feed sources),
		// then dependent `from` sources whose element type resolves through
		// an earlier let/projection binding (`from t in v.tags`).
		for (const c of parsed.clauses) {
			const g = graph.clauses.find((x) => x.clauseIndex === c.index)
			if (!g) continue
			if (c.kind === 'let') {
				const s = splitLetFragment(c.text.trim())
				if (!s) continue
				const t = inferExprType(s.expr, { bindings: g.before })
				const b = graph.bindings.find((x) => x.clauseIndex === c.index && x.name === s.name)
				if (b) replaceType(b, t)
				continue
			}
			if (c.kind === 'group') {
				const s = splitGroupFragment(c.text.trim())
				if (!s?.intoVar) continue
				const keyT = inferExprType(s.key, { bindings: g.before })
				const elT = inferExprType(s.element, { bindings: g.before })
				const gb = graph.bindings.find((x) => x.clauseIndex === c.index && x.name === s.intoVar)
				if (gb) replaceType(gb, groupingType(keyT, elT))
				continue
			}
			if (c.kind === 'select') {
				const intoM = c.text.match(/([\s\S]*)\binto\b\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/)
				if (!intoM) continue
				const projText = intoM[1].trim()
				const intoVar = intoM[2]
				const b = graph.bindings.find((x) => x.clauseIndex === c.index && x.name === intoVar)
				if (!b) continue
				replaceType(b, inferProjection(projText, g.before))
			}
		}
		for (const c of parsed.clauses) {
			const g = graph.clauses.find((x) => x.clauseIndex === c.index)
			if (!g) continue
			refreshDependentFrom(graph, c, g)
		}
		void bindingsAt
	} catch {
		/* enrichment never blocks */
	}
}

/**
 * Re-resolve a `from x in <collection-path>` source against the CURRENT
 * binding types (after the first pass enriched lets/projections). The
 * initial scope pass runs before enrichment, so `from t in v.tags` where
 * `v` is a `let` binding stays unknown without this refresh. Placeholder
 * sources (`${i}`) keep their resolver type and are never recomputed.
 */
function refreshDependentFrom(
	graph: ScopeGraph,
	c: ReturnType<typeof parseLqBody>['clauses'][number],
	g: ScopeGraph['clauses'][number]
): void {
	if (c.kind !== 'from') return
	if (matchDefaultIfEmpty(c.text.trim())) return
	const parts = splitFromFragment(c.text.trim())
	if (!parts) return
	if (sourcePlaceholderIndex(parts.source.trim()) !== null) return
	// Plain `name.member` paths only (runtime rule for dependent sources).
	const mm = parts.source.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/)
	if (!mm) return
	const outer = g.before.find((b) => b.name === mm[1])
	if (!outer) return
	const decl = outer.type.lookupMember(mm[2])
	if (!decl) return
	const el = decl.type.collectionElement() ?? decl.type
	const b = graph.bindings.find((x) => x.clauseIndex === c.index && x.name === parts.rangeVar)
	if (b && b.type.isUnknown()) replaceType(b, el)
}

function replaceType(b: { type: LqTypeHandle }, t: LqTypeHandle): void {
	;(b as { type: LqTypeHandle }).type = t
}

function inferProjection(projText: string, before: ScopeGraph['bindings']): LqTypeHandle {
	const t = projText.trim()
	if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) {
		const b = before.find((x) => x.name === t)
		if (b) return b.type
		return unknownType()
	}
	let obj = t
	try {
		const m = matchReceiverProjection(t)
		if (m) obj = expandReceiverBody(m.receiver, m.body)
	} catch {
		/* keep */
	}
	if (obj.trim().startsWith('{')) {
		const trimmed = obj.trim()
		const close = trimmed.lastIndexOf('}')
		const inner = close === -1 ? trimmed.slice(1) : trimmed.slice(1, close)
		const m = new Map<string, { type: LqTypeHandle; provenance: 'synthetic' }>()
		for (const entry of splitTopLevelEntries(inner)) {
			const key = projectionOutputKey(entry)
			if (!key) continue
			const colon = entry.indexOf(':')
			const expr = colon === -1 ? entry.trim() : entry.slice(colon + 1).trim()
			m.set(key, { type: inferExprType(expr, { bindings: before }), provenance: 'synthetic' })
		}
		return objectTypeHandles(m)
	}
	return inferExprType(t, { bindings: before })
}

/**
 * Scope-graph bindings keyed by clause identity for plugin consumers.
 *
 * `analyzeTemplate`/`collectBindings` predate clause-local scopes: binding
 * ids are `kind:name`, so a reused name after a continuation reset collides
 * with the earlier binding and navigation/rename cannot isolate the
 * continuation declaration. This adapter exposes the same per-binding view
 * with declaration-span-backed ids (`name@clause:start`), preserving
 * distinct identities across scope resets. Unknown-typed placeholders are
 * preserved (never dropped) so scope isolation applies even when types are
 * unresolved.
 */
export interface ScopeGraphBindingView {
	id: string
	name: string
	declStart: number
	declEnd: number
	clauseIndex: number
	unknown: boolean
}

export function scopeGraphBindings(graph: ScopeGraph): ScopeGraphBindingView[] {
	return graph.bindings.map((b) => ({
		id: b.id,
		name: b.name,
		declStart: b.declStart,
		declEnd: b.declEnd,
		clauseIndex: b.clauseIndex,
		unknown: b.type.isUnknown(),
	}))
}

/** Resolve a range-var use at a body offset to its scope-graph binding. */
export function bindingAtOffset(
	graph: ScopeGraph,
	cursorBody: number,
	rangeVar: string
): ScopeGraphBindingView | null {
	const cands = scopeGraphBindings(graph).filter((b) => b.name === rangeVar)
	if (cands.length === 0) return null
	if (cands.length === 1) return cands[0]
	// Continuation resets give reused names distinct declaration spans;
	// the binding whose declaration precedes the cursor and is nearest to
	// it owns the use. A use before every declaration resolves to the
	// earliest declaration (never to a later scope).
	let best: ScopeGraphBindingView | null = null
	for (const c of cands) {
		if (c.declStart <= cursorBody && (!best || c.declStart > best.declStart)) best = c
	}
	if (best) {
		return best
	}
	return [...cands].sort((a, b2) => a.declStart - b2.declStart)[0]
}
