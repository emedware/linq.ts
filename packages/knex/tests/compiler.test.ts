import { DbAtom, DbCollection, DbOperator, DbVariable } from '@linq.ts/core/provide'
import { expect } from 'chai'
import { toKnexExpr, toKnexSelect } from '../src/engine'
import { clearQueries, executedQueries, provider, type User } from './provider'

const age = new DbVariable('age', {})
const name = new DbVariable('name', {})

describe('toKnexExpr exact SQL + bindings', () => {
	it('compiles comparison with bound literal', () => {
		expect(toKnexExpr(new DbOperator('>', age, new DbAtom(30)))).to.deep.equal({
			text: '?? > ?',
			bindings: ['age', 30],
		})
	})

	it('compiles column-vs-column without literals', () => {
		expect(toKnexExpr(new DbOperator('>', age, new DbVariable('salary', {})))).to.deep.equal({
			text: '?? > ??',
			bindings: ['age', 'salary'],
		})
	})

	it('compiles nested boolean/arithmetic', () => {
		const expr = new DbOperator(
			'&&',
			new DbOperator('>', age, new DbAtom(18)),
			new DbOperator(
				'||',
				new DbOperator('startsWith', name, new DbAtom('A')),
				new DbOperator('>', new DbOperator('+', age, new DbAtom(1000)), new DbAtom(60000))
			)
		)
		const compiled = toKnexExpr(expr)
		expect(compiled.text).to.not.contain('18')
		expect(compiled.text).to.not.contain('60000')
		// startsWith compiles to LIKE 'A%' + boolean-marker CASE bindings
		expect(compiled.bindings.slice(0, 4)).to.deep.equal(['age', 18, 'name', 'A%'])
		expect(compiled.bindings).to.have.length(9)
		expect(compiled.bindings.slice(6)).to.deep.equal(['age', 1000, 60000])
	})

	it('compiles null checks, ?? and ?: without interpolation', () => {
		expect(toKnexExpr(new DbOperator('isNull', name))).to.deep.equal({
			text: '(?? IS NULL)',
			bindings: ['name'],
		})
		expect(toKnexExpr(new DbOperator('??', name, new DbAtom('?')))).to.deep.equal({
			text: 'COALESCE(??, ?)',
			bindings: ['name', '?'],
		})
	})

	it('compiles string transforms and concat', () => {
		expect(toKnexExpr(new DbOperator('toUpperCase', name))).to.deep.equal({
			text: 'UPPER(??)',
			bindings: ['name'],
		})
		expect(toKnexExpr(new DbOperator('concat', name, new DbAtom('!')))).to.deep.equal({
			text: '?? || ?',
			bindings: ['name', '!'],
		})
		expect(toKnexExpr(new DbOperator('+', name, new DbAtom('!')))).to.deep.equal({
			text: '?? || ?',
			bindings: ['name', '!'],
		})
	})

	it('rejects unsupported expressions with an explicit message', () => {
		expect(() => toKnexExpr(new DbOperator('bogusOp', age))).to.throw(
			"Unsupported expression for Knex: 'bogusOp'"
		)
	})

	it('compiles array membership to value-list IN with bound params', () => {
		const compiled = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', [1, 2]), age),
			true
		)
		expect(compiled.text).to.equal('(?? IS NOT NULL AND ?? IN (?, ?))')
		expect(compiled.bindings).to.deep.equal(['age', 'age', 1, 2])
	})

	it('compiles Set membership identically to array membership', () => {
		const fromArray = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', ['a']), name),
			true
		)
		const fromSet = toKnexExpr(
			new DbOperator('includes', new DbCollection('set', ['a']), name),
			true
		)
		expect(fromSet).to.deep.equal(fromArray)
	})

	it('compiles injection-shaped strings as bound params, never interpolation', () => {
		const evil = `x' OR '1'='1`
		const compiled = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', [evil]), name),
			true
		)
		expect(compiled.text).to.not.contain(evil)
		expect(compiled.bindings).to.include(evil)
	})

	it('compiles empty lists to constant false and all-null to IS NULL', () => {
		const empty = toKnexExpr(new DbOperator('includes', new DbCollection('array', []), age), true)
		expect(empty.text).to.contain('1 = 0')
		expect(empty.bindings).to.deep.equal([])
		const nulls = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', [null]), age),
			true
		)
		expect(nulls.text).to.contain('IS NULL')
		expect(nulls.text).to.not.contain('IN')
		expect(nulls.bindings).to.deep.equal(['age'])
		expect(
			toKnexExpr(new DbOperator('includes', new DbCollection('array', []), age))
		).to.deep.equal(empty)
	})

	it('compiles mixed-null lists to IN plus IS NULL branches', () => {
		const compiled = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', [1, null]), age),
			true
		)
		expect(compiled.text).to.contain('IN (?)')
		expect(compiled.text).to.contain('OR')
		expect(compiled.text).to.contain('IS NULL')
		expect(compiled.bindings).to.deep.equal(['age', 'age', 1, 'age'])
	})

	it('compiles nested scalar expressions (projection wraps via marker CASE)', () => {
		const needle = new DbOperator('+', age, new DbAtom(1))
		const compiled = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', [2]), needle),
			true
		)
		expect(compiled.text).to.contain('IN (?)')
		expect(compiled.bindings).to.deep.equal(['age', 1, 'age', 1, 2])
		// Projection wraps the boolean membership in the marker CASE via
		// `toKnexSelect` (see `booleanCase`); the bare `includes` lowering
		// itself stays a total boolean condition.
		const projected = toKnexSelect(
			new DbOperator('includes', new DbCollection('array', [2]), needle)
		)
		expect(typeof projected).to.equal('function')
	})

	it('preserves join-qualified columns inside membership', () => {
		const outer = new DbVariable('__outer.age', {})
		const compiled = toKnexExpr(
			new DbOperator('includes', new DbCollection('array', [1]), outer),
			true,
			{ outerAlias: 'o', innerAlias: 'i' }
		)
		expect(compiled.text).to.contain('IN (?)')
		expect(compiled.text).to.not.contain('__outer')
		expect(compiled.bindings).to.deep.equal(['o', 'age', 'o', 'age', 1])
	})
})

describe('where matrix matches Array results', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('nested predicate returns the same rows as the Array provider', async () => {
		const results = await provider
			.from<User>('users')
			.where((u) => u.age > 18 && (u.name.startsWith('A') || u.age + 1000 > 60000))
			.toArray()
		expect(results.map((r) => r.name)).to.deep.equal(['Alice'])
		expect(executedQueries).to.have.length(1)
	})

	it('column-vs-column comparison works remotely', async () => {
		const results = await provider
			.from<User>('users')
			.where((u) => u.age > u.id)
			.toArray()
		expect(results).to.have.length(4)
		expect(executedQueries).to.have.length(1)
	})

	it('negation works remotely', async () => {
		const notHR = await provider
			.from<User>('users')
			.where((u) => !(u.department === 'HR'))
			.toArray()
		expect(notHR.map((r) => r.name)).to.deep.equal(['Bob', 'David'])
	})
})

describe('expression projection', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('projects UPPER/arithmetic/boolean CASE in one statement', async () => {
		const results = await provider
			.from<User>('users')
			.where((u) => u.age > 20)
			.orderBy((u) => u.age)
			.select((u) => ({
				name: u.name.toUpperCase(),
				bonus: u.age * 2,
				isSenior: u.age >= 30,
			}))
			.toArray()
		expect(results).to.deep.equal([
			{ name: 'ALICE', bonus: 50, isSenior: false },
			{ name: 'DAVID', bonus: 56, isSenior: false },
			{ name: 'BOB', bonus: 60, isSenior: true },
			{ name: 'CHARLIE', bonus: 70, isSenior: true },
		])
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('UPPER(')
	})
})

describe('groupBy aggregations and error paths', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('groups by department with count and avg in one statement', async () => {
		const results = await provider
			.from<User>('users')
			.groupBy(
				(u) => u.department,
				(key, entries) => ({
					department: key,
					count: entries.count(),
					averageAge: entries.avg((i) => i.age),
				})
			)
			.toArray()
		expect(results).to.have.length(2)
		expect(results.find((r: any) => r.department === 'HR')).to.deep.include({
			department: 'HR',
			count: 2,
			averageAge: 30,
		})
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('COUNT(*)')
		expect(executedQueries[0].sql).to.contain('AVG(')
	})

	it('supports expression keys via groupByRaw', async () => {
		// Expression keys now lower to equivalent SQL (`query-language-parity`
		// groupby-subqueries spec): `Math.floor(age/10)` groups by decade.
		const results = await provider
			.from<User>('users')
			.groupBy(
				(u) => Math.floor(u.age / 10),
				(key, entries) => ({ decade: key, count: entries.count() })
			)
			.toArray()
		expect(results).to.have.length(2)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('group by')
		const byDecade = new Map(results.map((r: any) => [r.decade, r.count]))
		expect(byDecade.get(2)).to.equal(2)
		expect(byDecade.get(3)).to.equal(2)
	})
})

describe('filtered aggregations', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('sums over a filtered query without [object Object] in SQL', async () => {
		const sum = await provider
			.from<User>('users')
			.where((u) => u.department === 'HR')
			.sum((u) => u.age)
		expect(sum).to.equal(60)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.not.contain('[object Object]')
		expect(executedQueries[0].bindings).to.include('HR')
	})
})

describe('injection safety', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('never interpolates literals into recorded SQL', async () => {
		// A literal with an injection payload travels as a binding, never as SQL text.
		const results = await provider
			.from<User>('users')
			.where((u) => u.name === `x' OR '1'='1`)
			.toArray()
		expect(results).to.have.length(0)
		expect(executedQueries).to.have.length(1)
		const [q] = executedQueries
		expect(q.sql).to.not.contain(`x' OR '1'='1`)
		expect(q.bindings).to.deep.equal([`x' OR '1'='1`])
		expect(q.sql).to.not.match(/'[^']*'/)
	})

	it('rejects closure-variable capture with an explicit error', async () => {
		// `evil` is a free identifier, not a column: the remote provider
		// cannot capture closure locals, so this must fail loudly rather
		// than emit `where name = evil` (unknown column, or worse).
		const evil = `x' OR '1'='1`
		let error: unknown
		try {
			await provider
				.from<User>('users')
				.where((u) => u.name === evil)
				.toArray()
		} catch (e) {
			error = e
		}
		expect((error as Error)?.message).to.match(/free identifier 'evil'/)
	})
})
