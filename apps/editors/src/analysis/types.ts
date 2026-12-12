/**
 * Host-neutral structured type handles for LQ editor analysis.
 *
 * Lazy, cycle-guarded type graph shared by the TypeScript adapter and the
 * schema-only adapter. No Node/VSCode/TS imports here — browser safe.
 */

export type LqTypeKind =
	| 'unknown'
	| 'scalar'
	| 'literal'
	| 'object'
	| 'collection'
	| 'union'
	| 'nullable'
	| 'grouping'

export interface LqPropertyDecl {
	name: string
	type: LqTypeHandle
	/** Opaque identity: declaration file + offsets or synthetic key. */
	identity: string
	/** Provenance: source property vs synthetic projection output. */
	provenance: 'source' | 'synthetic'
}

export interface LqTypeSnapshot {
	kind: LqTypeKind
	display: string
	nullable: boolean
}

let nextId = 1

export class LqTypeHandle {
	readonly id: number
	readonly kind: LqTypeKind
	readonly display: string
	readonly provenance: 'source' | 'synthetic' | 'unknown'
	readonly identity: string | null
	private members: Map<string, LqPropertyDecl> | null
	private deferred: (() => Map<string, LqPropertyDecl>) | null
	private element: LqTypeHandle | null
	private alternatives: LqTypeHandle[] | null
	private inner: LqTypeHandle | null
	private keyType: LqTypeHandle | null
	private elementType: LqTypeHandle | null

	constructor(opts: {
		kind: LqTypeKind
		display: string
		provenance?: 'source' | 'synthetic' | 'unknown'
		identity?: string | null
		members?: Map<string, LqPropertyDecl> | null
		deferMembers?: (() => Map<string, LqPropertyDecl>) | null
		element?: LqTypeHandle | null
		alternatives?: LqTypeHandle[] | null
		inner?: LqTypeHandle | null
		keyType?: LqTypeHandle | null
		elementType?: LqTypeHandle | null
	}) {
		this.id = nextId++
		this.kind = opts.kind
		this.display = opts.display
		this.provenance = opts.provenance ?? 'unknown'
		this.identity = opts.identity ?? null
		this.members = opts.members ?? null
		this.deferred = opts.deferMembers ?? null
		this.element = opts.element ?? null
		this.alternatives = opts.alternatives ?? null
		this.inner = opts.inner ?? null
		this.keyType = opts.keyType ?? null
		this.elementType = opts.elementType ?? null
	}

	private resolvedMembers(): Map<string, LqPropertyDecl> | null {
		if (this.members) return this.members
		if (this.deferred) {
			try {
				this.members = this.deferred()
			} catch {
				this.members = new Map()
			}
			return this.members
		}
		return null
	}

	snapshot(): LqTypeSnapshot {
		return { kind: this.kind, display: this.display, nullable: this.kind === 'nullable' }
	}
	isUnknown(): boolean {
		return this.kind === 'unknown'
	}
	memberNames(): string[] {
		if (this.kind !== 'object') return []
		return [...(this.resolvedMembers()?.keys() ?? [])]
	}
	lookupMember(name: string): LqPropertyDecl | null {
		if (this.kind !== 'object') return null
		return this.resolvedMembers()?.get(name) ?? null
	}
	collectionElement(): LqTypeHandle | null {
		if (this.kind === 'collection') return this.element
		return null
	}
	unionAlternatives(): LqTypeHandle[] {
		if (this.kind === 'union') return this.alternatives ? [...this.alternatives] : []
		return []
	}
	nullableInner(): LqTypeHandle | null {
		if (this.kind === 'nullable') return this.inner
		return null
	}
	groupKey(): LqTypeHandle | null {
		if (this.kind === 'grouping') return this.keyType
		return null
	}
	groupElement(): LqTypeHandle | null {
		if (this.kind === 'grouping') return this.elementType
		return null
	}
}

export function unknownType(display = 'unknown'): LqTypeHandle {
	return new LqTypeHandle({ kind: 'unknown', display, provenance: 'unknown' })
}
export function scalarType(display: string): LqTypeHandle {
	return new LqTypeHandle({ kind: 'scalar', display, provenance: 'source' })
}
export function literalType(display: string): LqTypeHandle {
	return new LqTypeHandle({ kind: 'literal', display, provenance: 'source' })
}

export function objectTypeHandles(
	members: ReadonlyMap<
		string,
		{ type: LqTypeHandle; identity?: string; provenance?: 'source' | 'synthetic' }
	>,
	opts?: { display?: string }
): LqTypeHandle {
	const map = new Map<string, LqPropertyDecl>()
	for (const [name, m] of members) {
		map.set(name, {
			name,
			type: m.type,
			identity: m.identity ?? `symbol:${name}`,
			provenance: m.provenance ?? 'source',
		})
	}
	const display = opts?.display ?? `object{${[...members.keys()].join(', ') || 'unknown'}}`
	return new LqTypeHandle({ kind: 'object', display, members: map, provenance: 'source' })
}
export function collectionType(element: LqTypeHandle): LqTypeHandle {
	return new LqTypeHandle({
		kind: 'collection',
		display: `${element.display}[]`,
		element,
		provenance: element.provenance,
	})
}
export function unionType(alternatives: LqTypeHandle[]): LqTypeHandle {
	const flat: LqTypeHandle[] = []
	for (const a of alternatives) {
		if (a.kind === 'union') flat.push(...a.unionAlternatives())
		else flat.push(a)
	}
	if (flat.length === 0) return unknownType()
	if (flat.length === 1) return flat[0]
	return new LqTypeHandle({
		kind: 'union',
		display: flat.map((a) => a.display).join(' | '),
		alternatives: flat,
		provenance: 'source',
	})
}
export function nullableType(inner: LqTypeHandle): LqTypeHandle {
	if (inner.kind === 'nullable') return inner
	if (inner.kind === 'unknown') return inner
	return new LqTypeHandle({
		kind: 'nullable',
		display: `${inner.display} | null`,
		inner,
		provenance: inner.provenance,
	})
}
export function groupingType(key: LqTypeHandle, element: LqTypeHandle): LqTypeHandle {
	const members = new Map<string, LqPropertyDecl>()
	const h = new LqTypeHandle({
		kind: 'grouping',
		display: `group<key: ${key.display}>`,
		keyType: key,
		elementType: element,
		provenance: 'source',
		members,
	})
	members.set('key', { name: 'key', type: key, identity: 'grouping:key', provenance: 'source' })
	return h
}
function unwrapNullable(h: LqTypeHandle): LqTypeHandle {
	if (h.kind === 'nullable') return h.nullableInner() ?? h
	return h
}
export function resolvePath(
	root: LqTypeHandle,
	segments: string[],
	opts?: { maxDepth?: number }
): { type: LqTypeHandle; nullable: boolean; unknownAt: number | null } {
	const maxDepth = opts?.maxDepth ?? 12
	let cur = root
	let nullable = cur.kind === 'nullable'
	if (nullable && cur.nullableInner()) cur = cur.nullableInner() as LqTypeHandle
	const seen = new Set<number>([root.id])
	for (let i = 0; i < segments.length; i++) {
		if (i >= maxDepth) return { type: unknownType(), nullable, unknownAt: i }
		const seg = segments[i]
		if (cur.kind === 'nullable') {
			nullable = true
			const inner = cur.nullableInner()
			if (!inner) return { type: unknownType(), nullable, unknownAt: i }
			cur = inner
		}
		if (cur.kind === 'union') {
			const alts = cur.unionAlternatives().filter((a) => a.kind !== 'unknown')
			if (alts.some((a) => a.kind === 'nullable')) nullable = true
			const nonNull = alts.map((a) => unwrapNullable(a)).filter((a) => a.kind !== 'unknown')
			if (nonNull.length === 0) return { type: unknownType(), nullable, unknownAt: i }
			const first = nonNull[0]
			if (first.kind !== 'object') return { type: unknownType(), nullable, unknownAt: i }
			const ok = first.memberNames().filter((m) => nonNull.every((a) => a.lookupMember(m) !== null))
			if (!ok.includes(seg)) return { type: unknownType(), nullable, unknownAt: i }
			const results: LqTypeHandle[] = []
			for (const a of nonNull) {
				const decl = a.lookupMember(seg)
				if (decl) results.push(decl.type)
			}
			cur = results.length === 1 ? results[0] : unionType(results)
			seen.add(cur.id)
			continue
		}
		if (cur.kind === 'grouping') {
			if (seg === 'key') {
				cur = cur.groupKey() ?? unknownType()
				continue
			}
			return { type: unknownType(), nullable, unknownAt: i }
		}
		if (cur.kind === 'collection') return { type: unknownType(), nullable, unknownAt: i }
		if (cur.kind !== 'object') return { type: unknownType(), nullable, unknownAt: i }
		const decl = cur.lookupMember(seg)
		if (!decl) return { type: unknownType(), nullable, unknownAt: i }
		cur = decl.type
		if (cur.kind === 'nullable') nullable = true
		seen.add(cur.id)
	}
	return { type: cur, nullable, unknownAt: null }
}
export function unionSharedMembers(h: LqTypeHandle): string[] {
	if (h.kind === 'nullable') {
		const inner = h.nullableInner()
		if (!inner) return []
		return unionSharedMembers(inner)
	}
	if (h.kind !== 'union') return h.memberNames()
	const alts = h.unionAlternatives().filter((a) => a.kind !== 'unknown')
	const nonNull = alts.map((a) => unwrapNullable(a)).filter((a) => a.kind !== 'unknown')
	if (nonNull.length === 0) return []
	const first = nonNull[0]
	if (first.kind !== 'object') return []
	return first.memberNames().filter((m) => nonNull.every((a) => a.lookupMember(m) !== null))
}
export function displayWithNullability(h: LqTypeHandle, nullable: boolean): string {
	if (nullable && h.kind !== 'nullable' && h.kind !== 'unknown' && !h.display.includes('null')) {
		return `${h.display} | null`
	}
	return h.display
}
