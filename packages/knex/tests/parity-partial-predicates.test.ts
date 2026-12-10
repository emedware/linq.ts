import '@linq.ts/core/mem-order'
import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayStaff, arrayUsers } from './parity-fixture'
import { clearQueries, executedQueries, provider, type SalaryUser, type User } from './provider'

describe('query-language-parity: partial predicates (knex)', () => {
	beforeEach(() => {
		clearQueries()
	})
	it('where/count/any/all/first/single/last + defaults + capture', async () => {
		const w = await provider
			.from<User>('users')
			.where({ department: 'HR' })
			.orderBy((u) => u.id)
			.toArray()
		const wl = await fromArray(arrayUsers)
			.where({ department: 'HR' })
			.orderBy((u) => u.id)
			.toArray()
		expect(w).to.deep.equal(wl)
		expect(
			await provider.from<User>('users').where({ department: 'HR', age: undefined }).count()
		).to.equal(2)
		expect(await provider.from<User>('users').where({}).count()).to.equal(4)
		const n = await provider
			.from<SalaryUser>('staff')
			.where({ managerId: null })
			.orderBy((u) => u.id)
			.toArray()
		const nl = await fromArray(arrayStaff).where({ managerId: null }).toArray()
		expect(n).to.deep.equal(nl)
		expect((await provider.from<User>('users').first({ department: 'IT' })).name).to.equal('Bob')
		expect((await provider.from<User>('users').last({ department: 'IT' })).name).to.equal('David')
		expect((await provider.from<User>('users').single({ name: 'Bob' })).id).to.equal(2)
		expect(await provider.from<User>('users').firstOrDefault({ name: 'Nobody' })).to.equal(null)
		const fb = { id: 9, name: 'Fallback', age: 1, department: 'X' }
		expect(await provider.from<User>('users').firstOrDefault({ name: 'Nobody' }, fb)).to.equal(fb)
		expect(await provider.from<User>('users').any({ department: 'HR' })).to.equal(true)
		expect(await provider.from<User>('users').all({ department: 'HR' })).to.equal(false)
		expect(await provider.from<User>('users').all({})).to.equal(true)
		expect(await provider.from<User>('users').count({ department: 'HR' })).to.equal(2)
		expect(await provider.from<User>('users').longCount({ age: 30 })).to.equal(1)
		expect(await provider.from<SalaryUser>('staff').all({ managerId: 1 })).to.equal(false)
		const ex = { department: 'HR' }
		const q = provider.from<User>('users').where(ex)
		ex.department = 'IT'
		expect(await q.count()).to.equal(2)
	})
	it('structured values reject; dotted names stay literal; toSQL has no I/O', async () => {
		expect(() =>
			provider.from<User>('users').where({ department: ['HR'] } as unknown as Partial<User>)
		).to.throw('Unsupported partial')
		const sql = (
			provider
				.from<User>('users')
				.where({ 'weird.col': 1 } as unknown as Partial<User>) as unknown as {
				toSQL(): { sql: string }
			}
		).toSQL()
		expect(sql.sql).to.not.include('`weird`.`col`')
		clearQueries()
		;(
			provider.from<User>('users').where({ department: 'HR' }) as unknown as { toSQL(): unknown }
		).toSQL()
		expect(executedQueries).to.have.length(0)
	})
})
