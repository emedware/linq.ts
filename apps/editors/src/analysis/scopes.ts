/**
 * Clause-local scope graph: binding visibility per clause/expression.
 */
import {
	mapMarkedToSource,
	markSourcePlaceholders,
	matchDefaultIfEmpty,
	parseLqBody,
	sourcePlaceholderIndex,
	splitFromFragment,
	splitGroupFragment,
	splitJoinFragment,
	splitLetFragment,
} from '@linq.ts/lq/plugin'
import { collectionType, groupingType, type LqTypeHandle, nullableType, unknownType } from './types'

export interface ScopeBinding {
	id: string
	name: string
	type: LqTypeHandle
	declStart: number
	declEnd: number
	clauseIndex: number
	provenance: 'source' | 'let' | 'projection' | 'group' | 'join'
	placeholderIndex: number | null
}

export interface ClauseScope {
	clauseIndex: number
	kind: string
	before: ScopeBinding[]
	after: ScopeBinding[]
	keyEnvs?: { on: ScopeBinding[]; equals: ScopeBinding[] }
}

export interface ScopeGraph {
	kind: 'read' | 'write'
	clauses: ClauseScope[]
	diagnostics: { message: string; clauseIndex: number; kind: string }[]
	bindings: ScopeBinding[]
	marked: string
	body: string
}

export type TypeResolver = (placeholderIndex: number) => LqTypeHandle | null

function bindingId(name: string, declStart: number, clauseIndex: number): string {
	return `${name}@${clauseIndex}:${declStart}`
}
function fragSpan(
	map: ReturnType<typeof mapMarkedToSource>,
	clauseFragStart: number,
	fragment: string,
	name: string
): { start: number; end: number } {
	const idx = fragment.search(new RegExp(`\\b${name}\\b`))
	if (idx === -1) return { start: 0, end: 0 }
	const ms = clauseFragStart + idx
	const s = map.markedToSource(ms)
	const e = map.markedToSource(ms + name.length)
	return { start: s, end: Math.max(e, s + 1) }
}
/**
 * Declaration span for a variable introduced after `into`
 * (`select ... into row`, `group ... into g`, `join ... into matches`).
 * The projected expression before `into` may reuse the same spelling
 * (`select u into u`): the first word occurrence is the use, not the
 * declaration. Anchor the search after the last top-level `into`.
 */
function fragSpanAfterInto(
	map: ReturnType<typeof mapMarkedToSource>,
	clauseFragStart: number,
	fragment: string,
	name: string
): { start: number; end: number } {
	const intoRe = /\binto\b/g
	let lastInto = -1
	for (let m = intoRe.exec(fragment); m !== null; m = intoRe.exec(fragment)) lastInto = m.index
	if (lastInto !== -1) {
		const after = fragment.indexOf(name, lastInto + 4)
		if (after !== -1) {
			const ms = clauseFragStart + after
			const s = map.markedToSource(ms)
			const e = map.markedToSource(ms + name.length)
			return { start: s, end: Math.max(e, s + 1) }
		}
	}
	return fragSpan(map, clauseFragStart, fragment, name)
}
export function buildScopeGraph(body: string, resolve: TypeResolver): ScopeGraph | null {
	let marked: string
	try {
		;({ marked } = markSourcePlaceholders(body))
	} catch {
		return null
	}
	let parsed: ReturnType<typeof parseLqBody>
	try {
		parsed = parseLqBody(marked, 64)
	} catch {
		return null
	}
	if (parsed.clauses.length === 0) return null
	if (parsed.clauses[0].kind !== 'from') return null
	const map = mapMarkedToSource(body)
	const bindings: ScopeBinding[] = []
	const clauses: ClauseScope[] = []
	const diagnostics: ScopeGraph['diagnostics'] = []
	let env: ScopeBinding[] = []
	for (const c of parsed.clauses) {
		const before = [...env]
		const text = c.text
		const fragStart = c.fragmentStart ?? 0
		if (c.kind === 'from') {
			const dif = matchDefaultIfEmpty(text.trim())
			if (dif) {
				const grp = env.find((b) => b.name === dif.groupVar)
				if (!grp) {
					clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
					continue
				}
				const span = fragSpan(map, fragStart, text, dif.rangeVar)
				let el: LqTypeHandle = unknownType()
				const col = grp.type.collectionElement()
				if (col) el = nullableType(col)
				const nb: ScopeBinding = {
					id: bindingId(dif.rangeVar, span.start, c.index),
					name: dif.rangeVar,
					type: el,
					declStart: span.start,
					declEnd: span.end,
					clauseIndex: c.index,
					provenance: 'source',
					placeholderIndex: null,
				}
				bindings.push(nb)
				env = [...before.filter((b) => b.id !== grp.id), nb]
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
				continue
			}
			const parts = splitFromFragment(text.trim())
			if (!parts) {
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
				continue
			}
			const span = fragSpan(map, fragStart, text, parts.rangeVar)
			if (before.length === 0) {
				const srcIdx = sourcePlaceholderIndex(parts.source)
				let el: LqTypeHandle = unknownType()
				if (srcIdx !== null) {
					const t = resolve(srcIdx)
					if (!t) return null
					el = t.collectionElement() ?? t
				}
				const nb: ScopeBinding = {
					id: bindingId(parts.rangeVar, span.start, c.index),
					name: parts.rangeVar,
					type: el,
					declStart: span.start,
					declEnd: span.end,
					clauseIndex: c.index,
					provenance: 'source',
					placeholderIndex: srcIdx,
				}
				bindings.push(nb)
				env = [nb]
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
			} else {
				// Additional `from`: a `${i}` placeholder source resolves
				// through the host resolver (unknown-typed when unresolvable);
				// otherwise a `outer.member` collection path resolves against
				// the current environment.
				let el: LqTypeHandle = unknownType()
				let srcIdx: number | null = null
				try {
					srcIdx = sourcePlaceholderIndex(parts.source.trim())
				} catch {
					srcIdx = null
				}
				if (srcIdx !== null) {
					try {
						const t = resolve(srcIdx)
						if (t) el = t.collectionElement() ?? t
					} catch {
						/* unknown-typed binding */
					}
				} else {
					const mm = parts.source
						.trim()
						.match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/)
					if (mm) {
						const outer = env.find((b) => b.name === mm[1])
						if (outer) {
							const decl = outer.type.lookupMember(mm[2])
							if (decl) el = decl.type.collectionElement() ?? decl.type
						}
					}
				}
				const nb: ScopeBinding = {
					id: bindingId(parts.rangeVar, span.start, c.index),
					name: parts.rangeVar,
					type: el,
					declStart: span.start,
					declEnd: span.end,
					clauseIndex: c.index,
					provenance: 'source',
					placeholderIndex: srcIdx,
				}
				bindings.push(nb)
				env = [...env, nb]
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
			}
			continue
		}
		if (c.kind === 'let') {
			const s = splitLetFragment(text.trim())
			if (!s) {
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
				continue
			}
			const span = fragSpan(map, fragStart, text, s.name)
			const nb: ScopeBinding = {
				id: bindingId(s.name, span.start, c.index),
				name: s.name,
				type: unknownType(),
				declStart: span.start,
				declEnd: span.end,
				clauseIndex: c.index,
				provenance: 'let',
				placeholderIndex: null,
			}
			bindings.push(nb)
			env = [...env, nb]
			clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
			continue
		}
		if (c.kind === 'join') {
			const s = splitJoinFragment(text.trim())
			if (!s) {
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
				continue
			}
			const srcIdx = sourcePlaceholderIndex(s.srcText)
			// Unknown-source isolation: an unresolvable join source becomes an
			// unknown-typed binding (never a whole-query null). Only the
			// initial from preserves the syntax-only null contract.
			let el: LqTypeHandle = unknownType()
			if (srcIdx !== null) {
				try {
					const t = resolve(srcIdx)
					if (t) el = t.collectionElement() ?? t
				} catch {
					/* unknown-typed binding */
				}
			}
			const spanJ = fragSpan(map, fragStart, text, s.rangeVar)
			const joinB: ScopeBinding = {
				id: bindingId(s.rangeVar, spanJ.start, c.index),
				name: s.rangeVar,
				type: el,
				declStart: spanJ.start,
				declEnd: spanJ.end,
				clauseIndex: c.index,
				provenance: 'join',
				placeholderIndex: srcIdx,
			}
			const onEnv = [...before]
			const eqEnv: ScopeBinding[] = [joinB]
			if (s.intoVar) {
				const spanG = fragSpanAfterInto(map, fragStart, text, s.intoVar)
				const grpB: ScopeBinding = {
					id: bindingId(s.intoVar, spanG.start, c.index),
					name: s.intoVar,
					type: collectionType(el),
					declStart: spanG.start,
					declEnd: spanG.end,
					clauseIndex: c.index,
					provenance: 'group',
					placeholderIndex: null,
				}
				bindings.push(joinB, grpB)
				env = [...before, grpB]
				clauses.push({
					clauseIndex: c.index,
					kind: c.kind,
					before,
					after: [...env],
					keyEnvs: { on: onEnv, equals: eqEnv },
				})
			} else {
				bindings.push(joinB)
				env = [...before, joinB]
				clauses.push({
					clauseIndex: c.index,
					kind: c.kind,
					before,
					after: [...env],
					keyEnvs: { on: onEnv, equals: eqEnv },
				})
			}
			continue
		}
		if (c.kind === 'group') {
			const s = splitGroupFragment(text.trim())
			if (!s?.intoVar) {
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
				continue
			}
			const spanG = fragSpanAfterInto(map, fragStart, text, s.intoVar)
			const gb: ScopeBinding = {
				id: bindingId(s.intoVar, spanG.start, c.index),
				name: s.intoVar,
				type: groupingType(unknownType(), unknownType()),
				declStart: spanG.start,
				declEnd: spanG.end,
				clauseIndex: c.index,
				provenance: 'group',
				placeholderIndex: null,
			}
			bindings.push(gb)
			env = [gb]
			clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
			continue
		}
		if (c.kind === 'select') {
			const intoM = text.match(/([\s\S]*)\binto\b\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/)
			if (intoM) {
				const intoVar = intoM[2]
				const span = fragSpanAfterInto(map, fragStart, text, intoVar)
				const nb: ScopeBinding = {
					id: bindingId(intoVar, span.start, c.index),
					name: intoVar,
					type: unknownType(),
					declStart: span.start,
					declEnd: span.end,
					clauseIndex: c.index,
					provenance: 'projection',
					placeholderIndex: null,
				}
				bindings.push(nb)
				env = [nb]
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
			} else {
				clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
			}
			continue
		}
		clauses.push({ clauseIndex: c.index, kind: c.kind, before, after: [...env] })
	}
	return { kind: 'read', clauses, diagnostics, bindings, marked, body }
}
export function scopeBefore(graph: ScopeGraph, clauseIndex: number): ScopeBinding[] {
	return graph.clauses.find((c) => c.clauseIndex === clauseIndex)?.before ?? []
}
export function scopeAfter(graph: ScopeGraph, clauseIndex: number): ScopeBinding[] {
	return graph.clauses.find((c) => c.clauseIndex === clauseIndex)?.after ?? []
}
