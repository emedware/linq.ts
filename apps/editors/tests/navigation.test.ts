import { expect } from 'chai'
import { canonicalPropertyIdentity, collectBindings, collectReferences } from '../src/navigation'
import { analyzeTemplate } from '../src/typecheck'

const users = new Map<string, string>([
	['name', 'string'],
	['age', 'number'],
])
const resolveUsers = (i: number) => (i === 0 ? users : null)

describe('lq-editor identity-aware analysis (1.1/1.3)', () => {
	it('collects binding IDs with head declarations and exact spans', () => {
		const body = 'from u in ${users} where u.age > 0 select u'
		const a = analyzeTemplate(body, resolveUsers)
		expect(a).to.not.equal(null)
		if (!a) return
		const bindings = collectBindings(a)
		expect(bindings.map((b) => b.id)).to.deep.equal(['read:u'])
		const decl = bindings[0].declaration
		expect(decl).to.not.equal(null)
		if (!decl) return
		expect(body.slice(decl.start, decl.end)).to.equal('u')
		expect(decl.clauseIndex).to.equal(1)
	})

	it('binds both variables of source-driven writes', () => {
		const both = new Map<string, string>([['id', 'number']])
		const body =
			'update u in ${t} from s in ${src} on u.id equals s.id where s.id > 0 select { id: 1 }'
		const a = analyzeTemplate(body, (i) => (i <= 1 ? both : null))
		expect(a).to.not.equal(null)
		if (!a) return
		const ids = collectBindings(a).map((b) => b.id)
		expect(ids).to.include.members(['target:u', 'source:s'])
	})

	it('resolves canonical property identities and declines ambiguous families', () => {
		const same = {
			getSourceFile: () => ({ fileName: '/a.ts' }),
			getStart: () => 10,
			getEnd: () => 14,
		}
		const single = canonicalPropertyIdentity(
			{ name: 'name', typeString: 'string', symbol: { declarations: [same] } },
			{},
			'/a.ts'
		)
		expect(single.ambiguous).to.equal(false)
		expect(single.canonicalKey).to.contain('/a.ts')
		const other = {
			getSourceFile: () => ({ fileName: '/b.ts' }),
			getStart: () => 10,
			getEnd: () => 14,
		}
		const ambiguous = canonicalPropertyIdentity(
			{ name: 'name', typeString: 'string', symbol: { declarations: [same, other] } },
			{},
			'/a.ts'
		)
		expect(ambiguous.ambiguous).to.equal(true)
		expect(ambiguous.canonicalKey).to.contain('/a.ts')
		expect(ambiguous.canonicalKey).to.contain('/b.ts')
		// Alias targets resolve through the checker.
		const aliased = canonicalPropertyIdentity(
			{ name: 'name', typeString: 'string', symbol: { declarations: [] } },
			{ getAliasedSymbol: () => ({ declarations: [same] }) },
			'/a.ts'
		)
		expect(aliased.canonicalKey).to.contain('/a.ts')
		// Unrelated same-spelled fields never share a key.
		const unrelated = canonicalPropertyIdentity(
			{ name: 'name', typeString: 'string', symbol: { declarations: [other] } },
			{},
			'/b.ts'
		)
		expect(unrelated.canonicalKey).to.not.equal(single.canonicalKey)
	})

	it('classifies receiver shorthand, read aliases, and write target keys separately', () => {
		const recv = analyzeTemplate('from u in ${users} select u.{ age, name }', resolveUsers)
		expect(recv).to.not.equal(null)
		if (!recv) return
		const recvRefs = collectReferences(recv)
		const shorthand = recvRefs.filter((r) => r.role === 'receiver-shorthand')
		expect(shorthand.map((r) => r.member).sort()).to.deep.equal(['age', 'name'])
		expect(shorthand[0].outputKey).to.equal(shorthand[0].member)
		// Exact original spans: the shorthand token text matches.
		for (const r of shorthand) {
			expect(recv.body.slice(r.start, r.end)).to.equal(r.member)
		}
		const alias = analyzeTemplate('from u in ${users} select { label: u.name }', resolveUsers)
		expect(alias).to.not.equal(null)
		if (!alias) return
		const aliasRefs = collectReferences(alias)
		const aliases = aliasRefs.filter((r) => r.role === 'read-output-alias')
		expect(aliases.map((r) => r.outputKey)).to.deep.equal(['label'])
		// Read aliases never carry member identity.
		expect(aliases.every((r) => r.identityKey === null)).to.equal(true)
		const write = analyzeTemplate('update u in ${t} select { age: 1 }', (i) =>
			i === 0 ? users : null
		)
		expect(write).to.not.equal(null)
		if (!write) return
		const writeRefs = collectReferences(write)
		expect(
			writeRefs.filter((r) => r.role === 'write-target-key').map((r) => r.outputKey)
		).to.deep.equal(['age'])
		// Direct members keep member identity hooks.
		const withId = collectReferences(recv, { identityFor: () => 'User:name@/a.ts:10:14' })
		expect(
			withId.find((r) => r.role === 'direct-member')?.identityKey ??
				withId.find((r) => r.role === 'receiver-shorthand')?.identityKey
		).to.equal('User:name@/a.ts:10:14')
	})
})
