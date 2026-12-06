import { expect } from 'chai'
import type { CUD, WriteTarget } from '../src'
import { from, MemCrudProvider } from '../src'
import { getWriteBinding, requireWriteBinding, WRITE_TARGET_BINDING } from '../src/cud'
import { directCrud } from '../src/direct'
import { normalizeWriteOptions, WriteOnlyQuerySource, writeOptions } from '../src/write-only'

describe('directCrud', () => {
	it('keeps direct methods bound to their executor', async () => {
		const target = { handle: 'items' } as WriteTarget<{ id: number }, string>
		const calls: string[] = []
		const executor = (
			name: string
		): CUD<string> & { from(): WriteTarget<{ id: number }, string> } => ({
			get owner() {
				return this
			},
			from() {
				return target
			},
			async execute(received) {
				expect(received).to.equal(target)
				calls.push(name)
				return calls.length
			},
			async executeReturning() {
				throw new Error('unexpected returning request')
			},
		})
		const first = executor('first')
		const second = executor('second')
		const firstProvider = directCrud(first)
		expect(directCrud(first)).to.equal(firstProvider)
		expect(firstProvider.owner).to.equal(firstProvider)
		expect('update' in first.from()).to.equal(false)
		const firstTable = firstProvider.from()
		const secondTable = directCrud(second).from()
		expect(await firstTable.update({ id: 1 }, { id: 2 })).to.equal(1)
		expect(await secondTable.update({ id: 1 }, { id: 3 })).to.equal(2)
		expect(calls).to.deep.equal(['first', 'second'])
	})

	it('submits the original string-handled target and command to a CUD executor', async () => {
		const executor: CUD<string> & { from(name: string): WriteTarget<{ id: number }, string> } = {
			get owner() {
				return this
			},
			from(name) {
				expect(name).to.equal('children')
				return target
			},
			async execute(received, command) {
				expect(received).to.equal(target)
				expect(command).to.deep.equal({ kind: 'update', match: { id: 1 }, patch: { id: 2 } })
				return 7
			},
			async executeReturning() {
				throw new Error('unexpected returning request')
			},
		}
		const target = { handle: 'children' } as WriteTarget<{ id: number }, string>
		expect(await directCrud(executor).from('children').update({ id: 1 }, { id: 2 })).to.equal(7)
	})

	for (const kind of ['array', 'set']) {
		it(`updates a live ${kind} through a composed engine + provider`, async () => {
			const rows = [
				{ age: 11, gifts: 1 },
				{ age: 9, gifts: 0 },
			]
			const plain = MemCrudProvider.instance
			const provider = directCrud(plain)
			const table = provider.from(kind === 'array' ? rows : new Set(rows))
			const view = table.where((child) => child.age > 10)

			// The composed view is its own executor identity: roots it creates
			// are owned by the view (foreign to the plain provider's roots,
			// so cross-executor writes still reject — same store, distinct owner).
			expect(table.owner).to.equal(provider)
			expect(
				await table.update(
					(child) => child.age > 10,
					(child) => ({ gifts: child.gifts + 1 })
				)
			).to.equal(1)
			expect(rows.map((child) => child.gifts)).to.deep.equal([2, 0])
			expect((await view.first()).gifts).to.equal(2)
			expect('update' in view).to.equal(false)
			expect('update' in plain.from(rows)).to.equal(false)
			expect('update' in provider.from(rows)).to.equal(true)

			expect(await table.update({}, { gifts: 3 }, { allowFullTable: true })).to.equal(2)
		})
	}

	it('adds all write methods via userland composition', async () => {
		const plain = MemCrudProvider.instance
		const provider = directCrud(plain)
		expect(directCrud(plain)).to.equal(provider)
		expect(provider.owner).to.equal(provider)
		const rows = [{ id: 1, gifts: 0 }]
		const table = provider.from(rows)
		expect(table.owner).to.equal(provider)
		expect(table.handle).to.equal(rows)
		expect(await table.insert([{ id: 2, gifts: 0 }])).to.equal(1)
		expect(await table.insertGet([{ id: 3, gifts: 0 }])).to.deep.equal([{ id: 3, gifts: 0 }])
		expect(await table.update({ id: 1 }, { gifts: 1 })).to.equal(1)
		expect(await table.updateGet({ id: 2 }, { gifts: 2 })).to.deep.equal([{ id: 2, gifts: 2 }])
		expect(await table.upsert({ id: 3 }, { id: 3, gifts: 9 }, { gifts: 3 })).to.equal(1)
		expect(await table.upsertGet({ id: 4 }, { id: 4, gifts: 4 }, { gifts: 9 })).to.deep.equal([
			{ id: 4, gifts: 4 },
		])
		const source = provider.from([
			{ id: 1, gifts: 5 },
			{ id: 5, gifts: 5 },
		])
		expect(
			await table.mergeFrom(source, (target, incoming) => target.id === incoming.id, {
				whenMatched: (_target, incoming) => ({ gifts: incoming.gifts }),
				whenNotMatched: (incoming) => incoming,
			})
		).to.equal(2)
		expect(
			await table.mergeFromGet(
				provider.from([{ id: 2, gifts: 8 }]),
				(target, incoming) => target.id === incoming.id,
				{ whenMatched: (_target, incoming) => ({ gifts: incoming.gifts }) }
			)
		).to.deep.equal([{ id: 2, gifts: 8 }])
		expect(await table.delete({ id: 3 })).to.equal(1)
		expect(await table.deleteGet({ id: 4 })).to.deep.equal([{ id: 4, gifts: 4 }])
		expect(
			await table.deleteFrom(
				provider.from([{ id: 5, gifts: 5 }]),
				(target, incoming) => target.id === incoming.id
			)
		).to.equal(1)
		expect(
			await table.deleteFromGet(
				provider.from([{ id: 2, gifts: 8 }]),
				(target, incoming) => target.id === incoming.id
			)
		).to.deep.equal([{ id: 2, gifts: 8 }])
		expect(rows).to.deep.equal([{ id: 1, gifts: 5 }])
	})

	it('plain roots stay engine-free; free from shares the provider owner', async () => {
		const rows = [{ id: 1 }]
		const target = from(rows)
		expect(target.owner).to.equal(MemCrudProvider.instance)
		expect('update' in target).to.equal(false)
		expect('handle' in from([1, 2])).to.equal(false)
		expect(
			'handle' in
				from(
					(function* () {
						yield { id: 1 }
					})()
				)
		).to.equal(false)
	})

	it('exposes transaction() only for scoped-capable providers', async () => {
		const plain = MemCrudProvider.instance
		const provider = directCrud(plain)
		expect('transaction' in provider).to.equal(true)
		const inert = { owner: {}, from: () => ({}) } as unknown as Parameters<typeof directCrud>[0]
		expect('transaction' in directCrud(inert)).to.equal(false)
	})

	it('commits two named targets and resolves the callback result after commit', async () => {
		const provider = directCrud(MemCrudProvider.instance)
		const users = [{ id: 1, gifts: 0 }]
		const audit: { id: number; event: string }[] = []
		const usersRoot = provider.from(users)
		const auditRoot = provider.from(audit)
		const result = await provider.transaction(
			{ users: usersRoot, audit: auditRoot },
			async ({ users, audit }) => {
				await users.insert([{ id: 2, gifts: 1 }])
				await audit.insert([{ id: 1, event: 'hire' }])
				expect(await users.count()).to.equal(2)
				expect(await audit.count()).to.equal(1)
				return 'committed-value'
			}
		)
		expect(result).to.equal('committed-value')
		expect(users).to.have.length(2)
		expect(audit).to.have.length(1)
	})

	it('rolls back both targets and preserves the callback error identity', async () => {
		const provider = directCrud(MemCrudProvider.instance)
		const users = [{ id: 1, gifts: 0 }]
		const audit: { id: number }[] = []
		const failure = new Error('boom-callback')
		try {
			await provider.transaction(
				{ users: provider.from(users), audit: provider.from(audit) },
				async ({ users }) => {
					await users.insert([{ id: 2, gifts: 1 }])
					throw failure
				}
			)
			expect.fail('expected callback failure')
		} catch (e) {
			expect(e).to.equal(failure)
		}
		expect(users).to.have.length(1)
		expect(audit).to.have.length(0)
	})

	it('rejects foreign, read-only, and reserved targets before running the callback', async () => {
		const provider = directCrud(MemCrudProvider.instance)
		const foreign = MemCrudProvider.instance.from([{ id: 1 }])
		let ran = false
		try {
			await provider.transaction({ users: foreign as never }, async () => {
				ran = true
			})
			expect.fail('expected foreign rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('another CUD executor')
		}
		expect(ran).to.equal(false)
		const readOnly = provider.from([1, 2] as unknown as { id: number }[])
		try {
			await provider.transaction({ bad: readOnly as never }, async () => {
				ran = true
			})
			expect.fail('expected invalid rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('writable root')
		}
		expect(ran).to.equal(false)
		expect(await provider.transaction({}, async () => 7)).to.equal(7)
	})

	it('shares staged state across aliases and rejects escaped reads after settlement', async () => {
		const provider = directCrud(MemCrudProvider.instance)
		const rows = [{ id: 1, gifts: 0 }]
		const first = provider.from(rows)
		const second = provider.from(rows)
		await provider.transaction({ a: first, b: second }, async ({ a, b }) => {
			await a.insert([{ id: 2, gifts: 1 }])
			expect(await b.count()).to.equal(2)
		})
		expect(rows).to.have.length(2)
		let escaped: unknown = null
		await provider.transaction({ t: provider.from(rows) }, async ({ t }) => {
			escaped = t.where((row) => row.id === 1)
			expect(await (escaped as { toArray(): Promise<unknown[]> }).toArray()).to.have.length(1)
		})
		try {
			await (escaped as { toArray(): Promise<unknown[]> }).toArray()
			expect.fail('expected escaped rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('settled')
		}
	})

	describe('write-target dispatch binding (3.1)', () => {
		it('publishes original handles and owner from direct roots', async () => {
			const provider = directCrud(MemCrudProvider.instance)
			const rows = [{ id: 1, gifts: 0 }]
			const root = provider.from(rows)
			const binding = getWriteBinding<{ id: number; gifts: number }, unknown>(root)
			expect(binding, 'binding present').to.not.equal(undefined)
			expect(binding!.handle).to.equal(rows)
			expect(binding!.owner).to.equal(root.owner)
			expect(WRITE_TARGET_BINDING in root).to.equal(true)
			expect(
				await binding!.execute({ kind: 'update', match: { id: 1 }, patch: { gifts: 2 } })
			).to.equal(1)
			expect(rows[0].gifts).to.equal(2)
		})

		it('rejects foreign and read-only targets', () => {
			const provider = directCrud(MemCrudProvider.instance)
			const foreign = MemCrudProvider.instance.from([{ id: 1 }])
			expect(getWriteBinding(foreign)).to.equal(undefined)
			expect(() => requireWriteBinding(foreign, provider.owner, 'update')).to.throw(
				/writable engine root/
			)
			const readOnly = provider.from([1, 2] as unknown as { id: number }[])
			expect(getWriteBinding(readOnly)).to.equal(undefined)
			expect(getWriteBinding([{ id: 1 }])).to.equal(undefined)
		})

		it('rejects a foreign-owned binding on owner check', () => {
			const second = ((): CUD<unknown> => {
				return {
					get owner() {
						return this
					},
					async execute() {
						return 1
					},
					async executeReturning() {
						return []
					},
				}
			})()
			const provider = directCrud(MemCrudProvider.instance)
			const composed = provider.from([{ id: 2 }])
			expect(() =>
				requireWriteBinding(composed, (second as { owner: object }).owner, 'insert')
			).to.throw(/another CUD executor/)
		})

		it('selects the actual transaction executor for scoped roots', async () => {
			const provider = directCrud(MemCrudProvider.instance)
			const rows = [{ id: 1, gifts: 0 }]
			await provider.transaction({ users: provider.from(rows) }, async ({ users }) => {
				const binding = getWriteBinding(users)!
				expect(binding.owner).to.equal((users as unknown as { owner: unknown }).owner)
				expect(await binding.execute({ kind: 'insert', rows: [{ id: 2, gifts: 1 }] })).to.equal(1)
				expect(await users.count()).to.equal(2)
				expect(rows).to.have.length(1)
			})
			expect(rows).to.have.length(2)
		})

		it('exposes returning preflight matching provider capability', () => {
			const provider = directCrud(MemCrudProvider.instance)
			const root = provider.from([{ id: 1 }])
			expect(getWriteBinding(root)!.supportsReturning()).to.equal(true)
		})
	})

	describe('pending writeOptions configuration (3.2)', () => {
		it('configures pending options and rejects read sources', async () => {
			const cmd = new WriteOnlyQuerySource<{ n: number }>({
				runCount: async () => 1,
				runRows: async () => [{ n: 1 }],
			})
			const returned = writeOptions(cmd, { expected: 'one', allowFullTable: true })
			expect(returned).to.equal(cmd)
			expect(cmd.pendingWriteOptions.options).to.deep.equal({
				expected: 'one',
				allowFullTable: true,
			})
			writeOptions(cmd, { extra: { version: 3 } })
			expect(cmd.pendingWriteOptions.options).to.deep.equal({
				expected: 'one',
				allowFullTable: true,
				extra: { version: 3 },
			})
			const readSource = from([{ n: 1 }])
			expect(() => writeOptions(readSource as never, { expected: 'one' })).to.throw(
				/pending write-only command/
			)
		})

		it('rejects unknown fields and late configuration', async () => {
			const cmd = new WriteOnlyQuerySource<{ n: number }>({
				runCount: async () => 1,
				runRows: async () => [{ n: 1 }],
			})
			expect(() => normalizeWriteOptions({ bogus: 1 } as never)).to.throw(/unknown option/)
			expect(() => writeOptions(cmd, { bogus: 1 } as never)).to.throw(/unknown option/)
			await cmd.count()
			expect(() => writeOptions(cmd, { expected: 'one' })).to.throw(/after execution starts/)
		})
	})
})
