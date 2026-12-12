/**
 * Schema-only adapter: build host-neutral handles from plain schemas.
 * Browser safe. No compiler objects.
 */
import {
	collectionType,
	type LqPropertyDecl,
	LqTypeHandle,
	nullableType,
	scalarType,
	unionType,
	unknownType,
} from './types'

export type SchemaNode =
	| { kind: 'scalar'; display: string }
	| { kind: 'literal'; display: string }
	| { kind: 'object'; members: Record<string, SchemaNode>; display?: string }
	| { kind: 'array'; element: SchemaNode }
	| { kind: 'union'; alternatives: SchemaNode[] }
	| { kind: 'nullable'; inner: SchemaNode }
	| { kind: 'unknown'; display?: string }

export function typeFromSchema(
	node: SchemaNode,
	seen = new Map<object, LqTypeHandle>()
): LqTypeHandle {
	if (typeof node !== 'object' || node === null) return unknownType()
	if (seen.has(node)) return seen.get(node) as LqTypeHandle
	switch (node.kind) {
		case 'scalar':
			return scalarType(node.display)
		case 'literal':
			return scalarType(node.display)
		case 'unknown':
			return unknownType(node.display ?? 'unknown')
		case 'array': {
			const el = typeFromSchema(node.element, seen)
			return collectionType(el)
		}
		case 'union':
			return unionType(node.alternatives.map((a) => typeFromSchema(a, seen)))
		case 'nullable':
			return nullableType(typeFromSchema(node.inner, seen))
		case 'object': {
			// Recursion-safe: the holder is registered BEFORE children
			// resolve and fills its members lazily on first lookup, so a
			// recursive `next` reference sees the populated handle.
			const entries = Object.entries(node.members)
			let holder: LqTypeHandle | null = null
			const pending: { name: string; node: SchemaNode }[] = entries.map(([name, child]) => ({
				name,
				node: child,
			}))
			holder = new LqTypeHandle({
				kind: 'object',
				display: node.display ?? `object{${entries.map(([k]) => k).join(', ') || 'unknown'}}`,
				provenance: 'source',
				deferMembers: () => {
					const map = new Map<string, LqPropertyDecl>()
					for (const p of pending) {
						map.set(p.name, {
							name: p.name,
							type: typeFromSchema(p.node, seen),
							identity: `symbol:${p.name}`,
							provenance: 'source',
						})
					}
					pending.length = 0
					return map
				},
			})
			seen.set(node, holder)
			return holder
		}
		default:
			return unknownType()
	}
}

/** Element lookup for `in ${i}` placeholders backed by a schema table. */
export function schemaElementResolver(
	schemas: ReadonlyMap<number, SchemaNode>
): (i: number) => LqTypeHandle | null {
	return (i: number) => {
		const s = schemas.get(i)
		if (!s) return null
		return typeFromSchema(s)
	}
}
