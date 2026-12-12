/**
 * Clause-local structured diagnostics over the scope graph.
 * Preserves legacy message shapes and ranges.
 */

import {
	expandReceiverBody,
	locateTokenInFragment,
	mapMarkedToSource,
	markedRangeForError,
	matchReceiverProjection,
	parseLqBody,
	splitJoinFragment,
} from '@linq.ts/lq/plugin'
import { parse } from 'acorn'
import { inferExprType } from './inference'
import type { ScopeGraph } from './scopes'
import { resolvePath } from './types'

export interface StructuredDiagnostic {
	message: string
	start: number
	end: number
	clauseIndex: number
	kind: string
}
function failUnknown(
	clauseIndex: number,
	kind: string,
	name: string,
	visible: string[],
	frag: string
): string {
	return `lq: clause ${clauseIndex} (${kind}) unknown range variable '${name}' (visible: ${visible.join(', ')}) — check the spelling (join/group/let/second-from/into introduce new range variables): \`${frag.trim()}\``
}
/**
 * Opaque placeholder lowering for Acorn fragment parses (design §Bounded
 * expression inference): value placeholders must remain parseable without
 * acquiring a literal type. `0` would infer `number` and produce false
 * `string vs number` mismatches (`where u.name == ${value}`); lower to
 * `undefined` and skip it in `literalOf`/`inferNode` so the comparison
 * stays silent while member paths remain checkable.
 */
export const OPAQUE_PLACEHOLDER = 'undefined'
function lowerPlaceholders(s: string): string {
	return s.replace(/\0\d+\0/g, OPAQUE_PLACEHOLDER)
}
function segsOfNode(node: unknown): { base: string; segs: string[] } | null {
	const segs: string[] = []
	let cur: unknown = node
	while (cur && typeof cur === 'object') {
		const n = cur as { type?: string; object?: unknown; property?: unknown; computed?: boolean }
		if (n.type !== 'MemberExpression' || n.computed === true) break
		const p = n.property as { type?: string; name?: string } | undefined
		if (p?.type !== 'Identifier' || !p.name) return null
		segs.unshift(p.name)
		cur = n.object
	}
	const base = cur as { type?: string; name?: string } | null
	if (base?.type !== 'Identifier' || !base.name) return null
	return { base: base.name, segs }
}
export function structuredDiagnostics(body: string, graph: ScopeGraph): StructuredDiagnostic[] {
	const out: StructuredDiagnostic[] = []
	const map = mapMarkedToSource(body)
	let parsed: ReturnType<typeof parseLqBody> | null = null
	try {
		parsed = parseLqBody(map.marked, 64)
	} catch {
		return out
	}
	const JS_GLOBALS = new Set([
		'Math',
		'Number',
		'String',
		'Boolean',
		'Date',
		'JSON',
		'Object',
		'Array',
	])
	// Declaration spans are binding sites, not uses: skip identifiers bound here.
	const declSpans: { start: number; end: number }[] = []
	for (const b of graph.bindings) {
		if (b.clauseIndex >= 1) {
			const span = declSpanFor(map, parsed, b)
			if (span) declSpans.push(span)
		}
	}
	const inDecl = (start: number, end: number): boolean =>
		declSpans.some((s) => start >= s.start && end <= s.end)
	for (const c of parsed.clauses) {
		const g = graph.clauses.find((x) => x.clauseIndex === c.index)
		if (!g) continue
		const env = g.before
		const visible = env.map((b) => b.name)
		let fragEnv = env
		if (c.kind === 'on' || c.kind === 'equals') {
			const joinClause = graph.clauses.find((x) => x.kind === 'join')
			if (joinClause?.keyEnvs)
				fragEnv = c.kind === 'on' ? joinClause.keyEnvs.on : joinClause.keyEnvs.equals
		}
		const fragVisible = fragEnv.map((b) => b.name)
		const rawFrag = c.text
		const selectFrag = (() => {
			try {
				const m = matchReceiverProjection(rawFrag)
				if (m && env.some((b) => b.name === m.receiver))
					return expandReceiverBody(m.receiver, m.body)
			} catch {
				/* keep */
			}
			return rawFrag
		})()
		const lowered = lowerPlaceholders(selectFrag)
		const fragStart = c.fragmentStart ?? 0
		const spanFor = (fragText: string, token: string): { start: number; end: number } => {
			const s = locateTokenInFragment(fragText, token, 0)
			if (s)
				return {
					start: map.markedToSource(fragStart + s.start),
					end: Math.max(
						map.markedToSource(fragStart + s.end),
						map.markedToSource(fragStart + s.start) + 1
					),
				}
			return { start: 0, end: Math.max(1, map.source.length) }
		}
		let ast: unknown
		try {
			ast = parse(`(${lowered})`, { ecmaVersion: 2020 })
		} catch {
			// Join-key shape: the parser never lexes `on`/`equals`/`into` as
			// clauses inside a `join ...` fragment (it treats the whole head
			// as one join clause), so `join d in X on a equals b [into g]`
			// is not valid JS and always fails the whole-fragment parse.
			// Check the key expressions directly against their key-side envs.
			if (c.kind === 'join') {
				for (const d of joinKeyDiagnostics(c, g, rawFrag, spanFor))
					out.push({ ...d, message: d.message, start: d.start, end: d.end })
				continue
			}
			continue
		}
		const walk = (node: unknown, parent: unknown): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown> & { type?: string }
			if (n.type === 'MemberExpression' && (n as { computed?: boolean }).computed !== true) {
				const info = segsOfNode(node)
				const p = parent as { type?: string } | null
				if (info && p?.type !== 'CallExpression') {
					// Bare unknown bases stay single-sourced in the syntax layer:
					// only paths through a *visible* binding are structured
					// diagnostics. Unknown bases (e.g. `x` in `where x > 0`)
					// are skipped here to avoid a duplicate second report.
					if (!fragVisible.includes(info.base) && !JS_GLOBALS.has(info.base)) {
						// skip: syntax layer owns bare identifiers
					} else if (fragVisible.includes(info.base) && info.segs.length > 0) {
						const b = fragEnv.find((x) => x.name === info.base)
						if (b && !b.type.isUnknown()) {
							const r = resolvePath(b.type, info.segs)
							if (r.unknownAt !== null) {
								const bad = [info.base, ...info.segs.slice(0, r.unknownAt + 1)].join('.')
								const at = spanFor(rawFrag, bad)
								out.push({
									message: failUnknown(c.index, c.kind, bad, visible, rawFrag),
									start: at.start,
									end: at.end,
									clauseIndex: c.index,
									kind: c.kind,
								})
							}
						}
					}
				}
			}
			// Bare identifiers are owned exclusively by the syntax validation
			// layer (single-sourced; verified duplicate). The structured layer
			// only reports member-path unknowns through visible bindings.
			void fragVisible
			void inDecl
			if (
				n.type === 'BinaryExpression' &&
				typeof (n as { operator?: unknown }).operator === 'string' &&
				['!=', '==', '===', '!==', '<', '>', '<=', '>='].includes(
					(n as { operator: string }).operator
				)
			) {
				const lt = chainType((n as { left?: unknown }).left, fragEnv)
				const rt = chainType((n as { right?: unknown }).right, fragEnv)
				const ll = literalOf((n as { left?: unknown }).left)
				const rl = literalOf((n as { right?: unknown }).right)
				const pair: [string, string] | null = lt && rl ? [lt, rl] : rt && ll ? [rt, ll] : null
				if (
					pair &&
					pair[0] !== pair[1] &&
					pair[0] !== 'null' &&
					pair[1] !== 'null' &&
					pair[0] !== 'unknown' &&
					pair[1] !== 'unknown'
				) {
					const msg = `lq: clause ${c.index} (${c.kind}) type mismatch: ${pair[0]} vs ${pair[1]}: \`${rawFrag.trim()}\``
					const s = ((n as { left?: { start?: number } }).left?.start ?? 0) - 1
					const e = ((n as { right?: { end?: number } }).right?.end ?? 0) - 1
					const at =
						s >= 0 && e > s && e <= rawFrag.length
							? {
									start: map.markedToSource(fragStart + s),
									end: Math.max(
										map.markedToSource(fragStart + e),
										map.markedToSource(fragStart + s) + 1
									),
								}
							: spanFor(rawFrag, rawFrag.trim().slice(0, 20))
					out.push({
						message: msg,
						start: at.start,
						end: at.end,
						clauseIndex: c.index,
						kind: c.kind,
					})
				}
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) for (const x of v) walk(x, node)
				else if (v !== null && typeof v === 'object') walk(v, node)
			}
		}
		void markedRangeForError
		void inferExprType
		walk(ast, null)
	}
	const seen = new Set<string>()
	return out.filter((d) => {
		const k = `${d.clauseIndex}:${d.kind}:${d.message}:${d.start}`
		if (seen.has(k)) return false
		seen.add(k)
		return true
	})
}
function declSpanFor(
	map: ReturnType<typeof mapMarkedToSource>,
	parsed: ReturnType<typeof parseLqBody>,
	b: ScopeGraph['bindings'][number]
): { start: number; end: number } | null {
	const c = parsed.clauses.find((x) => x.index === b.clauseIndex)
	if (!c) return null
	const fragStart = c.fragmentStart ?? 0
	const frag = c.text
	const idx = frag.search(new RegExp(`\\b${b.name}\\b`))
	if (idx === -1) return null
	return {
		start: map.markedToSource(fragStart + idx),
		end: map.markedToSource(fragStart + idx + b.name.length),
	}
}
function literalOf(node: unknown): string | null {
	const n = node as { type?: string; name?: string; value?: unknown } | null
	// Opaque placeholders lower to `undefined`: never a literal side.
	if (n?.type === 'Identifier' && n.name === OPAQUE_PLACEHOLDER) return null
	if (n?.type !== 'Literal') return null
	const v = n.value
	if (typeof v === 'string') return 'string'
	if (typeof v === 'number') return 'number'
	if (typeof v === 'boolean') return 'boolean'
	if (v === null) return 'null'
	return null
}
function chainType(node: unknown, env: ScopeGraph['clauses'][number]['before']): string | null {
	const info = segsOfNode(node)
	if (!info || info.segs.length === 0) return null
	// Opaque value placeholders never contribute a member type.
	if (info.base === OPAQUE_PLACEHOLDER) return null
	const b = env.find((x) => x.name === info.base)
	if (!b) return null
	const r = resolvePath(b.type, info.segs)
	if (r.unknownAt !== null) return null
	return r.type.display
}
function joinKeyDiagnostics(
	c: { index: number; kind: string },
	g: ScopeGraph['clauses'][number],
	rawFrag: string,
	spanFor: (fragText: string, token: string) => { start: number; end: number }
): StructuredDiagnostic[] {
	const out: StructuredDiagnostic[] = []
	const split = splitJoinFragment(rawFrag.trim())
	if (!split) return out
	const keyEnvs = g.keyEnvs ?? { on: g.before, equals: g.before }
	const checks: { expr: string; env: ScopeGraph['clauses'][number]['before']; kind: string }[] = [
		{ expr: split.outerKey, env: keyEnvs.on, kind: 'on' },
		{ expr: split.innerKey, env: keyEnvs.equals, kind: 'equals' },
	]
	for (const { expr, env, kind } of checks) {
		checkKeyExpr(c, kind, expr, env, rawFrag, spanFor, out)
	}
	return out
}
/** Check one join-key expression against its key-side environment. */
function checkKeyExpr(
	c: { index: number; kind: string },
	kind: string,
	expr: string,
	env: ScopeGraph['clauses'][number]['before'],
	rawFrag: string,
	spanFor: (fragText: string, token: string) => { start: number; end: number },
	out: StructuredDiagnostic[]
): void {
	const visible = env.map((b) => b.name)
	let ast: unknown
	try {
		ast = parse(`(${lowerPlaceholders(expr)})`, { ecmaVersion: 2020 })
	} catch {
		return
	}
	const walk = (node: unknown, parent: unknown): void => {
		if (node === null || typeof node !== 'object') return
		const n = node as Record<string, unknown> & { type?: string }
		if (n.type === 'MemberExpression' && (n as { computed?: boolean }).computed !== true) {
			const info = segsOfNode(node)
			const p = parent as { type?: string } | null
			if (info && p?.type !== 'CallExpression') {
				if (
					info.base !== OPAQUE_PLACEHOLDER &&
					info.segs.length > 0 &&
					visible.includes(info.base)
				) {
					const b = env.find((x) => x.name === info.base)
					if (b && !b.type.isUnknown()) {
						const r = resolvePath(b.type, info.segs)
						if (r.unknownAt !== null) {
							const bad = [info.base, ...info.segs.slice(0, r.unknownAt + 1)].join('.')
							const at = spanFor(rawFrag, bad)
							out.push({
								message: failUnknown(c.index, kind, bad, visible, rawFrag),
								start: at.start,
								end: at.end,
								clauseIndex: c.index,
								kind,
							})
						}
					}
				}
			}
		}
		if (
			n.type === 'BinaryExpression' &&
			typeof (n as { operator?: unknown }).operator === 'string' &&
			['!=', '==', '===', '!==', '<', '>', '<=', '>='].includes(
				(n as { operator: string }).operator
			)
		) {
			const lt = chainType((n as { left?: unknown }).left, env)
			const rt = chainType((n as { right?: unknown }).right, env)
			const ll = literalOf((n as { left?: unknown }).left)
			const rl = literalOf((n as { right?: unknown }).right)
			const pair: [string, string] | null = lt && rl ? [lt, rl] : rt && ll ? [rt, ll] : null
			if (
				pair &&
				pair[0] !== pair[1] &&
				pair[0] !== 'null' &&
				pair[1] !== 'null' &&
				pair[0] !== 'unknown' &&
				pair[1] !== 'unknown'
			) {
				const at = spanFor(rawFrag, expr.trim().slice(0, 40))
				out.push({
					message: `lq: clause ${c.index} (${kind}) type mismatch: ${pair[0]} vs ${pair[1]}: \`${rawFrag.trim()}\``,
					start: at.start,
					end: at.end,
					clauseIndex: c.index,
					kind,
				})
			}
		}
		for (const v of Object.values(n)) {
			if (Array.isArray(v)) for (const x of v) walk(x, node)
			else if (v !== null && typeof v === 'object') walk(v, node)
		}
	}
	walk(ast, null)
}
