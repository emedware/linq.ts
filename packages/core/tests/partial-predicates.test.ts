import '../src/mem-sequence'
import { expect } from 'chai'
import { from } from '../src/index'

const users = [
	{ id: 1, name: 'Ada', active: true, managerId: null as number | null },
	{ id: 2, name: 'Grace', active: false, managerId: 1 },
	{ id: 3, name: 'Ada', active: false, managerId: null },
]

describe('partial-object read predicates (memory)', () => {
	it('where: conjunction, undefined omission, null and empty matches', async () => {
		expect(
			await from(users).where({ name: 'Ada', active: true, id: undefined }).toArray()
		).to.have.length(1)
		expect(await from(users).where({}).toArray()).to.have.length(3)
		expect(await from(users).where({ id: undefined }).toArray()).to.have.length(3)
		expect(await from(users).where({ managerId: null }).toArray()).to.have.length(2)
		expect(await from(users).where({ managerId: null }).toArray()).to.deep.equal([
			users[0],
			users[2],
		])
	})
	it('first/single/last with partials; single rejects duplicates', async () => {
		expect((await from(users).first({ name: 'Ada' })).id).to.equal(1)
		expect((await from(users).last({ name: 'Ada' })).id).to.equal(3)
		expect((await from(users).single({ id: 2 })).name).to.equal('Grace')
		try {
			await from(users).single({ name: 'Ada' })
			expect.fail('should throw')
		} catch (e) {
			expect((e as Error).message).to.contain('more than one')
		}
	})
	it('OrDefault: missing results, fallback args, null predicates', async () => {
		expect(await from(users).firstOrDefault({ id: 99 })).to.equal(null)
		expect(await from(users).firstOrDefault({ id: 99 }, users[0])).to.equal(users[0])
		expect((await from(users).firstOrDefault(null))?.id).to.equal(1)
		expect(await from(users).singleOrDefault({ id: 99 }, users[1])).to.equal(users[1])
		expect(await from(users).lastOrDefault({ name: 'Nobody' })).to.equal(null)
		expect((await from(users).lastOrDefault({ name: 'Nobody' }, users[2]))?.id).to.equal(3)
	})
	it('any/all with partials incl. vacuity', async () => {
		expect(await from(users).any({ name: 'Ada' })).to.equal(true)
		expect(await from(users).any({ name: 'Nobody' })).to.equal(false)
		expect(await from(users).all({ active: true })).to.equal(false)
		expect(await from(users).all({})).to.equal(true)
		expect(await from([] as typeof users).any({})).to.equal(false)
		expect(await from([] as typeof users).all({})).to.equal(true)
	})
	it('count/longCount with partials and windows', async () => {
		expect(await from(users).count({ name: 'Ada' })).to.equal(2)
		expect(await from(users).longCount({ active: true })).to.equal(1)
		expect(await from(users).count()).to.equal(3)
		expect(await from([] as typeof users).count({})).to.equal(0)
		expect(await from(users).skip(1).count({ name: 'Ada' })).to.equal(1)
	})
	it('matches projected shape after select', async () => {
		expect(
			await from(users)
				.select((u) => ({ label: u.name }))
				.where({ label: 'Ada' })
				.toArray()
		).to.have.length(2)
	})
	it('captures match inputs at composition time', async () => {
		const ex = { name: 'Ada' }
		const q = from(users).where(ex)
		ex.name = 'Grace'
		expect(await q.toArray()).to.have.length(2)
	})
	it('treats dotted names as literal top-level keys', async () => {
		const dotted = [{ 'a.b': 1 }, { 'a.b': 2 }] as unknown as { 'a.b': number }[]
		expect(await from(dotted).where({ 'a.b': 1 }).toArray()).to.have.length(1)
	})
	it('sync helpers accept partials with prefix semantics', () => {
		expect(from(users).syncQueryable.takeWhile({ active: true }).toArray()).to.have.length(1)
		expect(from(users).syncQueryable.skipWhile({ active: true }).toArray()).to.have.length(2)
	})
	it('rejects invalid runtime predicates', () => {
		expect(() => (from(users) as unknown as { where(p: unknown): unknown }).where(42)).to.throw(
			'partial object'
		)
	})
})
