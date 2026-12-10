import { from } from '@linq.ts/core'
import { from as syncFrom } from '@linq.ts/core/sync'
import { expect } from 'chai'
import { clearQueries, executedQueries, provider, type User } from '../../knex/tests/provider'
import * as emit from '../src/emit-read'
import * as emitSync from '../src/emit-read-sync'
import lq from '../src/index'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'
import { compileSource, validateSource } from '../src/plugin'

const rows = [
	{ department: 'HR', age: 25 },
	{ department: 'HR', age: 35 },
	{ department: 'IT', age: 28 },
	{ department: 'IT', age: 30 },
]
const filters = [
	"g.key === 'HR'",
	'g.count() > 1',
	"g.key === 'HR' && g.count() > 1",
	'g.sum(u => u.age) > 59',
	'g.where(u => u.age > 29).count() > 0',
	"g.count() > 1 where g.key === 'HR' where g.avg(u => u.age) >= 30",
]

function runtime(body: string, users: unknown): Promise<unknown[]> {
	return new Function('lq', 'users', `return lq\`${body}\`.toArray()`)(lq, users)
}

describe('LQ group HAVING runtime and compilation', () => {
	for (const predicate of filters) {
		it(`matches mem, sync and Knex for ${predicate}`, async () => {
			const body = `from u in \${users} group u by u.department into g where ${predicate} select { dept: g.key, n: g.count() }`
			const source = `const q = lq\`${body}\``
			expect(validateSource(source, 'having.ts')).to.deep.equal([])
			const [compiled] = compileSource(source, 'having.ts')
			const expected = await runtime(body, rows)
			expect(expected.length).to.be.greaterThan(0)
			const evaluate = (code: string, root: unknown, namespace: unknown) =>
				new Function('__emit', 'users', `return (${code}).toArray()`)(namespace, root)
			expect(await evaluate(compiled.code, rows, { ...emit, from })).to.deep.equal(expected)
			const [sync] = compileSource(source, 'having.ts', 'lq', { flavor: 'sync' })
			expect(await evaluate(sync.code, rows, { ...emitSync, from: syncFrom })).to.deep.equal(
				expected
			)
			const users = provider.from<User>('users')
			expect(await runtime(body, users)).to.deep.equal(expected)
			clearQueries()
			expect(await evaluate(compiled.code, users, { ...emit, from })).to.deep.equal(expected)
			expect(executedQueries).to.have.length(1)
		})
	}

	it('snapshots aggregate predicate placeholders in compiled queries', async () => {
		const source =
			'const q = lq`from u in ${users} group u by u.department into g where g.count() > ${min} select { dept: g.key }`'
		for (const users of [rows, provider.from<User>('users')]) {
			const [compiled] = compileSource(source, 'having.ts')
			const result = await new Function(
				'__emit',
				'users',
				`let min = 1; const q = (${compiled.code}); min = 99; return q.toArray()`
			)({ ...emit, from }, users)
			expect(result).to.deep.equal([{ dept: 'HR' }, { dept: 'IT' }])
		}
	})

	it('rejects unsupported group members with a named diagnostic', async () => {
		const body =
			'from u in ${users} group u by u.department into g where g.first().age > 1 select { dept: g.key }'
		expect(validateSource(`const q = lq\`${body}\``, 'having.ts').join(' ')).to.match(
			/Unsupported HAVING group member 'first'/
		)
	})
})
