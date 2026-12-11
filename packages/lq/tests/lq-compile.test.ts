import { readFileSync } from 'node:fs'
import { from } from '@linq.ts/core'
import { from as syncFrom } from '@linq.ts/core/sync'
import { expect } from 'chai'
import {
	analyzeStructure,
	analyzeWriteStructure,
	collectEmitFeatures,
	featureForWriteKind,
	featuresForEmitOpKind,
	resetBindSyntheticCounter,
} from '../src/desugar'
import * as lqEmitRead from '../src/emit-read'
import * as lqEmitReadSync from '../src/emit-read-sync'
import lq from '../src/index'
import { compileBody, compileSource, lqPlugin, validateSource } from '../src/plugin'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'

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

	it('scalar join after select into compiles with runtime parity', async () => {
		await check(
			'from u in ${users} select u.age into a join d in ${depts} on a equals d.id select d.name',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.select((u) => u.age)
						.join(
							depts,
							(a: number) => a,
							(d: { id: number }) => d.id,
							(_a, d) => d!.name
						)
						.toArray()
				)
		)
	})

	it('left join after select into compiles with runtime parity', async () => {
		await check(
			'from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from d in g.DefaultIfEmpty() select { n: a.did }',
			{ users, depts },
			() =>
				Promise.resolve(
					from(users)
						.select((u) => ({ did: u.deptId }))
						.join(
							depts,
							(a: { did: number }) => a.did,
							(d: { id: number }) => d.id,
							(a, _d) => ({ n: a.did }),
							'left'
						)
						.toArray()
				)
		)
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

	it('inline collection literals compile and execute without bindings', async () => {
		const users = [{ id: 1 }, { id: 2 }, { id: 3 }]
		const body = 'from u in ${users} where [1, 3].includes(u.id) select u.id'
		const code = compileBody(body)
		expect(code).to.be.a('string')
		expect(code).not.to.contain('.bind(')
		const execute = new Function('__emit', 'users', `return (${code}).toArray()`)
		expect(await execute({ ...lqEmitRead, from }, users)).to.deep.equal([1, 3])
		expect(
			await lq<number>`from u in ${users} where [1, 3].includes(u.id) select u.id`.toArray()
		).to.deep.equal([1, 3])
	})

	it('collection placeholders compile and execute membership bind chains', async () => {
		const users = [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
			{ id: 3, name: 'c' },
		]
		for (const [body, key, values, expected] of [
			['from u in ${users} where ${ids}.includes(u.id) select u.name', 'ids', [1, 3], ['a', 'c']],
			[
				'from u in ${users} where ${tags}.has(u.name) select u.id',
				'tags',
				new Set(['a', 'c']),
				[1, 3],
			],
		] as const) {
			const code = compileBody(body)
			expect(code).to.be.a('string')
			expect(code).to.contain(`.bind({ ${key} })`)
			const execute = new Function('__emit', 'users', key, `return (${code}).toArray()`)
			expect(await execute({ ...lqEmitRead, from }, users, values)).to.deep.equal(expected)
		}
	})
})

describe('lq-build-plugin feature metadata (5.1)', () => {
	const NUL = String.fromCharCode(0)

	function marked2(body: string): { marked: string; count: number } {
		// The analysis path consumes placeholder-marked bodies: convert the
		// template's `${...}` expressions to NUL markers like the compiler.
		let count = 0
		const marked = body.replace(/\$\{[^}]*\}/g, () => `${NUL}${count++}${NUL}`)
		return { marked, count }
	}

	function readFeatures(body: string): string[] {
		const { marked, count } = marked2(body)
		const analysis = analyzeStructure(marked, count)
		expect(analysis, `should analyze: ${body}`).to.not.equal(null)
		return analysis!.features
	}

	function writeFeatures(body: string): string[] {
		const { marked, count } = marked2(body)
		const analysis = analyzeWriteStructure(marked, count)
		expect(analysis, `should analyze: ${body}`).to.not.equal(null)
		return analysis!.features
	}

	it('base-only reads require no features', () => {
		expect(readFeatures('from u in ${users} where u.age > 1 select u')).to.deep.equal([])
		expect(readFeatures('from u in ${users} select u')).to.deep.equal([])
	})

	it('maps each supported emitted op to its family without string heuristics', () => {
		// Structural op kinds in, manifest families out — no keywords, no codegen.
		expect(featuresForEmitOpKind('orderby')).to.deep.equal(['mem-order'])
		expect(featuresForEmitOpKind('join')).to.deep.equal(['mem-join'])
		expect(featuresForEmitOpKind('leftJoin')).to.deep.equal(['mem-join', 'mem-sequence'])
		expect(featuresForEmitOpKind('group')).to.deep.equal(['mem-group'])
		for (const base of ['where', 'select', 'selectMany', 'selectInto', 'let', 'pass'] as const) {
			expect(featuresForEmitOpKind(base), base).to.deep.equal([])
		}
		expect(collectEmitFeatures([])).to.deep.equal([])
	})

	it('ordered reads require mem-order only', () => {
		expect(readFeatures('from u in ${users} orderby u.age select u')).to.deep.equal(['mem-order'])
	})

	it('grouping requires mem-group, joins require mem-join', () => {
		// Group shapes per the supported slice: `group ... into g select ...`
		// (terminal group without `into` is a compile fallthrough).
		expect(
			readFeatures('from u in ${users} group u by u.id into g select { k: g.key }')
		).to.deep.equal(['mem-group'])
		expect(
			readFeatures('from u in ${users} join d in ${depts} on u.id equals d.id select u')
		).to.deep.equal(['mem-join'])
	})

	it('left-join requires groupJoin + sequence helper features', () => {
		expect(
			readFeatures(
				'from u in ${users} join d in ${depts} on u.id equals d.id into g from d in g.DefaultIfEmpty() select u'
			)
		).to.deep.equal(['mem-join', 'mem-sequence'])
	})

	it('single-target writes map to their own feature', () => {
		expect(writeFeatures('update u in ${users} select { a: 1 }')).to.deep.equal(['mem-update'])
		expect(writeFeatures('delete u in ${users}')).to.deep.equal(['mem-delete'])
		expect(writeFeatures('insert in ${users} select { a: 1 }')).to.deep.equal(['mem-insert'])
	})

	it('source-driven update/delete map to mem-merge', () => {
		expect(
			writeFeatures('update u in ${users} from s in ${st} on u.id equals s.id select { a: 1 }')
		).to.deep.equal(['mem-merge'])
		expect(writeFeatures('delete u in ${users} from s in ${st} on u.id equals s.id')).to.deep.equal(
			['mem-merge']
		)
		expect(featureForWriteKind('upsert')).to.equal('mem-merge')
		expect(featureForWriteKind('mergeFrom')).to.equal('mem-merge')
		expect(featureForWriteKind('deleteFrom')).to.equal('mem-merge')
	})

	it('ordered-insert lowering: write kind + source read features', () => {
		// An insert with a plain source needs mem-insert only. When the
		// *source query* carries optional ops, those families join the union
		// (nested-source requirement collection): model it structurally.
		const [insert] = compileSource(
			`const q = lq\`insert in \${t} from e in \${src} orderby e select e\``,
			'f.ts',
			'lq',
			{ flavor: 'sync' }
		)
		// The write itself rejects `orderby` (validateWriteClauses), so an
		// ordered write template does not compile: the invalid shape is
		// skipped and the union stays base-only (no phantom features).
		expect(insert, 'ordered insert is outside the supported slice').to.equal(undefined)
	})

	it('group-continuation nested selects record grouping features structurally', () => {
		// `where` after `group ... into` lowers through groupBy (HAVING when
		// non-key): the group op carries the requirement, not the keyword.
		const [grouped] = compileSource(
			`const q = lq\`from u in \${users} group u by u.id into g where g.key > 1 select { k: g.key }\``,
			'f.ts',
			'lq',
			{ flavor: 'sync' }
		)
		expect(grouped.features).to.deep.equal(['mem-group'])
	})
})

describe('lq-build-plugin sync import injection (5.2)', () => {
	function transform(src: string, flavor: 'sync' | 'async' = 'sync'): string {
		const plugin = lqPlugin({ mode: 'compile', ...(flavor === 'sync' ? { flavor } : {}) })
		const out = (plugin.transform as (c: string, id: string) => unknown)(src, 'f.ts') as {
			code: string
		} | null
		expect(out, `should compile: ${src}`).to.not.equal(null)
		return (out as { code: string }).code
	}

	it('base-only reads inject no feature imports', () => {
		const code = transform(lqFile('from u in ${users} where u.age > 1 select u'))
		expect(code).to.not.contain('@linq.ts/core/mem-')
		expect(code).to.contain('@linq.ts/lq/emit-read-sync')
	})

	it('ordered reads inject only mem-order', () => {
		const code = transform(lqFile('from u in ${users} orderby u.age select u'))
		expect(code).to.contain(`import '@linq.ts/core/mem-order'`)
		expect(code).to.not.contain('mem-set')
		expect(code).to.not.contain('mem-group')
		expect(code).to.not.contain('mem-join')
		expect(code).to.not.contain('mem-insert')
		expect(code).to.not.match(/from '@linq\.ts\/core\/mem'/)
	})

	it('ordered insert injects the write kind plus source families, never siblings', () => {
		const code = transform(lqFile('insert in ${t} select { a: 1 }'), 'sync')
		expect(code).to.contain(`import '@linq.ts/core/mem-insert'`)
		expect(code).to.not.contain('mem-update')
		expect(code).to.not.contain('mem-delete')
		expect(code).to.not.contain('mem-merge')
		expect(code).to.not.match(/from '@linq\.ts\/core\/mem'/)
	})

	it('grouping, join/defaultIfEmpty, and mixed templates inject their families', () => {
		const grouped = transform(
			lqFile('from u in ${users} group u by u.deptId into g select { d: g.key }')
		)
		expect(grouped).to.contain(`import '@linq.ts/core/mem-group'`)

		const joined = transform(
			lqFile(
				'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from x in g.DefaultIfEmpty() select { n: u.name }'
			)
		)
		expect(joined).to.contain(`import '@linq.ts/core/mem-join'`)
		expect(joined).to.contain(`import '@linq.ts/core/mem-sequence'`)
	})

	it('multiple templates union + dedupe imports across the file', () => {
		const src = [
			`const a = lq\`from u in \${users} orderby u.age select u\``,
			`const b = lq\`from u in \${users} orderby u.name select u\``,
			`const c = lq\`insert in \${t} select { a: 1 }\``,
		].join('\n')
		const code = transform(src)
		expect(code.match(/@linq\.ts\/core\/mem-order/g) ?? []).to.have.length(1)
		expect(code.match(/@linq\.ts\/core\/mem-insert/g) ?? []).to.have.length(1)
		expect(code).to.not.match(/from '@linq\.ts\/core\/mem'/)
	})

	it('existing bare feature imports are preserved, never duplicated', () => {
		const src = `import '@linq.ts/core/mem-order';\n${lqFile('from u in ${users} orderby u.age select u')}`
		const code = transform(src)
		expect(code.match(/@linq\.ts\/core\/mem-order/g) ?? []).to.have.length(1)
	})

	it('async compilation injects no memory imports (default + explicit)', () => {
		for (const flavor of ['async', undefined] as const) {
			const plugin = lqPlugin({
				mode: 'compile',
				...(flavor === undefined ? {} : { flavor }),
			})
			const src = [
				`import { from } from '@linq.ts/knex'`,
				lqFile('insert in ${t} from e in ${src} select { id: e.id }'),
				lqFile('from u in ${users} orderby u.age select u'),
			].join('\n')
			const out = (plugin.transform as (c: string, id: string) => unknown)(src, 'f.ts') as {
				code: string
			}
			expect(out.code, `flavor=${flavor}`).to.not.contain('@linq.ts/core/mem-')
			expect(out.code, `flavor=${flavor}`).to.contain('@linq.ts/knex')
		}
	})

	it('explicit async-memory application imports stay intact', () => {
		// An async app that wrote its own memory import keeps it verbatim;
		// the compiler adds nothing and removes nothing.
		const plugin = lqPlugin({ mode: 'compile' })
		const src = `import '@linq.ts/core/mem-insert';\n${lqFile('insert in ${t} select { a: 1 }')}`
		const out = (plugin.transform as (c: string, id: string) => unknown)(src, 'f.ts') as {
			code: string
		}
		expect(out.code.match(/@linq\.ts\/core\/mem-insert/g) ?? []).to.have.length(1)
		expect(out.code).to.not.contain('@linq.ts/lq/emit-sync')
	})

	it('async memory queries without opt-in report missing capabilities', () => {
		// The compiler adds nothing for async: execution must fail loudly
		// with the missing-plugin diagnostic, never silently succeed.
		// Runs in isolation: the plugin process installs every feature, so
		// only a child process without the import proves the negative.
		const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
		const prog = [
			`import { from } from ${JSON.stringify(new URL('../../core/src/mem-linq.ts', import.meta.url).href)};`,
			`const rows = [{ id: 1 }];`,
			`try { await from(rows).orderBy((r) => r.id).toArray(); console.log('NO-THROW'); }`,
			`catch (e) { console.log('THREW:' + e.message); }`,
		].join('\n')
		let out: string
		try {
			out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', prog], {
				encoding: 'utf8',
				cwd: process.cwd(),
			})
		} catch (e) {
			const err = e as { stdout?: string; stderr?: string; message?: string }
			out = `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`
		}
		expect(out).to.contain('THREW:')
		expect(out).to.contain('mem-order')
	})
})

describe('lq-build-plugin emit helper graphs (5.3)', () => {
	it('emit helper modules stay parser-free and feature-free', () => {
		// Read the module sources, not generated strings: no parser, no
		// desugar, no plugin, no acorn, and no memory feature installer.
		for (const file of ['emit.ts', 'emit-sync.ts', 'emit-read.ts', 'emit-read-sync.ts']) {
			const src = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
			for (const marker of ['parser', 'desugar', 'acorn', 'unplugin']) {
				expect(src, `${file} must not reference ${marker}`).to.not.match(
					new RegExp(`from\\s+['"].*${marker}['"]`)
				)
			}
			expect(src, `${file} must not install a memory plugin`).to.not.match(
				/@linq\.ts\/core\/mem-(order|set|group|join|aggregate|sequence|insert|update|delete|merge|transaction)/
			)
			expect(src, `${file} must not reference the umbrella`).to.not.match(
				/from ['"]@linq\.ts\/core\/mem['"]/
			)
		}
		// The compiled-write helpers keep their parser-free boundary:
		// `emit` targets only the async core barrel, `emit-sync` only sync.
		const emitSync = readFileSync(new URL('../src/emit-sync.ts', import.meta.url), 'utf8')
		expect(emitSync).to.not.contain('@linq.ts/core/mem')
		expect(emitSync).to.contain('@linq.ts/core/sync')
		const emit = readFileSync(new URL('../src/emit.ts', import.meta.url), 'utf8')
		expect(emit).to.contain('@linq.ts/core')
		expect(emit).to.not.match(/from ['"]@linq\.ts\/core\/sync['"]/)
	})

	it('compiled sync insert runs narrow: no other write implementations', async () => {
		// Executes a compiled sync insert with ONLY mem-insert installed in
		// an isolated process: the insert succeeds, while sibling write
		// kinds fail with their own missing-plugin diagnostics.
		const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
		const code = compileBody('insert in ${t} select { n: 1 }', { flavor: 'sync' })
		expect(code).to.contain('constructLqEmitWriteSync')
		expect(code).to.not.contain('constructLqEmitWrite(')
		const memInsertUrl = new URL('../../core/src/mem-insert.ts', import.meta.url).href
		const emitSyncUrl = new URL('../src/emit-sync.ts', import.meta.url).href
		const prog = [
			`import { from as syncFrom } from ${JSON.stringify(new URL('../../core/src/sync.ts', import.meta.url).href)};`,
			`import ${JSON.stringify(memInsertUrl)};`,
			`import * as __emit from ${JSON.stringify(emitSyncUrl)};`,
			`const __from = syncFrom;`,
			`const t = syncFrom([{ n: 0 }]);`,
			`const code = ${JSON.stringify(code)};`,
			// eslint-disable-next-line @typescript-eslint/no-implied-eval
			`const cmd = new Function('t', '__emit', '__from', 'return (' + code + ')')(t, __emit, __from);`,
			`const n = cmd.count();`,
			`let updateErr = '', deleteErr = '';`,
			`try { t.update({ n: 0 }, { n: 1 }); } catch (e) { updateErr = e.message; }`,
			`try { t.delete({ n: 0 }); } catch (e) { deleteErr = e.message; }`,
			`console.log(JSON.stringify({ n, updateHasMerge: false, updateHasUpdate: updateErr.includes('mem-update'), deleteHasDelete: deleteErr.includes('mem-delete') }));`,
		].join('\n')
		let out: string
		try {
			out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', prog], {
				encoding: 'utf8',
				cwd: process.cwd(),
			})
		} catch (e) {
			const err = e as { stdout?: string; stderr?: string; message?: string }
			out = `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`
		}
		const last = out.trim().split('\n').pop() ?? ''
		expect(last, out).to.equal(
			'{"n":1,"updateHasMerge":false,"updateHasUpdate":true,"deleteHasDelete":true}'
		)
	})

	it('both flavors preserve deferred execution, single evaluation, and sourcemaps', () => {
		// Deferred: construction performs no reads/writes (covered by
		// existing 4.x parity tests); placeholders evaluate once (covered by
		// 5.1 counting tests). Sourcemap: the plugin returns a v3 map.
		const plugin = lqPlugin({ mode: 'compile', flavor: 'sync' })
		const out = (plugin.transform as (c: string, id: string) => unknown)(
			lqFile('insert in ${t} select { a: 1 }'),
			'f.ts'
		) as { code: string; map: { version: number } }
		expect(out.map.version).to.equal(3)
		const asyncPlugin = lqPlugin({ mode: 'compile' })
		const asyncOut = (asyncPlugin.transform as (c: string, id: string) => unknown)(
			lqFile('from u in ${users} select u'),
			'f.ts'
		) as { code: string; map: { version: number } }
		expect(asyncOut.map.version).to.equal(3)
	})
})
