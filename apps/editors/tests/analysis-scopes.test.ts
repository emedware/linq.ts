import { expect } from 'chai'
import { analyzeQuery } from '../src/analysis/index'
import { schemaElementResolver } from '../src/analysis/schema'
import { buildScopeGraph } from '../src/analysis/scopes'
import {
	collectionType,
	nullableType,
	objectTypeHandles,
	resolvePath,
	scalarType,
	unionType,
} from '../src/analysis/types'

const users = objectTypeHandles(
	new Map([
		['name', { type: scalarType('string') }],
		['age', { type: scalarType('number') }],
		['address', { type: objectTypeHandles(new Map([['city', { type: scalarType('string') }]])) }],
	])
)
const resolve = schemaElementResolver(
	new Map([[0, { kind: 'array', element: { kind: 'object', members: {} } }]])
)

describe('analysis structured types (1.1)', () => {
	it('resolves nested objects without display-string parsing', () => {
		const r = resolvePath(users, ['address', 'city'])
		expect(r.unknownAt).to.equal(null)
		expect(r.type.display).to.equal('string')
	})
	it('keeps unknown local for one bad field', () => {
		const r = resolvePath(users, ['address', 'zippy'])
		expect(r.unknownAt).to.equal(1)
	})
	it('handles unions with shared members only', () => {
		const u = unionType([
			users,
			objectTypeHandles(new Map([['name', { type: scalarType('string') }]])),
		])
		expect(resolvePath(u, ['name']).unknownAt).to.equal(null)
		expect(resolvePath(u, ['age']).unknownAt).to.equal(0)
	})
	it('retains nullability in displays', () => {
		const n = nullableType(users)
		const r = resolvePath(n, ['name'])
		expect(r.nullable).to.equal(true)
		expect(r.type.display).to.equal('string')
	})
	it('bounds recursive types', () => {
		const rec: Map<string, { type: ReturnType<typeof scalarType> }> = new Map()
		const holder = objectTypeHandles(rec)
		// Self-reference via manual cycle.
		;(rec as Map<string, { type: typeof holder }>).set('child', { type: holder as never })
		const r = resolvePath(holder, ['child', 'child', 'child', 'name'])
		expect(r.type).to.not.equal(null)
	})
	it('builds scopes for from/let with declaration-before-use', () => {
		const schemas = new Map([
			[
				0,
				{
					kind: 'array',
					element: {
						kind: 'object',
						members: {
							items: {
								kind: 'array',
								element: {
									kind: 'object',
									members: { label: { kind: 'scalar', display: 'string' } },
								},
							},
						},
					},
				} as const,
			],
		])
		const rr = schemaElementResolver(schemas as never)
		const body = 'from u in ${users} from item in u.items let label = item.label select label'
		const g = buildScopeGraph(body, (i) => {
			if (i === 0) {
				const el = rr(0)
				return el ? (el.collectionElement() ?? el) : null
			}
			return null
		})
		expect(g).to.not.equal(null)
		const a = analyzeQuery(body, (i) => {
			if (i === 0) {
				const el = rr(0)
				return el ? (el.collectionElement() ?? el) : null
			}
			return null
		})
		expect(a?.visibleAtClause(2)).to.include('u')
		expect(a?.visibleAtClause(4)).to.include.members(['u', 'item', 'label'])
	})
	it('retains collection element types', () => {
		const el = collectionType(scalarType('number')).collectionElement()
		expect(el?.display).to.equal('number')
	})
	it('completes nested paths with identifier-only replacement', () => {
		const body = 'from u in ${users} where u.address.ci select u'
		const schemas = new Map([
			[
				0,
				{
					kind: 'array',
					element: {
						kind: 'object',
						members: {
							address: { kind: 'object', members: { city: { kind: 'scalar', display: 'string' } } },
						},
					},
				} as const,
			],
		])
		const rr = schemaElementResolver(schemas as never)
		const a = analyzeQuery(body, (i) => {
			if (i === 0) {
				const el = rr(0)
				return el ? (el.collectionElement() ?? el) : null
			}
			return null
		})
		const at = body.indexOf('u.address.ci') + 'u.address.ci'.length
		const completions = a?.completeAt(at)
		expect(completions?.map((c) => c.name)).to.include('city')
		expect(body.slice(completions?.[0].replacementStart, completions?.[0].replacementEnd)).to.equal(
			'ci'
		)
	})
	it('completes nested union paths with shared members only', () => {
		const schemas = new Map([
			[
				0,
				{
					kind: 'array',
					element: {
						kind: 'union',
						alternatives: [
							{
								kind: 'object',
								members: {
									child: {
										kind: 'object',
										members: {
											a: { kind: 'scalar', display: 'number' },
											both: { kind: 'scalar', display: 'number' },
										},
									},
								},
							},
							{
								kind: 'object',
								members: {
									child: {
										kind: 'object',
										members: {
											b: { kind: 'scalar', display: 'number' },
											both: { kind: 'scalar', display: 'number' },
										},
									},
								},
							},
						],
					},
				} as const,
			],
		])
		const rr = schemaElementResolver(schemas as never)
		const body = 'from u in ${users} where u.child. select u'
		const a = analyzeQuery(body, (i) => rr(i) as never)
		const at = body.indexOf('u.child.') + 'u.child.'.length
		const completions = a?.completeAt(at)?.map((c) => c.name) ?? []
		expect(completions).to.include('both')
		expect(completions).to.not.include('a')
		expect(completions).to.not.include('b')
	})
	void resolve
})
