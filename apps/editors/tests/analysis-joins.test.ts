import { expect } from 'chai'
import { enrichScopeGraph } from '../src/analysis/enrich'
import { analyzeQuery } from '../src/analysis/index'
import { schemaElementResolver } from '../src/analysis/schema'
import { buildScopeGraph } from '../src/analysis/scopes'

const userSchema = {
	kind: 'object',
	members: {
		name: { kind: 'scalar', display: 'string' },
		deptId: { kind: 'scalar', display: 'number' },
		age: { kind: 'scalar', display: 'number' },
	},
} as const
const deptSchema = {
	kind: 'object',
	members: {
		id: { kind: 'scalar', display: 'number' },
		name: { kind: 'scalar', display: 'string' },
	},
} as const

function resolver() {
	const schemas = new Map([
		[0, { kind: 'array', element: userSchema } as never],
		[1, { kind: 'array', element: deptSchema } as never],
	])
	const rr = schemaElementResolver(schemas)
	return (i: number) => {
		const t = rr(i)
		if (!t) return null
		// Scopes expect collection handles for sources; elementHandle returns collection.
		return t
	}
}

describe('analysis clause scopes (2.1-2.5)', () => {
	it('exposes join keys with runtime-permitted envs', () => {
		const body = 'from u in ${users} join d in ${depts} on u.deptId equals d.id select u'
		const g = buildScopeGraph(body, resolver())
		expect(g).to.not.equal(null)
		const join = g?.clauses.find((c) => c.kind === 'join')
		expect(join?.before.map((b) => b.name)).to.deep.equal(['u'])
		expect(join?.after.map((b) => b.name)).to.deep.equal(['u', 'd'])
		expect(join?.keyEnvs?.on.map((b) => b.name)).to.deep.equal(['u'])
		expect(join?.keyEnvs?.equals.map((b) => b.name)).to.deep.equal(['d'])
	})
	it('hides consumed join var after group join, keeps outer + collection', () => {
		const body =
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into matches select { n: u.name }'
		const g = buildScopeGraph(body, resolver())
		const join = g?.clauses.find((c) => c.kind === 'join')
		expect(join?.after.map((b) => b.name)).to.deep.equal(['u', 'matches'])
		const sel = g?.clauses.find((c) => c.kind === 'select')
		expect(sel?.before.map((b) => b.name)).to.not.include('d')
		expect(sel?.before.map((b) => b.name)).to.include.members(['u', 'matches'])
	})
	it('resets scope on select into and isolates reused names', () => {
		const body = 'from u in ${users} select { title: u.name } into row where row.title select row'
		const g = buildScopeGraph(body, resolver())
		if (g) enrichScopeGraph(g)
		const where = g?.clauses.find((c) => c.kind === 'where')
		expect(where?.before.map((b) => b.name)).to.deep.equal(['row'])
		const rowB = g?.bindings.find((b) => b.name === 'row')
		const uB = g?.bindings.find((b) => b.name === 'u')
		expect(rowB?.id).to.not.equal(uB?.id)
		// Repeated continuation: second into resets again.
		const body2 = 'from u in ${users} select u into a select a into b select b'
		const g2 = buildScopeGraph(body2, resolver())
		const last = g2?.clauses.filter((c) => c.kind === 'select').pop()
		expect(last?.before.map((b) => b.name)).to.deep.equal(['b'])
	})
	it('models grouping key/element and aggregates', () => {
		const body =
			'from u in ${users} group u by u.deptId into g select { dept: g.key, n: g.count() }'
		const a = analyzeQuery(body, resolver())
		expect(a?.visibleAtClause(3)).to.deep.equal(['g'])
		const hoverAt = body.indexOf('g.key') + 2
		const h = a?.hoverAt(hoverAt)
		expect(h?.label ?? '').to.contain('number')
	})
	it('models DefaultIfEmpty null extension', () => {
		const body =
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from x in g.DefaultIfEmpty() select x'
		const g = buildScopeGraph(body, resolver())
		const fromX = g?.clauses.filter((c) => c.kind === 'from').pop()
		const xb = fromX?.after.find((b) => b.name === 'x')
		expect(xb?.type.kind).to.equal('nullable')
	})
	it('infers object/receiver projections preserving known fields', () => {
		const body = 'from u in ${users} select { name: u.name, missing: bogus } into row select row'
		const a = analyzeQuery(body, resolver())
		const g = a?.graph
		if (g) enrichScopeGraph(g)
		const rowB = g?.bindings.find((b) => b.name === 'row')
		expect(rowB?.type.lookupMember('name')?.type.display).to.equal('string')
		expect(rowB?.type.lookupMember('missing')?.type.kind).to.equal('unknown')
	})
})
