/**
 * TypeScript type adapter: request-local resolution to host-neutral handles.
 * Keeps compiler objects inside; callers only see handles + identities.
 */

import { countPhase } from '../cache'
import type { TsCheckerLike, TsProgramLike, TsSymbolLike, TsTypeLike } from './tsTypes'
import {
	collectionType,
	type LqTypeHandle,
	nullableType,
	objectTypeHandles,
	scalarType,
	unionType,
	unknownType,
} from './types'

export interface TsAdapter {
	elementHandle(placeholderIndex: number): LqTypeHandle | null
	memberIdentity(bindingName: string, member: string): string | null
}
function deepestAt(root: unknown, pos: number): unknown | undefined {
	let best: unknown | undefined
	const contains = (n: unknown): boolean => {
		try {
			const s = (n as { getStart?: () => number }).getStart?.()
			const e = (n as { getEnd?: () => number }).getEnd?.()
			return typeof s === 'number' && typeof e === 'number' && s <= pos && pos < e
		} catch {
			return false
		}
	}
	const visit = (n: unknown): void => {
		if (!contains(n)) return
		best = n
		try {
			;(n as { forEachChild?: (cb: (c: unknown) => void) => void }).forEachChild?.((c) => {
				if (contains(c)) visit(c)
			})
		} catch {
			/* ignore */
		}
	}
	visit(root)
	return best
}
function placeholderSpans(
	body: string,
	bodyStartAbs: number
): { index: number; s: number; e: number }[] {
	const out: { index: number; s: number; e: number }[] = []
	let i = 0
	let n = 0
	while (i < body.length) {
		if (body[i] === '$' && body[i + 1] === '{') {
			let depth = 1
			let j = i + 2
			while (j < body.length && depth > 0) {
				if (body[j] === '{') depth++
				else if (body[j] === '}') depth--
				j++
			}
			out.push({ index: n++, s: bodyStartAbs + i + 2, e: bodyStartAbs + j - 1 })
			i = j
		} else i++
	}
	return out
}
function declKey(sym: { name: string; declarations?: readonly unknown[] | undefined }): string {
	try {
		const ds = sym.declarations ?? []
		if (ds.length === 0) return `symbol:${sym.name}`
		const parts: string[] = []
		for (const d of ds) {
			const dd = d as {
				getSourceFile?: () => { fileName?: string } | undefined
				getStart?: () => number
				getEnd?: () => number
				pos?: number
				end?: number
			}
			let f = ''
			try {
				f = dd.getSourceFile?.()?.fileName ?? ''
			} catch {
				/* ignore */
			}
			let s = -1
			let e = -1
			try {
				const gs = dd.getStart?.()
				const ge = dd.getEnd?.()
				if (typeof gs === 'number') s = gs
				else if (typeof dd.pos === 'number') s = dd.pos
				if (typeof ge === 'number') e = ge
				else if (typeof dd.end === 'number') e = dd.end
			} catch {
				/* ignore */
			}
			parts.push(`${f}:${s}:${e}`)
		}
		return [...parts].sort().join('|')
	} catch {
		return `symbol:${sym.name}`
	}
}
const MAX_DEPTH = 8
function unionParts(t: TsTypeLike, checker: TsCheckerLike): TsTypeLike[] | null {
	try {
		if (checker.isUnionType?.(t)) return [...(checker.getUnionTypeParts?.(t) ?? [])]
	} catch {
		/* fall through */
	}
	try {
		const raw = (t as { types?: unknown }).types
		if (Array.isArray(raw) && raw.length > 1) return raw as TsTypeLike[]
	} catch {
		/* fall through */
	}
	return null
}
function isNullishDisplay(display: string): boolean {
	const b = display.trim()
	return b === 'null' || b === 'undefined' || b === 'void'
}
function fromTsType(
	t: TsTypeLike,
	checker: TsCheckerLike,
	depth: number,
	seen: Set<unknown>,
	render: (x: TsTypeLike) => string
): LqTypeHandle {
	if (depth > MAX_DEPTH) return unknownType()
	if (seen.has(t)) return unknownType('recursive')
	seen.add(t)
	try {
		// Union constituents first (before member enumeration): a union such
		// as `User | null` still exposes members via getPropertiesOfType on
		// some hosts, which would otherwise swallow the null alternative.
		const parts = unionParts(t, checker)
		if (parts && parts.length > 1) {
			const nonNull = parts.filter((p) => !isNullishDisplay(render(p)))
			if (nonNull.length === 0) return nullableType(scalarType('null'))
			const mapped = nonNull.map((p) => fromTsType(p, checker, depth + 1, new Set(seen), render))
			const inner = mapped.length === 1 ? mapped[0] : unionType(mapped)
			return nonNull.length === parts.length ? inner : nullableType(inner)
		}
		const display = render(t)
		if (checker.isArrayType?.(t)) {
			const el = checker.getElementTypeOfArrayType?.(t)
			if (el) return collectionType(fromTsType(el, checker, depth + 1, seen, render))
			return unknownType(display)
		}
		const args = checker.getTypeArguments?.(t) ?? []
		const target = (t as { target?: unknown }).target
		if (args.length === 1 && target !== undefined) {
			return collectionType(fromTsType(args[0], checker, depth + 1, seen, render))
		}
		// Apparent type for type parameters (generic instantiations): members
		// live on the constraint, not the parameter itself.
		let props: readonly TsSymbolLike[] = []
		try {
			props = checker.getPropertiesOfType?.(t) ?? []
		} catch {
			props = []
		}
		if (props.length === 0) {
			try {
				const apparent = checker.getApparentType?.(t)
				if (apparent && apparent !== (t as unknown)) {
					const ap = checker.getPropertiesOfType?.(apparent) ?? []
					if (ap.length > 0) return fromTsType(apparent, checker, depth + 1, new Set(seen), render)
				}
			} catch {
				/* keep scalar */
			}
		}
		if (props.length === 0) {
			if (display.includes('|'))
				return unionType(display.split('|').map((s) => scalarType(s.trim())))
			return scalarType(display)
		}
		const m = new Map<string, { type: LqTypeHandle; identity: string }>()
		// Lazy member types (optimise-lq-langserv 2.3): enumeration must not
		// render property types. Handles are created cheaply here; the
		// checker-backed type resolves on first lookupMember/memberNames
		// ACCESS of that property (not at enumeration time).
		//
		// Implementation: store a per-property thunk behind the handle map.
		// memberNames/lookupMember go through `objectTypeHandles`' snapshot,
		// so instead defer the expensive `fromTsType` recursion: each entry
		// holds a scalar placeholder whose display is replaced on lookup via
		// the handle cache below.
		const pending = new Map<string, { symbol: TsSymbolLike; declId: string }>()
		for (const p of props) {
			pending.set(p.name, { symbol: p, declId: declKey(p) })
		}
		// Seed cheap scalar placeholders so completion enumeration is O(1)
		// per member; real types materialize in lookupMember below.
		for (const [name, info] of pending) {
			m.set(name, { type: scalarType('unknown'), identity: info.declId })
		}
		const h = objectTypeHandles(m, { display })
		const origLookup = h.lookupMember.bind(h)
		const materialized = new Map<string, LqTypeHandle>()
		const materialize = (name: string): LqTypeHandle | null => {
			if (materialized.has(name)) return materialized.get(name) as LqTypeHandle
			const info = pending.get(name)
			if (!info) return origLookup(name)?.type ?? null
			const p = info.symbol
			let pt: TsTypeLike | undefined
			try {
				pt = checker.getTypeOfSymbol?.(p)
			} catch {
				pt = undefined
			}
			let out: LqTypeHandle
			if (pt && depth < MAX_DEPTH) {
				try {
					countPhase('memberRender')
					const nested = fromTsType(pt, checker, depth + 1, new Set(seen), render)
					out = withDisplay(nested, render(pt), checker)
				} catch {
					out = scalarType('unknown')
				}
			} else {
				out = scalarType('unknown')
			}
			materialized.set(name, out)
			return out
		}
		// Patch lookup to materialize on access. memberNames stays cheap
		// (placeholders only); unionSharedMembers/resolvePath trigger per-
		// property materialization through lookupMember. Completion `detail`
		// stays 'unknown' at list time; the details path resolves one member.
		;(h as { lookupMember: (n: string) => { type: LqTypeHandle } | null }).lookupMember = (
			name: string
		) => {
			const base = origLookup(name)
			if (!base) return null
			const real = materialize(name)
			if (!real) return base
			return { ...base, type: real }
		}
		return h
	} catch {
		return unknownType()
	}
}
function withDisplay(h: LqTypeHandle, display: string, checker?: TsCheckerLike): LqTypeHandle {
	if (h.display === display) return h
	if (h.kind === 'object') {
		const m = new Map<
			string,
			{ type: LqTypeHandle; identity: string; provenance: 'source' | 'synthetic' }
		>()
		for (const name of h.memberNames()) {
			const d = h.lookupMember(name)
			if (d) m.set(name, { type: d.type, identity: d.identity, provenance: 'source' })
		}
		return objectTypeHandles(m, { display })
	}
	if (h.kind === 'nullable') {
		const inner = h.nullableInner()
		if (inner)
			return nullableType(
				withDisplay(inner, display.replace(/\s*\|\s*null\s*$/, '').trim(), checker)
			)
		return h
	}
	if (h.kind === 'union' && checker) {
		// Already structured (e.g. from union constituents): keep member
		// structure, only refresh scalar leaves that render identically.
		if (!display.includes('|')) return h
	}
	return scalarType(display)
}
export function createTsAdapter(
	program: TsProgramLike | undefined,
	fileName: string,
	body: string,
	bodyStartAbs: number
): TsAdapter {
	let checker: TsCheckerLike | undefined
	let sf: unknown
	try {
		sf = (program as { getSourceFile?: (f: string) => unknown } | undefined)?.getSourceFile?.(
			fileName
		)
		checker = program?.getTypeChecker?.()
	} catch {
		checker = undefined
	}
	const spans = placeholderSpans(body, bodyStartAbs)
	const cache = new Map<number, LqTypeHandle | null>()
	const render = (t: TsTypeLike): string => {
		try {
			return checker?.typeToString?.(t) ?? 'unknown'
		} catch {
			return 'unknown'
		}
	}
	const elementHandle = (i: number): LqTypeHandle | null => {
		if (cache.has(i)) return cache.get(i) ?? null
		try {
			if (!checker || !sf) {
				cache.set(i, null)
				return null
			}
			const span = spans.find((s) => s.index === i)
			if (!span) {
				cache.set(i, null)
				return null
			}
			const node = deepestAt(sf, span.s)
			if (!node) {
				cache.set(i, null)
				return null
			}
			const t = checker.getTypeAtLocation?.(node)
			if (!t) {
				cache.set(i, null)
				return null
			}
			let el = t
			if (checker.isArrayType?.(t)) {
				const e = checker.getElementTypeOfArrayType?.(t)
				if (e) el = e
			} else {
				const args = checker.getTypeArguments?.(t) ?? []
				const target = (t as { target?: unknown }).target
				if (args.length === 1 && target !== undefined) el = args[0]
			}
			// Preserve declaration-backed property identity: the resolver keys
			// each property on its TypeScript symbol's declaration site, so
			// member lookup resolves through aliases, inherited declarations,
			// and generic instantiations (via the constraint's members).
			const h = fromTsType(el, checker, 0, new Set(), render)
			const out = collectionType(h)
			cache.set(i, out)
			return out
		} catch {
			return null
		}
	}
	const memberIdentity = (bindingName: string, member: string): string | null => {
		void bindingName
		void member
		return null
	}
	return { elementHandle, memberIdentity }
}
