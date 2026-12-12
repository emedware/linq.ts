/**
 * Identity-aware editor analysis for LQ navigation and refactoring.
 *
 * Builds on the shared analysis (analyzeTemplate): per-template binding
 * IDs, declaration-backed property identities, and reference-role records.
 * Diagnostics/hover/completion text and behavior are unchanged; this module
 * only adds identity records used by definition, spelling fixes, rename.
 *
 * Reference roles:
 * - var-use: bare range-variable use.
 * - direct-member: member access on a range variable (u.age).
 * - receiver-shorthand: bare field inside u.{ ... } (member + output key).
 * - read-output-alias: output key in a read projection (never renamed).
 * - write-target-key: statically resolved patch/insert target field key.
 */
import {
	mapMarkedToSource,
	matchReceiverProjection,
	projectionOutputKey,
	splitTopLevelEntries,
} from '@linq.ts/lq/plugin'
import { parse } from 'acorn'
import type { LqTemplateAnalysis } from './typecheck'

export interface LqBinding {
	id: string
	name: string
	kind: 'read' | 'target' | 'source'
	declaration: { start: number; end: number; clauseIndex: number } | null
}

export interface LqPropertyIdentity {
	name: string
	typeString: string
	canonicalKey: string
	declarations: { fileName: string; start: number; end: number }[]
	ambiguous: boolean
}

export type LqReferenceRole =
	| 'var-use'
	| 'direct-member'
	| 'receiver-shorthand'
	| 'read-output-alias'
	| 'write-target-key'

export interface LqReference {
	bindingId: string | null
	rangeVar: string | null
	member: string | null
	outputKey: string | null
	role: LqReferenceRole
	start: number
	end: number
	clauseIndex: number
	kind: string
	identityKey: string | null
}

export interface IdentitySymbolLike {
	name?: string
	declarations?: readonly IdentityDeclarationLike[] | undefined
}

export interface IdentityDeclarationLike {
	getSourceFile?(): { fileName?: string } | undefined
	getStart?(): number
	getEnd?(): number
	pos?: number
	end?: number
	parent?: unknown
}

export interface IdentityCheckerLike {
	getAliasedSymbol?(s: IdentitySymbolLike): IdentitySymbolLike | undefined
}

export interface IdentityElementMember {
	name: string
	typeString: string
	symbol?: IdentitySymbolLike | undefined
}
function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function locateBindingDeclaration(
	analysis: LqTemplateAnalysis,
	name: string
): LqBinding['declaration'] {
	const head = analysis.clauses.find((c) => c.index === 1) ?? analysis.clauses[0]
	if (head) {
		const slice = analysis.body.slice(head.span.start, head.span.end)
		const m = new RegExp(`\\b${escapeRegExp(name)}\\b`).exec(slice)
		if (m)
			return {
				start: head.span.start + m.index,
				end: head.span.start + m.index + name.length,
				clauseIndex: head.index,
			}
	}
	// Source-driven second variables declare in the merged `from` tail, not
	// the head clause: fall back to the first word occurrence in the body.
	const m2 = new RegExp(`\\b${escapeRegExp(name)}\\b`).exec(analysis.body)
	if (!m2) return null
	const clause = analysis.clauses.find((c) => m2.index >= c.span.start && m2.index < c.span.end)
	return { start: m2.index, end: m2.index + name.length, clauseIndex: clause?.index ?? 1 }
}

export function collectBindings(analysis: LqTemplateAnalysis): LqBinding[] {
	void bodyStartOf
	const out: LqBinding[] = []
	for (let i = 0; i < analysis.visibleVars.length; i++) {
		const name = analysis.visibleVars[i]
		let kind: LqBinding['kind'] = 'read'
		if (analysis.kind === 'update' || analysis.kind === 'delete')
			kind = i === 0 ? 'target' : 'source'
		else if (analysis.kind === 'insert') kind = 'source'
		out.push({
			id: `${kind}:${name}`,
			name,
			kind,
			declaration: locateBindingDeclaration(analysis, name),
		})
	}
	return out
}

export function canonicalPropertyIdentity(
	member: IdentityElementMember,
	checker?: IdentityCheckerLike | undefined,
	sourceFileName?: string | undefined
): LqPropertyIdentity {
	let symbol = member.symbol
	try {
		if (symbol && checker?.getAliasedSymbol) {
			const aliased = checker.getAliasedSymbol(symbol)
			if (aliased) symbol = aliased
		}
	} catch {
		/* best-effort */
	}
	const declarations: LqPropertyIdentity['declarations'] = []
	try {
		for (const d of symbol?.declarations ?? []) {
			const fileName =
				(typeof d.getSourceFile === 'function' ? d.getSourceFile()?.fileName : undefined) ??
				sourceFileName ??
				''
			let start = -1
			let end = -1
			try {
				const s = d.getStart?.()
				const e = d.getEnd?.()
				if (typeof s === 'number') start = s
				else if (typeof d.pos === 'number') start = d.pos
				if (typeof e === 'number') end = e
				else if (typeof d.end === 'number') end = d.end
			} catch {
				/* best-effort */
			}
			declarations.push({ fileName, start, end })
		}
	} catch {
		/* best-effort */
	}
	const distinct = new Map<string, true>()
	for (const d of declarations) distinct.set(`${d.fileName}:${d.start}:${d.end}`, true)
	// Ambiguous when several UNRELATED declarations back one spelling:
	// different files always; within one file, different parents (union
	// constituents live in distinct interface nodes, while overloads and
	// merges share one parent). Fakes without parents keep the file rule.
	const parents = new Set<unknown>()
	let hasParent = false
	try {
		for (const d of symbol?.declarations ?? []) {
			if (d.parent !== undefined) {
				hasParent = true
				parents.add(d.parent)
			}
		}
	} catch {
		/* best-effort */
	}
	const files = new Set(declarations.map((d) => d.fileName))
	const ambiguous = distinct.size > 1 && (files.size > 1 || (hasParent && parents.size > 1))
	const canonicalKey =
		declarations.length > 0 ? [...distinct.keys()].sort().join('|') : `symbol:${member.name}`
	return { name: member.name, typeString: member.typeString, canonicalKey, declarations, ambiguous }
}
function bodyStartOf(_analysis: LqTemplateAnalysis, binding: LqBinding): number {
	return binding.declaration ? binding.declaration.start : -1
}

/**
 * Scope-graph-aware reference collection (superset of collectReferences).
 *
 * Thin adapter: reuses the legacy collector for token spans/roles, then
 * rekeys var-use `bindingId`s through declaration-span identity so reused
 * names across `into` continuations resolve to the active declaration.
 * Non-var roles keep legacy ids (property rename owns member identity via
 * canonical keys, not binding ids).
 */
export function collectScopedReferences(
	analysis: LqTemplateAnalysis,
	graph: { bindings: { name: string; id: string; declStart: number }[] } | null,
	options?: {
		bindings?: LqBinding[] | undefined
		identityFor?: ((rangeVar: string, member: string) => string | null) | undefined
	}
): LqReference[] {
	// Pass the scoped bindings through so token spans keep the scoped ids;
	// legacy `kind:name` ids would collapse reused names back together.
	const refs = collectReferences(analysis, options)
	if (!graph) return refs
	// For each reused name, the graph holds declarations in clause order;
	// a var-use belongs to the latest declaration at/before its span.
	const declsByName = new Map<string, { id: string; declStart: number }[]>()
	for (const b of graph.bindings) {
		const list = declsByName.get(b.name) ?? []
		list.push({ id: b.id, declStart: b.declStart })
		declsByName.set(b.name, list)
	}
	for (const list of declsByName.values()) list.sort((a, b2) => a.declStart - b2.declStart)
	return refs.map((r) => {
		if (r.role !== 'var-use' || !r.rangeVar) return r
		const list = declsByName.get(r.rangeVar)
		if (!list || list.length < 2) return r
		let owner = list[0]
		for (const d of list) {
			if (d.declStart <= r.start) owner = d
		}
		return { ...r, bindingId: owner.id }
	})
}

function inSpans(spans: { start: number; end: number }[], offset: number): boolean {
	for (const s of spans) if (offset >= s.start && offset < s.end) return true
	return false
}

export function collectReferences(
	analysis: LqTemplateAnalysis,
	options?: {
		bindings?: LqBinding[] | undefined
		identityFor?: ((rangeVar: string, member: string) => string | null) | undefined
	}
): LqReference[] {
	const out: LqReference[] = []
	const bindings = options?.bindings ?? collectBindings(analysis)
	const byName = new Map(bindings.map((b) => [b.name, b]))
	const interp = analysis.interpolations
	const map = mapMarkedToSource(analysis.body)
	const fragSource = (mStart: number, mEnd: number): { text: string; start: number } => {
		const start = map.markedToSource(mStart)
		const end = map.markedToSource(mEnd)
		return { text: analysis.body.slice(start, end), start }
	}
	for (const clause of analysis.clauses) {
		const { text: fragment, start: fragStart } = fragSource(
			clause.fragmentStart,
			clause.fragmentEnd
		)
		const isSelect = clause.kind === 'select'
		const isWriteSelect =
			isSelect &&
			(analysis.kind === 'update' || analysis.kind === 'delete' || analysis.kind === 'insert')
		const receiver = matchReceiverProjection(fragment.replace(/\0\d+\0/g, ''))
		if (receiver && byName.has(receiver.receiver)) {
			for (const entry of splitTopLevelEntries(receiver.body)) {
				const trimmed = entry.trim()
				if (trimmed === '' || trimmed.includes(':')) continue
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) continue
				const bodyOpen = fragment.indexOf('{')
				const at = bodyOpen === -1 ? -1 : fragment.indexOf(trimmed, bodyOpen)
				if (at === -1) continue
				const binding = byName.get(receiver.receiver)
				out.push({
					bindingId: binding?.id ?? null,
					rangeVar: receiver.receiver,
					member: trimmed,
					outputKey: trimmed,
					role: 'receiver-shorthand',
					start: fragStart + at,
					end: fragStart + at + trimmed.length,
					clauseIndex: clause.index,
					kind: clause.kind,
					identityKey: options?.identityFor?.(receiver.receiver, trimmed) ?? null,
				})
			}
		}
		const trimmedFrag = fragment.trim()
		if (isSelect && trimmedFrag.startsWith('{')) {
			const close = trimmedFrag.lastIndexOf('}')
			const inner = close === -1 ? trimmedFrag.slice(1) : trimmedFrag.slice(1, close)
			for (const entry of splitTopLevelEntries(inner)) {
				const key = projectionOutputKey(entry)
				if (key === null) continue
				const at = fragment.indexOf(key)
				if (at === -1) continue
				const absStart = fragStart + at
				if (inSpans(interp, absStart)) continue
				if (isWriteSelect) {
					out.push({
						bindingId: null,
						rangeVar: null,
						member: null,
						outputKey: key,
						role: 'write-target-key',
						start: absStart,
						end: absStart + key.length,
						clauseIndex: clause.index,
						kind: clause.kind,
						identityKey: null,
					})
				} else if (analysis.kind === 'read' && entry.includes(':')) {
					out.push({
						bindingId: null,
						rangeVar: null,
						member: null,
						outputKey: key,
						role: 'read-output-alias',
						start: absStart,
						end: absStart + key.length,
						clauseIndex: clause.index,
						kind: clause.kind,
						identityKey: null,
					})
				}
			}
		}
		let ast: unknown
		try {
			ast = parse(`(${fragment})`, { ecmaVersion: 2020 })
		} catch {
			continue
		}
		const walk = (node: unknown, parent: unknown): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown> & { type?: string }
			if (n.type === 'MemberExpression' && (n as { computed?: boolean }).computed !== true) {
				const obj = (n as { object?: { type?: string; name?: string } }).object
				const prop = (n as { property?: { type?: string; name?: string } }).property
				const base = obj?.type === 'Identifier' ? (obj.name ?? null) : null
				const propName = prop?.type === 'Identifier' ? (prop.name ?? null) : null
				const p = parent as { type?: string } | null
				if (
					base !== null &&
					propName !== null &&
					p?.type !== 'CallExpression' &&
					byName.has(base)
				) {
					const marker = `${base}.${propName}`
					const propIdx = fragment.indexOf(marker)
					if (propIdx !== -1) {
						const absStart = fragStart + propIdx + base.length + 1
						if (!inSpans(interp, absStart)) {
							const binding = byName.get(base)
							out.push({
								bindingId: binding?.id ?? null,
								rangeVar: base,
								member: propName,
								outputKey: null,
								role: 'direct-member',
								start: absStart,
								end: absStart + propName.length,
								clauseIndex: clause.index,
								kind: clause.kind,
								identityKey: options?.identityFor?.(base, propName) ?? null,
							})
							const baseAbs = fragStart + propIdx
							if (!inSpans(interp, baseAbs)) {
								out.push({
									bindingId: binding?.id ?? null,
									rangeVar: base,
									member: null,
									outputKey: null,
									role: 'var-use',
									start: baseAbs,
									end: baseAbs + base.length,
									clauseIndex: clause.index,
									kind: clause.kind,
									identityKey: null,
								})
							}
						}
					}
				}
			}
			if (n.type === 'Identifier') {
				const name = (n as { name?: unknown }).name
				if (typeof name === 'string' && byName.has(name)) {
					const p = parent as {
						type?: string
						property?: unknown
						computed?: boolean
						key?: unknown
						object?: unknown
					} | null
					const isMemberProp =
						p?.type === 'MemberExpression' &&
						(p.property as unknown) === node &&
						p.computed !== true
					const isMemberObj =
						p?.type === 'MemberExpression' && (p.object as unknown) === node && p.computed !== true
					const isObjKey =
						p?.type === 'Property' && (p.key as unknown) === node && p.computed !== true
					if (!isMemberProp && !isObjKey && !isMemberObj) {
						const wordRe = new RegExp(`\\b${name}\\b`, 'g')
						for (const m of fragment.matchAll(wordRe)) {
							const after = fragment[m.index + name.length]
							const before = fragment[m.index - 1]
							if (after === '.' || before === '.') continue
							// Skip receiver-shorthand bodies (already recorded).
							if (receiver && byName.has(receiver.receiver)) {
								const bodyOpen = fragment.indexOf('{')
								if (bodyOpen !== -1 && m.index > bodyOpen) break
							}
							const absStart = fragStart + m.index
							if (inSpans(interp, absStart)) continue
							const binding = byName.get(name)
							if (
								binding?.declaration &&
								absStart >= bodyStartOf(analysis, binding) &&
								absStart < bodyStartOf(analysis, binding) + name.length
							)
								break
							out.push({
								bindingId: binding?.id ?? null,
								rangeVar: name,
								member: null,
								outputKey: null,
								role: 'var-use',
								start: absStart,
								end: absStart + name.length,
								clauseIndex: clause.index,
								kind: clause.kind,
								identityKey: null,
							})
							break
						}
					}
				}
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x, node)
				} else if (v !== null && typeof v === 'object') walk(v, node)
			}
		}
		walk(ast, null)
	}
	const seen = new Set<string>()
	return out.filter((r) => {
		const k = `${r.role}:${r.start}:${r.end}`
		if (seen.has(k)) return false
		seen.add(k)
		return true
	})
}
