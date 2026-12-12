/**
 * Bounded expression inference over Acorn nodes.
 */
import { parse } from 'acorn'
import { OPAQUE_PLACEHOLDER } from './diagnostics'
import type { ScopeBinding } from './scopes'
import {
	type LqTypeHandle,
	nullableType,
	objectTypeHandles,
	scalarType,
	unionType,
	unknownType,
} from './types'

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

function lowerPlaceholders(s: string): string {
	return s.replace(/\0\d+\0/g, OPAQUE_PLACEHOLDER)
}
export interface InferCtx {
	bindings: ScopeBinding[]
}
function bindingByName(ctx: InferCtx, name: string): ScopeBinding | null {
	return ctx.bindings.find((b) => b.name === name) ?? null
}
function segsOf(node: unknown): { base: string; segs: string[] } | null {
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

export function inferExprType(fragment: string, ctx: InferCtx): LqTypeHandle {
	const lowered = lowerPlaceholders(fragment)
	let ast: unknown
	try {
		ast = parse(`(${lowered})`, { ecmaVersion: 2020 })
	} catch {
		return unknownType()
	}
	const body = (ast as { body?: unknown[] }).body
	const stmt = body?.[0] as { expression?: unknown } | undefined
	return inferNode(stmt?.expression ?? stmt, ctx)
}
function inferNode(node: unknown, ctx: InferCtx): LqTypeHandle {
	if (!node || typeof node !== 'object') return unknownType()
	const n = node as Record<string, unknown> & { type?: string }
	if (n.type === 'Literal') {
		const v = (n as { value?: unknown }).value
		if (typeof v === 'string') return scalarType('string')
		if (typeof v === 'number') return scalarType('number')
		if (typeof v === 'boolean') return scalarType('boolean')
		if (v === null) return nullableType(scalarType('null'))
		return unknownType()
	}
	if (n.type === 'Identifier') {
		const name = (n as { name?: string }).name
		// Opaque value placeholders are unknown, never bindings.
		if (!name || name === OPAQUE_PLACEHOLDER || JS_GLOBALS.has(name)) return unknownType()
		return bindingByName(ctx, name)?.type ?? unknownType()
	}
	if (n.type === 'MemberExpression') {
		if ((n as { computed?: boolean }).computed === true) return unknownType()
		const info = segsOf(node)
		if (!info) return unknownType()
		const b = bindingByName(ctx, info.base)
		if (!b) return unknownType()
		let cur = b.type
		for (const s of info.segs) {
			if (cur.kind === 'nullable') cur = cur.nullableInner() ?? unknownType()
			if (cur.kind === 'union') {
				const alts = cur.unionAlternatives().filter((a) => a.kind !== 'unknown')
				const nn = alts.map((a) => (a.kind === 'nullable' ? (a.nullableInner() ?? a) : a))
				const ok = nn.filter((a) => a.kind === 'object' && a.lookupMember(s))
				if (ok.length === 0) return unknownType()
				const rs = ok.map((a) => (a.lookupMember(s) as { type: LqTypeHandle }).type)
				cur = rs.length === 1 ? rs[0] : unionType(rs)
				continue
			}
			if (cur.kind === 'grouping') {
				if (s === 'key') {
					cur = cur.groupKey() ?? unknownType()
					continue
				}
				return unknownType()
			}
			if (cur.kind !== 'object') return unknownType()
			const decl = cur.lookupMember(s)
			if (!decl) return unknownType()
			cur = decl.type
		}
		return cur
	}
	if (n.type === 'ObjectExpression') {
		const props = n.properties as unknown[] | undefined
		if (!props) return unknownType()
		const m = new Map<string, { type: LqTypeHandle; provenance: 'synthetic' }>()
		for (const p of props) {
			const pr = p as { type?: string; key?: unknown; value?: unknown; computed?: boolean }
			if (pr.type === 'SpreadElement') return unknownType()
			if (pr.type !== 'Property') return unknownType()
			let key: string | null = null
			const k = pr.key as { type?: string; name?: string; value?: unknown } | undefined
			if (!pr.computed && k?.type === 'Identifier') key = k.name ?? null
			else if (!pr.computed && k?.type === 'Literal' && typeof k.value === 'string') key = k.value
			if (!key) return unknownType()
			m.set(key, { type: inferNode(pr.value, ctx), provenance: 'synthetic' })
		}
		return objectTypeHandles(m)
	}
	if (n.type === 'CallExpression') {
		const info = segsOf((n as { callee?: unknown }).callee)
		if (info && info.segs.length === 1) {
			const agg = info.segs[0]
			if (['count', 'sum', 'avg', 'min', 'max'].includes(agg)) {
				const b = bindingByName(ctx, info.base)
				if (b && b.type.kind === 'grouping') return scalarType('number')
			}
		}
		return unknownType()
	}
	if (n.type === 'ConditionalExpression') {
		const cons = inferNode((n as { consequent?: unknown }).consequent, ctx)
		const alt = inferNode((n as { alternate?: unknown }).alternate, ctx)
		if (cons.kind === 'unknown') return alt
		if (alt.kind === 'unknown') return cons
		if (cons.display === alt.display) return cons
		return unionType([cons, alt])
	}
	return unknownType()
}
