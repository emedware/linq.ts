import { readFileSync } from 'node:fs'
import { from } from '@linq.ts/core'
import { expect } from 'chai'
import { GRAMMAR_DEF } from '../src/grammar-def'
import { getMonarchDef, getTextMateGrammar, getTreeSitterRules } from '../src/grammars'
import { parseLqBody } from '../src/parser'
import {
	compileBody,
	compileSource,
	findLqTemplates,
	lqPlugin,
	validateSource,
} from '../src/plugin'

// File samples embed raw lq`...` templates. A block comment holds the
// backtick char so no test source ever nests template literals (BT === '`').
const BT = '/*`*/'.slice(2, 3)
const NL = '\n'
const SQ = "'"

function lqFile(body: string): string {
	return `const q = lq${BT}${body}${BT}`
}

describe('lq-build-plugin', () => {
	it('validate-only fails the build naming clause 2 + unknown var', () => {
		const errors = validateSource(lqFile('from u in ${users} where x > 0 select u'), 'file.ts')
		expect(errors.join(NL)).to.match(/clause 2/)
		expect(errors.join(NL)).to.match(/x/)
	})
	it('validate-only passes clean templates', () => {
		expect(validateSource(lqFile('from u in ${users} select u'), 'f.ts')).to.deep.equal([])
	})
	it('validate-only passes a realistic file with mixed templates', () => {
		const src = [
			`import lq from ${SQ}@linq.ts/lq${SQ}`,
			`const a = lq${BT}from u in \${users} where u.age > 20 orderby u.dept, u.age descending select u.name${BT}`,
			'const b = lq' +
				BT +
				'from u in ${users} join d in ${depts} on u.deptId equals d.id into g select { name: u.name, n: g.count() }' +
				BT,
		].join(NL)
		expect(validateSource(src, 'app.ts')).to.deep.equal([])
		const plugin = lqPlugin({ mode: 'validate-only' })
		expect((plugin.transform as (c: string, id: string) => unknown)(src, 'app.ts')).to.equal(null)
	})
	it('transform throws on typo (fails the build)', () => {
		const plugin = lqPlugin({ mode: 'validate-only' })
		expect(() =>
			(plugin.transform as (c: string, id: string) => unknown)(
				lqFile('from u in ${users} where x > 0 select u'),
				'f.ts'
			)
		).to.throw(/clause 2/)
	})
	it('compile mode emits the equivalent method chain with a sourcemap', () => {
		const plugin = lqPlugin({ mode: 'compile' })
		const out = (plugin.transform as (c: string, id: string) => unknown)(
			lqFile('from u in ${users} where u.age > 25 select u.name'),
			'f.ts'
		) as { code: string; map: { version: number } }
		expect(out.code).to.include('.where((u) => (u.age > 25))')
		expect(out.code).to.include('.select((u) => (u.name))')
		expect(out.map.version).to.equal(3)
	})
	it('compile mode parity: emitted calls return runtime-identical rows', async () => {
		const users = [
			{ name: 'a', age: 20 },
			{ name: 'b', age: 30 },
		]
		const [compiled] = compileSource(
			lqFile('from u in ${users} where u.age > 25 select u.name'),
			'f.ts'
		)
		const runtimeRows = await from(users)
			.where((u) => u.age > 25)
			.select((u) => u.name)
			.toArray()
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function('from', 'users', `return ${compiled.code}.toArray()`) as (
			f: typeof from,
			u: typeof users
		) => Promise<unknown[]>
		expect(await fn(from, users)).to.deep.equal(runtimeRows)
		expect(await fn(from, users)).to.deep.equal(['b'])
	})
	it('compile mode falls back to the runtime tag when not statically analyzable', () => {
		// Double orderby replaces (runtime semantics) but has no single-chain emission:
		// validation passes, yet compile leaves it for the runtime tag.
		const plugin = lqPlugin({ mode: 'compile' })
		const src = lqFile('from u in ${users} orderby u.age orderby u.name select u.name')
		expect(validateSource(src, 'f.ts')).to.deep.equal([])
		expect((plugin.transform as (c: string, id: string) => unknown)(src, 'f.ts')).to.equal(null)
	})
	it('write validation uses the shared write path with runtime-identical diagnostics', () => {
		expect(validateSource(lqFile('delete u in ${t}'), 'f.ts')).to.deep.equal([])
		expect(validateSource(lqFile('insert in ${t} select { id: 1 }'), 'f.ts')).to.deep.equal([])
		expect(validateSource(lqFile('update u in ${t} select { age: 1 }'), 'f.ts')).to.deep.equal([])
		expect(validateSource(lqFile('delete u in ${t} select { age: 1 }'), 'f.ts').join(NL)).to.match(
			/takes no terminal `select`/
		)
		expect(
			validateSource(lqFile('update u in ${t} orderby u.id select { age: 1 }'), 'f.ts').join(NL)
		).to.match(/orderby.*not supported in a write template/)
		expect(
			validateSource(lqFile('update u in ${t} where y select { age: 1 }'), 'f.ts').join(NL)
		).to.match(/unknown range variable 'y'/)
	})

	it('write compile emits via the shared constructor with one evaluation and runtime parity', async () => {
		const { constructLqWrite } = await import('../src/desugar')
		const { MemCrudProvider } = await import('@linq.ts/core')
		const { directCrud } = await import('@linq.ts/core/direct')
		// Runtime/compile parity: same computed update, same affected count.
		const body = 'update u in ${t} where u.id === ${id} select { age: 34 }'
		const code = compileBody(body)
		expect(code, 'structural write should compile').to.be.a('string')
		expect(code).to.include('constructLqWrite')
		const rows = [{ id: 1, age: 20 }]
		const rowsR = [{ id: 1, age: 20 }]
		const t = directCrud(MemCrudProvider.instance).from(rows)
		const tR = directCrud(MemCrudProvider.instance).from(rowsR)
		void tR
		type BuiltWrite = ReturnType<typeof constructLqWrite>
		const fn = new Function('constructLqWrite', 't', 'id', `return (${code as string})`) as (
			c: typeof constructLqWrite,
			tt: typeof t,
			id: number
		) => BuiltWrite
		// One placeholder evaluation: wrap expressions that count their calls.
		let targetEvals = 0
		let idEvals = 0
		const counting = new Function(
			'constructLqWrite',
			'mkTarget',
			'mkId',
			`return (${(code as string).replace(/__v0: \(t\)/, '__v0: (mkTarget())').replace(/__v1: \(id\)/, '__v1: (mkId())')})`
		) as (c: typeof constructLqWrite, mt: () => typeof t, mi: () => number) => BuiltWrite
		const mkTarget = () => {
			targetEvals++
			return t
		}
		const mkId = () => {
			idEvals++
			return 1
		}
		const compiled = counting(constructLqWrite, mkTarget, mkId)
		expect(targetEvals).to.equal(1)
		expect(idEvals).to.equal(1)
		// Zero construction-time mutation: rows untouched until the terminal runs.
		expect(rows).to.deep.equal([{ id: 1, age: 20 }])
		const [a, b] = await Promise.all([compiled.count(), compiled.count()])
		expect(a).to.equal(1)
		expect(b).to.equal(1)
		expect(rows).to.deep.equal([{ id: 1, age: 34 }])
		const lq = (await import('../src/index')).default
		const rt = lq`update u in ${tR} where u.id === ${1} select { age: 34 }`
		expect(await rt.count()).to.equal(1)
		expect(rowsR).to.deep.equal([{ id: 1, age: 34 }])
		// One execution under repeat consumption: same instance, shared result.
		expect(await compiled.count()).to.equal(1)
		// Unsupported emission shapes fall back to the runtime tag.
		expect(compileBody('update u in ${t} orderby u.id select { age: 1 }')).to.equal(null)
		expect(
			validateSource(lqFile('update u in ${t} orderby u.id select { age: 1 }'), 'f.ts')
		).to.have.length(1)
		// Sourcemapped diagnostics: compile mode surfaces validation errors identically.
		const plugin = lqPlugin({ mode: 'compile' })
		expect(() =>
			(plugin.transform as (c: string, id: string) => unknown)(
				lqFile('update u in ${t} orderby u.id select { age: 1 }'),
				'f.ts'
			)
		).to.throw(/not supported in a write template/)
		// Compile transform splices the shared-helper import for writes.
		const compiledFile = (plugin.transform as (c: string, id: string) => unknown)(
			`import lq from '@linq.ts/lq'\n${lqFile('delete u in ${t}')}`,
			'f.ts'
		) as { code: string }
		expect(compiledFile.code).to.include('constructLqWrite')
		void fn
	})

	it('write compile covers source-driven update/delete with runtime parity', async () => {
		const { constructLqWrite } = await import('../src/desugar')
		const { MemCrudProvider } = await import('@linq.ts/core')
		const { directCrud } = await import('@linq.ts/core/direct')
		const { default: lq } = await import('../src/index')
		// Update: compiled and runtime construction each evaluate every
		// referenced placeholder once with zero construction-time mutation.
		const uBody =
			'update u in ${t} from s in ${st} on u.id equals s.id where s.id === ${id} select { name: s.name }'
		const uCode = compileBody(uBody)
		expect(uCode, 'source-driven update should compile').to.be.a('string')
		expect(uCode).to.include('constructLqWrite')
		expect(uCode).to.include('targetKey')
		const rows = [{ id: 1, name: 'A' }]
		const rowsR = [{ id: 1, name: 'A' }]
		const t = directCrud(MemCrudProvider.instance).from(rows)
		const tR = directCrud(MemCrudProvider.instance).from(rowsR)
		type BuiltWrite = ReturnType<typeof constructLqWrite>
		let targetEvals = 0
		let srcEvals = 0
		let idEvals = 0
		const staged = [{ id: 1, name: 'B' }]
		const counting = new Function(
			'constructLqWrite',
			'mkTarget',
			'mkSrc',
			'mkId',
			`return (${(uCode as string)
				.replace(/__v0: \(t\)/, '__v0: (mkTarget())')
				.replace(/__v1: \(st\)/, '__v1: (mkSrc())')
				.replace(/__v2: \(id\)/, '__v2: (mkId())')})`
		) as (
			c: typeof constructLqWrite,
			mt: () => typeof t,
			ms: () => unknown,
			mi: () => number
		) => BuiltWrite
		const compiled = counting(
			constructLqWrite,
			() => {
				targetEvals++
				return t
			},
			() => {
				srcEvals++
				return staged
			},
			() => {
				idEvals++
				return 1
			}
		)
		expect(targetEvals).to.equal(1)
		expect(srcEvals).to.equal(1)
		expect(idEvals).to.equal(1)
		expect(rows).to.deep.equal([{ id: 1, name: 'A' }])
		expect(await compiled.count()).to.equal(1)
		expect(rows).to.deep.equal([{ id: 1, name: 'B' }])
		const rt = lq`update u in ${tR} from s in ${staged} on u.id equals s.id where s.id === 1 select { name: s.name }`
		expect(await rt.count()).to.equal(1)
		expect(rowsR).to.deep.equal([{ id: 1, name: 'B' }])
		// Delete: one evaluation, pre-image parity.
		const dCode = compileBody(
			'delete u in ${t} from s in ${g} on u.id equals s.id where s.id === ${id}'
		)
		expect(dCode, 'source-driven delete should compile').to.be.a('string')
		const dRows = [
			{ id: 1, name: 'A' },
			{ id: 2, name: 'B' },
		]
		const dRowsR = [
			{ id: 1, name: 'A' },
			{ id: 2, name: 'B' },
		]
		const dt = directCrud(MemCrudProvider.instance).from(dRows)
		const dtR = directCrud(MemCrudProvider.instance).from(dRowsR)
		const gone = [{ id: 2 }]
		const dFn = new Function('constructLqWrite', 't', 'g', 'id', `return (${dCode as string})`) as (
			c: typeof constructLqWrite,
			tt: typeof dt,
			gg: unknown,
			ii: number
		) => BuiltWrite
		expect(await dFn(constructLqWrite, dt, gone, 2).toArray()).to.deep.equal([{ id: 2, name: 'B' }])
		expect(
			await lq`delete u in ${dtR} from s in ${gone} on u.id equals s.id where s.id === 2`.toArray()
		).to.deep.equal([{ id: 2, name: 'B' }])
		// Sourcemapped diagnostics: key-scope errors surface identically.
		expect(
			validateSource(
				lqFile('update u in ${t} from s in ${st} on x.id equals s.id select { name: s.name }'),
				'f.ts'
			).join(NL)
		).to.match(/unknown range variable 'x'/)
		expect(
			validateSource(
				lqFile('delete u in ${t} from s in ${st} on u.id equals s.id select { id: 1 }'),
				'f.ts'
			).join(NL)
		).to.match(/takes no terminal/)
	})
	it('finds template spans', () => {
		expect(findLqTemplates(`a lq${BT}from u in x select u${BT} b`)).to.have.length(1)
	})
	it('finds generic calls like lq<Row>`...`', () => {
		const src = `const q = lq<Row>${BT}from u in \${users} select u${BT}`
		const found = findLqTemplates(src)
		expect(found).to.have.length(1)
		expect(src.slice(found[0].start, found[0].end)).to.equal(src.slice('const q = '.length))
		expect(validateSource(src, 'f.ts')).to.deep.equal([])
	})
	it('build plugin honours the tag option', () => {
		const src = `const q = linq${BT}from u in \${users} where x > 0 select u${BT}`
		const plugin = lqPlugin({ tag: 'linq' })
		expect(() => (plugin.transform as (c: string, id: string) => unknown)(src, 'f.ts')).to.throw(
			/clause 2/
		)
		const defaultPlugin = lqPlugin()
		expect((defaultPlugin.transform as (c: string, id: string) => unknown)(src, 'f.ts')).to.equal(
			null
		)
	})
	it('honours a custom tag name', () => {
		const custom = `const q = linq${BT}from u in \${users} select u${BT}`
		expect(findLqTemplates(custom, 'linq')).to.have.length(1)
		expect(findLqTemplates(custom)).to.have.length(0)
		expect(validateSource(custom, 'f.ts', 'linq')).to.deep.equal([])
		const bad = `const q = linq${BT}from u in \${users} where x > 0 select u${BT}`
		expect(validateSource(bad, 'f.ts', 'linq').join(NL)).to.match(/clause 2/)
		expect(validateSource(bad, 'f.ts')).to.deep.equal([])
	})
})

describe('lq-grammars', () => {
	it('single-source: every clause keyword appears in all builders', () => {
		const tm = JSON.stringify(getTextMateGrammar())
		const mo = JSON.stringify(getMonarchDef())
		const ts = getTreeSitterRules()
		for (const kw of GRAMMAR_DEF.clauses) {
			expect(tm).to.include(kw)
			expect(mo).to.include(kw)
			expect(ts).to.include(kw)
		}
	})
	it('write keywords lex as clauses/heads but stay expressions as members/keys', () => {
		const NUL = String.fromCharCode(0)
		// Clause heads split; member/object-key spellings stay expressions.
		const q = parseLqBody(
			`update u in ${NUL}0${NUL} where u.delete === ${NUL}1${NUL} select { update: u.update }`,
			2
		)
		expect(q.clauses.map((c) => c.kind)).to.deep.equal(['update', 'where', 'select'])
		const del = parseLqBody(`delete u in ${NUL}0${NUL} where u.archived`, 1)
		expect(del.clauses.map((c) => c.kind)).to.deep.equal(['delete', 'where'])
		const ins = parseLqBody(`insert in ${NUL}0${NUL} select { id: 1 }`, 1)
		expect(ins.clauses.map((c) => c.kind)).to.deep.equal(['insert', 'select'])
		// Generated artifacts carry the write keywords as clause keywords…
		const tm = JSON.stringify(getTextMateGrammar())
		for (const kw of ['update', 'delete', 'insert']) {
			expect(tm).to.include(kw)
		}
		// …with the member-position guard, so `u.delete` colours as property.
		expect(tm).to.include('(?<![.A-Za-z0-9_])')
	})
	it('member named like a keyword lexes as member, clause still splits', () => {
		const NUL = String.fromCharCode(0)
		const q = parseLqBody(`from u in ${NUL}0${NUL} where u.where > 0 select u`, 1)
		expect(q.clauses.map((c) => c.kind)).to.deep.equal(['from', 'where', 'select'])
		const tm = JSON.stringify(getTextMateGrammar())
		expect(tm).to.include('where')
	})
	it('runtime entry never imports node-only plugin (import boundary)', () => {
		const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
		expect(src).to.not.match(/from\s+['"]\.\/plugin['"]/)
		expect(src).to.not.match(/require\(['"]\.\/plugin['"]\)/)
		expect(src).to.not.match(/\bunplugin\b/i)
	})
})
