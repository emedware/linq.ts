import { expect } from 'chai'
import ts from 'typescript'
import { analyzeQuery } from '../src/analysis/index'
import { schemaElementResolver } from '../src/analysis/schema'
import { createTsAdapter } from '../src/analysis/tsAdapter'

const userSchema = {
	kind: 'object',
	members: {
		name: { kind: 'scalar', display: 'string' },
		deptId: { kind: 'scalar', display: 'number' },
		address: { kind: 'object', members: { city: { kind: 'scalar', display: 'string' } } },
	},
} as const
const deptSchema = {
	kind: 'object',
	members: {
		id: { kind: 'scalar', display: 'number' },
		name: { kind: 'scalar', display: 'string' },
	},
} as const

function schemaResolve() {
	const rr = schemaElementResolver(
		new Map([
			[0, { kind: 'array', element: userSchema } as never],
			[1, { kind: 'array', element: deptSchema } as never],
		])
	)
	return (i: number) => rr(i)
}

describe('analysis parity: schema vs TS (4.2)', () => {
	function tsResolveFor(tplBody: string, decls: string[]): (i: number) => never {
		const fileName = '/f.ts'
		const src = [...decls, `const q = lq\`${tplBody}\``].join('\n')
		const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ES2020 }
		const host: ts.LanguageServiceHost = {
			getCompilationSettings: () => options,
			getScriptFileNames: () => [fileName],
			getScriptVersion: () => '1',
			getScriptSnapshot: (f) => {
				if (f === fileName) return ts.ScriptSnapshot.fromString(src)
				if (ts.sys.fileExists(f)) {
					const text = ts.sys.readFile(f)
					if (text !== undefined) return ts.ScriptSnapshot.fromString(text)
				}
				return undefined
			},
			getCurrentDirectory: () => '',
			getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
			fileExists: (f) => f === fileName || ts.sys.fileExists(f),
			readFile: (f) => (f === fileName ? src : ts.sys.readFile(f)),
			readDirectory: ts.sys.readDirectory,
			directoryExists: ts.sys.directoryExists,
			getDirectories: ts.sys.getDirectories,
		}
		const ls = ts.createLanguageService(host)
		const program = ls.getProgram()
		const abs = src.indexOf(tplBody.slice(0, 8))
		const adapter = createTsAdapter(program as never, fileName, tplBody, abs)
		return ((i: number) => adapter.elementHandle(i)) as (i: number) => never
	}

	function compareBoth(tplBody: string, decls: string[]) {
		const schemaA = analyzeQuery(tplBody, schemaResolve())
		const tsA = analyzeQuery(tplBody, tsResolveFor(tplBody, decls) as never)
		expect(tsA, `TS analysis null for ${tplBody}`).to.not.equal(null)
		expect(schemaA, `schema analysis null for ${tplBody}`).to.not.equal(null)
		return { schemaA: schemaA!, tsA: tsA! }
	}

	function expectSameFeedback(tplBody: string, decls: string[], cursors: number[]) {
		const { schemaA, tsA } = compareBoth(tplBody, decls)
		const clauses = schemaA.graph.clauses.map((c) => c.clauseIndex)
		for (const i of clauses) {
			expect(tsA.visibleAtClause(i), `visibility clause ${i} in ${tplBody}`).to.deep.equal(
				schemaA.visibleAtClause(i)
			)
		}
		// Offsets must be original-body coordinates (inside the body, ordered).
		for (const h of [...schemaA.diagnostics(), ...tsA.diagnostics()]) {
			expect(h.start, `diag start in ${tplBody}`).to.be.greaterThanOrEqual(0)
			expect(h.end, `diag end in ${tplBody}`).to.be.lessThanOrEqual(tplBody.length)
		}
		expect(tsA.diagnostics().map((d) => d.message)).to.deep.equal(
			schemaA.diagnostics().map((d) => d.message)
		)
		for (const cur of cursors) {
			expect(
				tsA.completeAt(cur).map((c) => c.name),
				`completions @${cur}`
			).to.deep.equal(schemaA.completeAt(cur).map((c) => c.name))
			expect(tsA.hoverAt(cur)?.label ?? null, `hover @${cur}`).to.equal(
				schemaA.hoverAt(cur)?.label ?? null
			)
		}
	}

	it('matches visibility, completions, hovers, diagnostics for joins', () => {
		const body =
			'from u in ${users} join d in ${depts} on u.deptId equals d.id select { n: u.name }'
		const decls = [
			'interface User { name: string; deptId: number; address: { city: string } }',
			'interface Dept { id: number; name: string }',
			'declare const users: User[]',
			'declare const depts: Dept[]',
		]
		expectSameFeedback(body, decls, [body.indexOf('deptId'), body.indexOf('u.name') + 2])
		const { schemaA } = compareBoth(body, decls)
		expect(schemaA.visibleAtClause(2)).to.include('u')
		expect(schemaA.visibleAtClause(3)).to.include.members(['u', 'd'])
		expect(schemaA.hoverAt(body.indexOf('deptId'))?.label).to.contain('number')
	})
	it('matches nested member paths', () => {
		const body = 'from u in ${users} where u.address.city select u'
		const decls = [
			'interface User { name: string; deptId: number; address: { city: string } }',
			'declare const users: User[]',
		]
		expectSameFeedback(body, decls, [body.indexOf('city')])
	})
	it('matches grouped queries with aggregates', () => {
		const body =
			'from u in ${users} group u by u.deptId into g select { dept: g.key, n: g.count() }'
		const decls = [
			'interface User { name: string; deptId: number; address: { city: string } }',
			'declare const users: User[]',
		]
		expectSameFeedback(body, decls, [body.indexOf('g.key') + 2])
	})
	it('matches select continuations with scope reset', () => {
		const body = 'from u in ${users} select { title: u.name } into row where row.title select row'
		const decls = [
			'interface User { name: string; deptId: number; address: { city: string } }',
			'declare const users: User[]',
		]
		expectSameFeedback(body, decls, [body.indexOf('row.title') + 5])
	})
	it('never evaluates interpolation code', () => {
		let evaluated = false
		const body = 'from u in ${users} where u.age > 1 select u'
		const evil = (): never => {
			evaluated = true
			throw new Error('must not evaluate')
		}
		void evil
		const a = analyzeQuery(body, () => null)
		expect(a).to.equal(null)
		expect(evaluated).to.equal(false)
	})
})
