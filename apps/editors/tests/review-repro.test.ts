import { expect } from 'chai'
import { analyzeQuery } from '../src/analysis/index'
import { type SchemaNode, schemaElementResolver } from '../src/analysis/schema'
import { buildScopeGraph } from '../src/analysis/scopes'
import { resolvePath } from '../src/analysis/types'
import { checkSingleFromTemplate, type ElementResolver } from '../src/typecheck'

const usersSchema = {
	kind: 'object',
	members: {
		name: { kind: 'scalar', display: 'string' },
		address: { kind: 'object', members: { city: { kind: 'scalar', display: 'string' } } },
	},
} as const

function resolverFor(extra?: ReadonlyMap<number, SchemaNode>): ElementResolver {
	const rr = schemaElementResolver(
		new Map([[0, { kind: 'array', element: usersSchema } as never], ...(extra ?? [])])
	)
	return ((i: number) => {
		const t = rr(i)
		if (!t) return null
		const inner = t.collectionElement() ?? t
		const m = new Map<string, string>()
		for (const n of inner.memberNames()) {
			const d = inner.lookupMember(n)
			if (d) m.set(n, d.type.display)
		}
		return m
	}) as ElementResolver
}

describe('review reproductions P1-P2', () => {
	it('P1: let alias member checking (from u in ${users} let v = u select v.nope)', () => {
		const diags = checkSingleFromTemplate(
			'from u in ${users} let v = u select v.nope',
			resolverFor()
		)
		expect(diags.map((d) => d.message).join('\n')).to.match(/v\.nope/)
	})
	it('P1: unresolved join does not suppress later known errors', () => {
		const body = 'from u in ${users} join d in ${missing} on u.x equals d.y where u.nope select u'
		const schemas = new Map<number, never>([[0, { kind: 'array', element: usersSchema } as never]])
		const rr = schemaElementResolver(schemas)
		const rich = (i: number): ReturnType<ReturnType<typeof schemaElementResolver>> => {
			const t = rr(i)
			return t ? (t.collectionElement() ?? t) : null
		}
		const diags = checkSingleFromTemplate(body, resolverFor(), rich as never)
		expect(diags.map((d) => d.message).join('\n')).to.match(/u\.nope/)
	})
	it('P2: analyzeQuery diagnostics API returns member errors', () => {
		const a = analyzeQuery('from u in ${users} where u.nope select u', (i: number) => {
			const rr = schemaElementResolver(
				new Map([[0, { kind: 'array', element: usersSchema } as never]])
			)
			return rr(i)
		})
		expect(a?.diagnostics().length ?? 0).to.be.greaterThan(0)
	})
	it('P2: additional ${} placeholder source resolves', () => {
		const g = buildScopeGraph('from u in ${users} from x in ${other} select x', (i: number) => {
			const rr = schemaElementResolver(
				new Map([
					[0, { kind: 'array', element: usersSchema } as never],
					[
						1,
						{
							kind: 'array',
							element: { kind: 'object', members: { deep: { kind: 'scalar', display: 'number' } } },
						} as never,
					],
				])
			)
			const t = rr(i)
			return t ? (t.collectionElement() ?? t) : null
		})
		const xb = g?.bindings.find((b) => b.name === 'x')
		expect(xb?.type.isUnknown()).to.equal(false)
		expect(xb?.type.lookupMember('deep')?.type.display).to.equal('number')
	})
	it('P2: recursive schema exposes members', () => {
		const node: { kind: string; members: Record<string, unknown> } = { kind: 'object', members: {} }
		node.members.next = node
		node.members.value = { kind: 'scalar', display: 'number' }
		const rr = schemaElementResolver(new Map([[0, { kind: 'array', element: node as never }]]))
		const t = rr(0)
		const inner = t?.collectionElement() ?? t
		const r = resolvePath(inner as never, ['next', 'value'])
		expect(r.unknownAt).to.equal(null)
		expect(r.type.display).to.equal('number')
	})
})
