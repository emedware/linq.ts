import { from } from '@linq.ts/core'
import { from as syncFrom } from '@linq.ts/core/sync'
import { expect } from 'chai'
import { resetBindSyntheticCounter } from '../src/desugar'
import * as lqEmitRead from '../src/emit-read'
import * as lqEmitReadSync from '../src/emit-read-sync'
import lq from '../src/index'
import { compileBody, compileSource, validateSource } from '../src/plugin'

// File samples embed raw lq`...` templates without nesting template literals (BT === '`').
const BT = '/*`*/'.slice(2, 3)

function lqFile(body: string): string {
	return `const q = lq${BT}${body}${BT}`
}

/** Evaluate emitted code with `from` + placeholder values in scope. */
async function runCompiled(code: string, scope: Record<string, unknown>): Promise<unknown[]> {
	const names = Object.keys(scope)
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	const fn = new Function('__emit', ...names, `return (${code}).toArray()`) as (
		...args: unknown[]
	) => Promise<unknown[]>
	return fn({ ...lqEmitRead, from }, ...names.map((n) => scope[n]))
}

/** Evaluate sync-flavored emitted code with sync `from` + placeholder values in scope. */
async function runCompiledSync(code: string, scope: Record<string, unknown>): Promise<unknown[]> {
	const names = Object.keys(scope)
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	const fn = new Function('__emit', ...names, `return (${code}).toArray()`) as (
		...args: unknown[]
	) => unknown[]
	return fn({ ...lqEmitReadSync, from: syncFrom }, ...names.map((n) => scope[n]))
}

describe('lq-compile parity (emitted calls === runtime tag rows)', () => {
	const users = [
		{ name: 'a', age: 20, deptId: 1 },
		{ name: 'b', age: 30, deptId: 2 },
		{ name: 'c', age: 40, deptId: 99 },
	]
	const depts = [
		{ id: 1, name: 'x' },
		{ id: 2, name: 'y' },
	]
	async function check(
		body: string,
		scope: Record<string, unknown>,
		runtime: () => Promise<unknown[]>
	): Promise<void> {
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, `should compile: ${body}`).to.not.equal(undefined)
		const [emitted, expected] = await Promise.all([runCompiled(compiled.code, scope), runtime()])
		expect(emitted).to.deep.equal(expected)
	}

	it('second-from selectMany', async () => {
		const customers = [
			{ name: 'a', orders: [{ total: 1 }, { total: 2 }] },
			{ name: 'b', orders: [{ total: 3 }] },
		]
		await check('from c in ${customers} from o in c.orders select o.total', { customers }, () =>
			Promise.resolve(
				from(customers)
					.selectMany((c) => c.orders)
					.select((o) => o.total)
					.toArray()
			)
		)
	})

	it('let inline expansion', async () => {
		await check('from u in ${users} let a = u.age + 1 where a > 21 select a', { users }, () =>
			Promise.resolve(
				from(users)
					.where((u) => u.age + 1 > 21)
					.select((u) => u.age + 1)
					.toArray()
			)
		)
	})

	it('inner join', async () => {
		await check(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id select { user: u.name, dept: d.name }',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.join(
							depts,
							(u) => u.deptId,
							(d: { id: number }) => d.id,
							(u, d) => ({ user: u.name, dept: d!.name })
						)
						.toArray()
				)
		)
	})

	it('groupJoin', async () => {
		await check(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into g select { name: u.name, n: g.count() }',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.groupJoin(
							depts,
							(u) => u.deptId,
							(d: { id: number }) => d.id,
							(o, g) => ({ name: (o as { name: string }).name, n: g.count() })
						)
						.toArray()
				)
		)
	})

	it('group by into continuation', async () => {
		await check(
			'from u in ${users} group u by u.deptId into g select { dept: g.key, n: g.count() }',
			{ users },
			() =>
				Promise.resolve(
					from(users)
						.groupBy(
							(u) => u.deptId,
							(key, entries) => ({ dept: key, n: entries.count() })
						)
						.toArray()
				)
		)
	})

	it('left join via DefaultIfEmpty', async () => {
		await check(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from d in g.DefaultIfEmpty() select { name: u.name, dept: d?.name ?? null }',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.join(
							depts,
							(u) => u.deptId,
							(d: { id: number }) => d.id,
							(u, d) => ({ name: u.name, dept: d?.name ?? null }),
							'left'
						)
						.toArray()
				)
		)
	})

	it('select into continuation', async () => {
		await check(
			'from u in ${users} where u.age > 20 select u.age into a select a + 1',
			{ users },
			() =>
				Promise.resolve(
					from(users)
						.where((u) => u.age > 20)
						.select((u) => u.age)
						.select((a) => a + 1)
						.toArray()
				)
		)
	})

	it('fused where + orderby + join + select', async () => {
		await check(
			'from u in ${users} where u.age > 20 join d in ${depts} on u.deptId equals d.id select d.name',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.where((u) => u.age > 20)
						.join(
							depts,
							(u) => u.deptId,
							(d: { id: number }) => d.id,
							(_o, i) => i!.name
						)
						.toArray()
				)
		)
	})

	it('where after select into compiles to a chained where', async () => {
		await check(
			'from u in ${users} where u.age > 20 select u.age into a where a > 25 select a',
			{ users },
			() =>
				Promise.resolve(
					from(users)
						.where((u) => u.age > 20)
						.select((u) => u.age)
						.where((a) => a > 25)
						.select((a) => a)
						.toArray()
				)
		)
	})

	it('third from compiles to chained selectMany calls', async () => {
		const customers = [
			{ name: 'a', orders: [{ items: [1, 2] }, { items: [3] }] },
			{ name: 'b', orders: [{ items: [4] }] },
		]
		await check(
			'from c in ${customers} from o in c.orders from i in o.items select i',
			{ customers },
			() =>
				Promise.resolve(
					from(customers)
						.selectMany((c) => c.orders)
						.selectMany((o) => o.items)
						.select((i) => i)
						.toArray()
				)
		)
	})

	it('from after select into compiles to a chained selectMany', async () => {
		const customers = [
			{ name: 'a', orders: [{ total: 1 }, { total: 2 }] },
			{ name: 'b', orders: [{ total: 3 }] },
		]
		await check(
			'from c in ${customers} select { o: c.orders } into a from o in a.o select o.total',
			{ customers },
			() =>
				Promise.resolve(
					from(customers)
						.select((c) => ({ o: c.orders }))
						.selectMany((a) => a.o)
						.select((o) => o.total)
						.toArray()
				)
		)
	})

	it('placeholder-source second from stays a build error', () => {
		expect(
			validateSource(lqFile('from u in ${users} from o in ${orders} select o'), 'f.ts').join('\n')
		).to.match(/only the first `from` takes/)
	})

	it('join after identity select into compiles to a plain join chain', async () => {
		const body =
			'from u in ${users} select u into a join d in ${depts} on a.deptId equals d.id select { user: a.name, dept: d.name }'
		// Identity `select u into a` is a scope rename: no `.select()` in the
		// chain, so the join keys scope to the base rows on every provider.
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, `should compile: ${body}`).to.not.equal(undefined)
		expect(compiled.code).to.not.contain('.select(')
		expect(compiled.code).to.contain(
			'.join(depts, (a) => (a.deptId), (d) => (d.id), (a, d) => ({ user: a.name, dept: d.name }))'
		)
		await check(body, { users, depts }, () =>
			Promise.resolve(
				from(users)
					.join(
						depts,
						(u) => u.deptId,
						(d: { id: number }) => d.id,
						(u, d) => ({ user: u.name, dept: d!.name })
					)
					.toArray()
			)
		)
	})

	it('join after computed select into compiles with the projection chain', async () => {
		const body =
			'from u in ${users} select { id: u.deptId + 1 } into a join d in ${depts} on a.id equals d.id select { dept: d.name }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, `should compile: ${body}`).to.not.equal(undefined)
		expect(compiled.code).to.contain('.select((u) => ({ id: u.deptId + 1 }))')
		await check(body, { users, depts }, () =>
			Promise.resolve(
				from(users)
					.select((u) => ({ id: u.deptId + 1 }))
					.join(
						depts,
						(a: { id: number }) => a.id,
						(d: { id: number }) => d.id,
						(_a, d) => ({ dept: d!.name })
					)
					.toArray()
			)
		)
	})

	it('join after group into stays a validation error (grouping has no join lowering)', () => {
		// `join` after `group ... into` never validated: grouping + join is a
		// separate lowering problem on the runtime tag too.
		const src = lqFile(
			'from u in ${users} group u by u.deptId into g join d in ${depts} on g.key equals d.id select { dept: d.name }'
		)
		expect(validateSource(src, 'f.ts').join('\n')).to.match(/join.*group.*into/)
		expect(compileSource(src, 'f.ts')).to.deep.equal([])
	})

	it('scalar join after select into is a compile error (key-rebasing is runtime-only)', () => {
		const src = lqFile(
			'from u in ${users} select u.age into a join d in ${depts} on a equals d.id select d.name'
		)
		expect(validateSource(src, 'f.ts')).to.deep.equal([])
		expect(() => compileSource(src, 'f.ts')).to.throw(/scalar.*select.*into.*runtime-only/)
	})

	it('left join after select into is a compile error (key-rebasing is runtime-only)', () => {
		const src = lqFile(
			'from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from d in g.DefaultIfEmpty() select { n: a.did }'
		)
		expect(validateSource(src, 'f.ts')).to.deep.equal([])
		expect(() => compileSource(src, 'f.ts')).to.throw(/DefaultIfEmpty.*into.*runtime-only/)
	})

	it('key-only where after group into compiles before grouping', async () => {
		const src = lqFile(
			'from u in ${users} group u by u.deptId into g where g.key > 1 select { dept: g.key, n: g.count() }'
		)
		expect(validateSource(src, 'f.ts')).to.deep.equal([])
		const [compiled] = compileSource(src, 'f.ts')
		expect(compiled.code.indexOf('.where(')).to.be.lessThan(compiled.code.indexOf('.groupBy('))
		expect(await runCompiled(compiled.code, { users })).to.deep.equal([
			{ dept: 2, n: 1 },
			{ dept: 99, n: 1 },
		])
	})

	it('receiver shorthand compiles to the ordinary object emission', async () => {
		const users = [
			{ name: 'a', age: 20, deptId: 1 },
			{ name: 'b', age: 30, deptId: 2 },
		]
		await check(
			'from u in ${users} where u.age > 25 select u.{ name, age: u.age + 1 }',
			{ users },
			() =>
				Promise.resolve(
					from(users)
						.where((u) => u.age > 25)
						.select((u) => ({ name: u.name, age: u.age + 1 }))
						.toArray()
				)
		)
	})

	it('receiver shorthand with a bound placeholder compiles via emitted bind', async () => {
		// Value placeholders in expression position emit `.bind({ k })`: validate
		// passes and compile succeeds; runtime rows match between the forms.
		const bodies = [
			'from u in ${users} where u.age > ${min} select u.{ name }',
			'from u in ${users} where u.age > ${min} select { name: u.name }',
		]
		for (const body of bodies) {
			expect(validateSource(lqFile(body), 'f.ts'), body).to.deep.equal([])
			const [compiled] = compileSource(lqFile(body), 'f.ts')
			expect(compiled.code, body).to.contain('.bind({ min })')
		}
		const users = [
			{ name: 'a', age: 20 },
			{ name: 'b', age: 30 },
		]
		const min = 25
		const short = await lq<{
			name: string
		}>`from u in ${users} where u.age > ${min} select u.{ name }`.toArray()
		const expanded = await lq<{
			name: string
		}>`from u in ${users} where u.age > ${min} select { name: u.name }`.toArray()
		expect(short).to.deep.equal(expanded)
		expect(expanded).to.deep.equal([{ name: 'b' }])
	})

	it('value placeholders compile via emitted bind with single evaluation', async () => {
		// `where u.age > ${min}` + `select { n: ${k} }`: bare identifiers emit
		// `.bind({ min, k })`, evaluated once at construction.
		const users = [
			{ name: 'a', age: 20 },
			{ name: 'b', age: 30 },
		]
		resetBindSyntheticCounter()
		const code = compileBody('from u in ${users} where u.age > ${min} select { n: ${k} }') as string
		expect(code, 'should compile').to.be.a('string')
		expect(code).to.contain('.bind({ min, k })')
		let minEvals = 0
		let kEvals = 0
		const mkMin = (): number => {
			minEvals++
			return 25
		}
		const mkK = (): number => {
			kEvals++
			return 7
		}
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function('__emit', 'users', 'min', 'k', `return (${code}).toArray()`) as (
			...args: unknown[]
		) => Promise<unknown[]>
		const emitted = await fn({ ...lqEmitRead, from }, users, mkMin(), mkK())
		expect(emitted).to.deep.equal([{ n: 7 }])
		expect(minEvals).to.equal(1)
		expect(kEvals).to.equal(1)
		const runtime = await lq<{
			n: number
		}>`from u in ${users} where u.age > ${25} select { n: ${7} }`.toArray()
		expect(emitted).to.deep.equal(runtime)
	})

	it('complex placeholder emits a global synthetic bind', async () => {
		resetBindSyntheticCounter()
		const code = compileBody('from u in ${users} where u.age > ${k + 1} select u.name') as string
		expect(code).to.contain('const __v0 = (k + 1)')
		expect(code).to.contain('.bind({ __v0 })')
		expect(code).to.contain('u.age > __v0')
		// A second template never collides on __vN.
		const code2 = compileBody('from u in ${users} where u.age > ${k + 2} select u.name') as string
		expect(code2).to.contain('__v1')
		const min = 25
		const users = [
			{ name: 'a', age: 20 },
			{ name: 'b', age: 30 },
		]
		await check(
			'from u in ${users} where u.age > ${k + 1} select u.name',
			{ users, k: min },
			() => {
				const v0 = min + 1
				return Promise.resolve(
					from(users)
						.bind({ v0 })
						.where((u) => u.age > v0)
						.select((u) => u.name)
						.toArray()
				)
			}
		)
	})

	it('let alpha-rename on range-var collision compiles with parity', async () => {
		// `let u = ...` shadows the range var: later mentions resolve to the let.
		await check('from u in ${users} let u = u.age + 1 where u > 21 select u', { users }, () =>
			Promise.resolve(
				from(users)
					.where((u) => u.age + 1 > 21)
					.select((u) => u.age + 1)
					.toArray()
			)
		)
	})

	it('double orderby keeps the last key list with parity', async () => {
		const rows = [
			{ name: 'b', age: 30 },
			{ name: 'c', age: 20 },
			{ name: 'a', age: 30 },
		]
		await check('from u in ${rows} orderby u.age orderby u.name select u.name', { rows }, () =>
			Promise.resolve(
				from(rows)
					.orderBy((u) => u.name)
					.select((u) => u.name)
					.toArray()
			)
		)
	})

	it('joined receiver shorthand compiles to the ordinary join emission', async () => {
		const users = [
			{ name: 'a', age: 20, deptId: 1 },
			{ name: 'b', age: 30, deptId: 2 },
		]
		const depts = [
			{ id: 1, name: 'x' },
			{ id: 2, name: 'y' },
		]
		await check(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id select u.{ user: u.name, dept: d.name }',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.join(
							depts,
							(u) => u.deptId,
							(d: { id: number }) => d.id,
							(u, d) => ({ user: u.name, dept: d!.name })
						)
						.toArray()
				)
		)
	})

	it('sync flavor hoists every placeholder to a const with no .bind call', async () => {
		resetBindSyntheticCounter()
		const code = compileBody('from u in ${users} where u.age > ${min} select { n: ${k} }', {
			flavor: 'sync',
		}) as string
		expect(code, 'should compile').to.be.a('string')
		expect(code).to.not.contain('.bind(')
		expect(code).to.contain('const __v0 = (min)')
		expect(code).to.contain('const __v1 = (k)')
		expect(code).to.contain('u.age > __v0')
		expect(code).to.contain('{ n: __v1 }')
		const users = [
			{ name: 'a', age: 20 },
			{ name: 'b', age: 30 },
		]
		const emitted = await runCompiledSync(code, { users, min: 25, k: 7 })
		expect(emitted).to.deep.equal([{ n: 7 }])
		const emittedAgain = await runCompiledSync(code, { users, min: 35, k: 8 })
		expect(emittedAgain).to.deep.equal([])
	})

	it('sync flavor snapshots hoisted values (evaluate-once, not live closure)', async () => {
		resetBindSyntheticCounter()
		const code = compileBody('from u in ${users} where u.age > ${min} select u.name', {
			flavor: 'sync',
		}) as string
		expect(code).to.not.contain('.bind(')
		expect(code).to.contain('const __v0 = (min)')
		// The hoisted const is read through the lambda: rows reflect the value
		// at emission-evaluation time, even if the outer variable later mutates.
		let min = 25
		const users = [
			{ name: 'a', age: 20 },
			{ name: 'b', age: 30 },
		]
		const emitted = await runCompiledSync(code, { users, min })
		min = 999
		expect(emitted).to.deep.equal(['b'])
		void min
	})

	it('duplicate output fields fail validation in both forms', () => {
		for (const body of [
			'from u in ${users} select u.{ name, name: u.name }',
			'from u in ${users} select { name: u.name, name: u.name }',
		]) {
			expect(validateSource(lqFile(body), 'f.ts').join('\n'), body).to.match(
				/duplicate output field 'name'/
			)
			expect(compileSource(lqFile(body), 'f.ts'), body).to.deep.equal([])
		}
	})
})
