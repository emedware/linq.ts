import { readFileSync } from 'node:fs'
import { from, mem } from '@linq.ts/core'
import '@linq.ts/core/mem-delete'
import '@linq.ts/core/mem-insert'
import '@linq.ts/core/mem-merge'
import '@linq.ts/core/mem-update'
import { from as syncFrom } from '@linq.ts/core/sync'
import { expect } from 'chai'
import * as lqEmit from '../src/emit'
import * as lqEmitRead from '../src/emit-read'
import * as lqEmitSync from '../src/emit-sync'
import { GRAMMAR_DEF } from '../src/grammar-def'
import { getMonarchDef, getTextMateGrammar, getTreeSitterRules } from '../src/grammars'
import lq from '../src/index'
import { parseLqBody } from '../src/parser'
import {
	compileBody,
	compileSource,
	findLqTemplates,
	lqPlugin,
	validateSource,
} from '../src/plugin'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-join'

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
		const fn = new Function('__emit', 'users', `return ${compiled.code}.toArray()`) as (
			emit: typeof lqEmitRead,
			u: typeof users
		) => Promise<unknown[]>
		expect(await fn({ ...lqEmitRead, from }, users)).to.deep.equal(runtimeRows)
		expect(await fn({ ...lqEmitRead, from }, users)).to.deep.equal(['b'])
	})
	it('compile mode reports the shared diagnostic for language-invalid shapes', () => {
		// Group-into joins never validate: compile mode reports the shared
		// validation diagnostic.
		const plugin = lqPlugin({ mode: 'compile' })
		const src = lqFile(
			'from u in ${users} group u by u.deptId into g join d in ${depts} on g.key equals d.id select { dept: d.name }'
		)
		expect(validateSource(src, 'f.ts').join(NL)).to.match(/join.*group.*into/)
		expect(() => (plugin.transform as (c: string, id: string) => unknown)(src, 'f.ts')).to.throw(
			/join.*group.*into/
		)
	})

	it('compile mode emits double orderby as the last key list (replace)', () => {
		const plugin = lqPlugin({ mode: 'compile' })
		const out = (plugin.transform as (c: string, id: string) => unknown)(
			lqFile('from u in ${users} orderby u.age orderby u.name select u.name'),
			'f.ts'
		) as { code: string }
		expect(out.code).to.include('.orderBy((u) => (u.name))')
		expect(out.code).to.not.include('u.age')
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

	it('write compile emits parser-free direct-verb calls with parity', async () => {
		// Compiled writes import no `@linq.ts/lq` runtime: the emission calls
		// the `lq/emit` helpers + `from` (@linq.ts/core) only.
		const body = 'update u in ${t} where u.id === ${id} select { age: 34 }'
		const code = compileBody(body)
		expect(code, 'structural write should compile').to.be.a('string')
		expect(code).to.include('constructLqEmitWrite')
		expect(code).to.not.include('constructLqWrite')
		const rows = [{ id: 1, age: 20 }]
		const t = mem.from(rows)
		const execRun = new Function('t', 'id', '__emit', '__from', `return (${code as string})`) as (
			tt: unknown,
			id: number,
			e: typeof lqEmit,
			f: typeof from
		) => { count: () => Promise<number> }
		expect(await execRun(t, 1, lqEmit, from).count()).to.equal(1)
		expect(rows).to.deep.equal([{ id: 1, age: 34 }])
		const rowsR = [{ id: 1, age: 20 }]
		const tR = mem.from(rowsR)
		const rt = lq`update u in ${tR} where u.id === ${1} select { age: 34 }`
		expect(await rt.count()).to.equal(1)
		expect(rowsR).to.deep.equal([{ id: 1, age: 34 }])
		// One placeholder evaluation: wrap expressions that count their calls.
		// NOTE: `code` was already consumed above (single-execution command);
		// recompile a fresh copy for the counting run.
		const code2 = compileBody(body) as string
		let targetEvals = 0
		let idEvals = 0
		const counting = new Function(
			'mkTarget',
			'mkId',
			'__emit',
			'__from',
			`return (${code2.replace(/__v0: \(t\)/, '__v0: (mkTarget())').replace(/__v1: \(id\)/, '__v1: (mkId())')})`
		) as (
			mt: () => unknown,
			mi: () => number,
			e: typeof lqEmit,
			f: typeof from
		) => { count: () => Promise<number> }
		const rows2 = [{ id: 1, age: 20 }]
		const t2 = mem.from(rows2)
		const compiled = counting(
			() => {
				targetEvals++
				return t2
			},
			() => {
				idEvals++
				return 1
			},
			lqEmit,
			from
		)
		expect(targetEvals).to.equal(1)
		expect(idEvals).to.equal(1)
		expect(await compiled.count()).to.equal(1)
		expect(rows2).to.deep.equal([{ id: 1, age: 34 }])
		// Unsupported write shapes fail validation with the shared diagnostic.
		expect(() => compileBody('update u in ${t} orderby u.id select { age: 1 }')).to.throw(
			/orderby.*not supported/
		)
		expect(
			validateSource(lqFile('update u in ${t} orderby u.id select { age: 1 }'), 'f.ts')
		).to.have.length(1)
		// Compile transform splices the emit-helper import (not the runtime import).
		const plugin = lqPlugin({ mode: 'compile' })
		const compiledFile = (plugin.transform as (c: string, id: string) => unknown)(
			`import lq from '@linq.ts/lq'\n${lqFile('delete u in ${t}')}`,
			'f.ts'
		) as { code: string }
		expect(compiledFile.code).to.include('@linq.ts/lq/emit')
		expect(compiledFile.code).to.not.include('constructLqWrite')
		// Async flavor keeps the core barrel write path: no narrow-plugin splice.
		expect(compiledFile.code).to.not.include('mem-cud')
		expect(compiledFile.code).to.not.include('mem-insert')
		expect(compiledFile.code).to.not.include('mem-update')
		// Sync flavor: no narrow-plugin splice either — `emit-sync` imports
		// `SyncWriteOnlyQueryable` from the sync entry, and the opt-in is a
		// hand-written side-effect import when the app needs sync writes.
		const syncPlugin = lqPlugin({ mode: 'compile', flavor: 'sync' })
		const syncWriteFile = (syncPlugin.transform as (c: string, id: string) => unknown)(
			`import { lq } from '@linq.ts/lq/sync-types'\n${lqFile('delete u in ${t}')}`,
			'f.ts'
		) as { code: string }
		expect(syncWriteFile.code).to.include('@linq.ts/lq/emit-sync')
		expect(syncWriteFile.code).to.not.include('__memCud')
		expect(syncWriteFile.code).to.not.include('mem-cud')
		expect(syncWriteFile.code).to.not.include('mem-insert')
		const syncReadFile = (syncPlugin.transform as (c: string, id: string) => unknown)(
			`import { lq } from '@linq.ts/lq/sync-types'\n${lqFile('from u in ${t} where u.id === 1 select u')}`,
			'f.ts'
		) as { code: string }
		expect(syncReadFile.code).to.not.include('mem-cud')
		expect(syncReadFile.code).to.not.include('mem-order')
		void compiled
	})
	it('sync flavor emits constructLqEmitWriteSync with sync result modes', async () => {
		// Sync write templates compile to the sync helper (no async class,
		// non-thenable, sync dispatch) with identical result-mode semantics.
		const body = 'update u in ${t} where u.id === ${id} select { age: 34 }'
		const code = compileBody(body, { flavor: 'sync' })
		expect(code, 'sync write should compile').to.be.a('string')
		expect(code).to.include('constructLqEmitWriteSync')
		expect(code).to.not.include('constructLqWrite')
		// Default flavor keeps the async helper.
		expect(compileBody(body)).to.include('constructLqEmitWrite(')
		const rows = [{ id: 1, age: 20 }]
		const t = syncFrom(rows)
		// Emitted sync writes close over module-level `__from` only;
		// the class edge lives inside `emit-sync` itself.
		const execRun = new Function('t', 'id', '__emit', '__from', `return (${code as string})`) as (
			t: unknown,
			id: number,
			e: typeof lqEmitSync,
			f: typeof syncFrom
		) => { count(): number; toArray(): { age: number }[] }
		const cmd = execRun(t, 1, lqEmitSync, syncFrom)
		expect((cmd as unknown as { then?: unknown }).then).to.equal(undefined)
		expect(cmd.count()).to.equal(1)
		expect(rows).to.deep.equal([{ id: 1, age: 34 }])
		// rows-first shares one execution with later count-from-length.
		const rows2 = [{ id: 1, age: 20 }]
		const t2 = syncFrom(rows2)
		const cmd2 = execRun(t2, 1, lqEmitSync, syncFrom)
		expect(cmd2.toArray()).to.deep.equal([{ id: 1, age: 34 }])
		expect(cmd2.count()).to.equal(1)
		// count-first rejects later toArray with a result-mode error.
		const rows3 = [{ id: 1, age: 20 }]
		const t3 = syncFrom(rows3)
		const cmd3 = execRun(t3, 1, lqEmitSync, syncFrom)
		expect(cmd3.count()).to.equal(1)
		expect(() => cmd3.toArray()).to.throw(/count mode/)
	})
	it('write compile covers source-driven update/delete with runtime parity', async () => {
		// Update: compiled and runtime construction each evaluate every
		// referenced placeholder once with zero construction-time mutation.
		const uBody =
			'update u in ${t} from s in ${st} on u.id equals s.id where s.id === ${id} select { name: s.name }'
		const uCode = compileBody(uBody)
		expect(uCode, 'source-driven update should compile').to.be.a('string')
		expect(uCode).to.include('constructLqEmitWrite')
		expect(uCode).to.not.include('constructLqWrite')
		const rows = [{ id: 1, name: 'A' }]
		const rowsR = [{ id: 1, name: 'A' }]
		const t = mem.from(rows)
		const tR = mem.from(rowsR)
		type UpdateCmd = { count: () => Promise<number> }
		let targetEvals = 0
		let srcEvals = 0
		let idEvals = 0
		const staged = [{ id: 1, name: 'B' }]
		const counting = new Function(
			'mkTarget',
			'mkSrc',
			'mkId',
			'__from',
			'__emit',
			`return (${(uCode as string)
				.replace(/__v0: \(t\)/, '__v0: (mkTarget())')
				.replace(/__v1: \(st\)/, '__v1: (mkSrc())')
				.replace(/__v2: \(id\)/, '__v2: (mkId())')})`
		) as (
			mt: () => typeof t,
			ms: () => unknown,
			mi: () => number,
			f: typeof from,
			e: typeof lqEmit
		) => UpdateCmd
		const compiled = counting(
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
			},
			from,
			lqEmit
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
		const dt = mem.from(dRows)
		const dtR = mem.from(dRowsR)
		const gone = [{ id: 2 }]
		const dFn = new Function('t', 'g', 'id', '__from', '__emit', `return (${dCode as string})`) as (
			tt: typeof dt,
			gg: unknown,
			ii: number,
			f: typeof from,
			e: typeof lqEmit
		) => UpdateCmd & { toArray: () => Promise<unknown[]> }
		expect(await dFn(dt, gone, 2, from, lqEmit).toArray()).to.deep.equal([{ id: 2, name: 'B' }])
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
	it('ignores quoted tag openers without swallowing a following query', () => {
		const query = `lq${BT}from u in \${users} select u${BT}`
		for (const example of [
			`expect(diags[0].start).to.be.greaterThanOrEqual(badOp.indexOf('lq${BT}'))`,
			`const example = "lq${BT}not a query${BT}"`,
			`// lq${BT}not a query${BT}`,
			`/* lq${BT}not a query${BT} */`,
		]) {
			const source = `${example}\nconst q = ${query}`
			const found = findLqTemplates(source)
			expect(found).to.have.length(1)
			expect(source.slice(found[0].start, found[0].end)).to.equal(query)
			expect(validateSource(source, 'f.ts')).to.deep.equal([])
		}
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
	it('ignores tag mentions in comments and prose', () => {
		// Regression: prose like "a `lq` command" matched `lq` + backtick,
		// swallowing real code as a phantom template with a misleading error.
		const src = [
			'// one compiled sync `lq` command: insert rows, then display them',
			'// no `@linq.ts/lq` runtime import.',
			`lq${BT}from u in \${users} select u${BT}`,
		].join(NL)
		expect(findLqTemplates(src)).to.have.length(1)
		expect(validateSource(src, 'f.ts')).to.deep.equal([])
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
	it('excludes host strings and comments from the TextMate injection', () => {
		const grammar = JSON.parse(
			readFileSync(
				new URL(
					'../../../apps/editors/generated/vscode-lq/lq.injection.tmLanguage.json',
					import.meta.url
				),
				'utf8'
			)
		)
		for (const selector of grammar.injectionSelector.split(',')) {
			expect(selector).to.include('-string')
			expect(selector).to.include('-comment')
		}
	})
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
	it('emit entry stays parser-free (import boundary)', () => {
		const src = readFileSync(new URL('../src/emit.ts', import.meta.url), 'utf8')
		expect(src).to.not.match(/from\s+['"]\.\/(parser|desugar|plugin)['"]/)
		expect(src).to.not.match(/require\(['"]\.\/(parser|desugar|plugin)['"]\)/)
		expect(src).to.not.match(/from\s+['"]acorn['"]/)
		expect(src).to.not.match(/require\(['"]acorn['"]\)/)
		expect(src).to.not.match(/\bunplugin\b/i)
	})
})
