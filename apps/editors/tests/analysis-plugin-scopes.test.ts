import { expect } from 'chai'
import ts from 'typescript'
import { create, type TsProgramLike } from '../src/index'

const BT = String.fromCharCode(96)

function hostFor(files: Record<string, string>): ts.LanguageServiceHost {
	const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ES2020 }
	return {
		getCompilationSettings: () => options,
		getScriptFileNames: () => Object.keys(files),
		getScriptVersion: () => '1',
		getScriptSnapshot: (f) => {
			if (files[f] !== undefined) return ts.ScriptSnapshot.fromString(files[f])
			if (ts.sys.fileExists(f)) {
				const text = ts.sys.readFile(f)
				if (text !== undefined) return ts.ScriptSnapshot.fromString(text)
			}
			return undefined
		},
		getCurrentDirectory: () => '',
		getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
		fileExists: (f) => files[f] !== undefined || ts.sys.fileExists(f),
		readFile: (f) => files[f] ?? ts.sys.readFile(f),
		readDirectory: ts.sys.readDirectory,
		directoryExists: ts.sys.directoryExists,
		getDirectories: ts.sys.getDirectories,
	}
}

const DECLS = [
	'import { lq } from "@linq.ts/lq"',
	'interface Address { city: string; zip?: string }',
	'interface User { name: string; deptId: number; age: number; address: Address; tags: string[] }',
	'interface Dept { id: number; name: string }',
	'declare const users: User[]',
	'declare const depts: Dept[]',
]

function serviceFor(body: string) {
	const src = [...DECLS, `const q = lq${BT}${body}${BT}`].join('\n')
	const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
	const program = ls.getProgram() as unknown as TsProgramLike
	const native = {
		getSemanticDiagnostics: () => [] as unknown[],
		getQuickInfoAtPosition: (...a: unknown[]) =>
			ls.getQuickInfoAtPosition?.(...(a as [string, number])) as unknown as never,
		getCompletionsAtPosition: (...a: unknown[]) =>
			ls.getCompletionsAtPosition?.(...(a as [string, number, never])) as unknown as never,
	}
	const svc = create({
		languageService: native,
		languageServiceHost: {
			readFile: (f: string) => (f === '/f.ts' ? src : undefined),
			getScriptSnapshot: (f: string) =>
				f === '/f.ts' ? ts.ScriptSnapshot.fromString(src) : undefined,
		},
		project: {
			getCompilerOptions: () => ({ plugins: [] }),
			getLanguageService: () => ({ getProgram: () => program }),
		},
	})
	const diags = (svc.getSemanticDiagnostics?.('/f.ts') ?? []) as { messageText: string }[]
	return { svc, src, text: diags.map((d) => d.messageText).join('\n') }
}

describe('lq structured scopes via real plugin (2.1-2.5, 3.3)', () => {
	it('2.1 additional from + let with declaration-before-use', () => {
		const { text } = serviceFor(
			'from u in ${users} from tag in u.tags let label = u.name select label'
		)
		expect(text).to.equal('')
	})

	it('2.1 later unresolvable placeholder is unknown-typed (first-from still null)', () => {
		const { text } = serviceFor('from u in ${users} from x in ${missing} where u.nam != 1 select u')
		expect(text).to.match(/u\.nam/)
	})

	it('2.2 ordinary joins expose both sides with key-side scoping', () => {
		const { text } = serviceFor(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id select u'
		)
		expect(text).to.equal('')
	})

	it('2.2 group join hides consumed var, keeps outer + collection', () => {
		const { text } = serviceFor(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into matches select { n: u.name }'
		)
		expect(text).to.equal('')
	})

	it('2.3 select continuation resets scope; reused names isolated', () => {
		const { text } = serviceFor(
			'from u in ${users} select { title: u.name } into row where row.title select row'
		)
		expect(text).to.equal('')
		const stale = serviceFor(
			'from u in ${users} select { title: u.name } into row where u.age select row'
		)
		expect(stale.text).to.match(/'u'/)
	})

	it('2.4 object projection preserves known fields alongside unknowns', () => {
		const { text } = serviceFor(
			'from u in ${users} select { name: u.name, missing: bogus } into row select row'
		)
		expect(text).to.contain('missing')
	})

	it('2.5 DefaultIfEmpty null extension keeps member feedback', () => {
		const { text } = serviceFor(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from x in g.DefaultIfEmpty() select x'
		)
		expect(text).to.equal('')
		const bad = serviceFor(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from x in g.DefaultIfEmpty() where x.nam select x'
		)
		expect(bad.text).to.match(/x\.nam/)
	})

	it('2.5 explicit DefaultIfEmpty default', () => {
		const { text } = serviceFor(
			'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from x in g.DefaultIfEmpty({ id: 0, name: "?" }) select x'
		)
		expect(text).to.equal('')
	})

	it('3.3 scope isolation through plugin-level definition', () => {
		const body = 'from u in ${users} select u into u select u'
		const { svc, src } = serviceFor(body)
		const usePos = src.lastIndexOf('select u') + 'select '.length
		const defs = (
			svc.getDefinitionAtPosition as (
				f: string,
				p: number
			) => { fileName: string; textSpan: { start: number; length: number } }[]
		)?.('/f.ts', usePos)
		expect(defs?.length ?? 0).to.be.greaterThan(0)
	})

	it('3.3 scope isolation is enforced at the reference layer', async () => {
		const { collectBindings, collectScopedReferences } = await import('../src/navigation')
		const { analyzeTemplate } = await import('../src/typecheck')
		const { buildScopeGraph } = await import('../src/analysis/scopes')
		const { enrichScopeGraph } = await import('../src/analysis/enrich')
		const { schemaElementResolver } = await import('../src/analysis/schema')
		const schemas = new Map([
			[0, { kind: 'array', element: { kind: 'object', members: {} } } as never],
		])
		const rr = schemaElementResolver(schemas)
		const body = 'from u in ${users} select u into u select u'
		const graph = buildScopeGraph(body, (i) => rr(i))
		if (graph) enrichScopeGraph(graph)
		expect(graph?.bindings.filter((b) => b.name === 'u')).to.have.length(2)
		const flat = analyzeTemplate(body, () => new Map())
		expect(flat).to.not.equal(null)
		if (!flat || !graph) return
		const bindings = collectBindings(flat)
		const scoped = collectScopedReferences(flat, graph, { bindings })
		const uses = scoped.filter((r) => r.role === 'var-use')
		const decls = graph.bindings.filter((b) => b.name === 'u')
		const lastDecl = [...decls].sort((a, b2) => b2.declStart - a.declStart)[0]
		const lastUse = uses[uses.length - 1]
		expect(lastUse.bindingId).to.equal(lastDecl.id)
	})

	it('P1 opaque interpolation stays silent (no string vs number)', () => {
		const { text } = serviceFor('from u in ${users} where u.name == ${value} select u')
		expect(text).to.equal('')
	})

	it('P2 join keys accept structured member diagnostics + hover/completion', () => {
		const bad = serviceFor(
			'from u in ${users} join d in ${depts} on u.deptId equals d.nope select u'
		)
		expect(bad.text).to.match(/d\.nope/)
	})

	it('P1 continuation rename edits the active binding only', () => {
		const body = 'from u in ${users} select u into u select u'
		const { svc, src } = serviceFor(body)
		const usePos = src.lastIndexOf('select u') + 'select '.length
		const locs = (
			svc.findRenameLocations as (
				f: string,
				p: number
			) => { fileName: string; textSpan: { start: number; length: number } }[] | undefined
		)?.('/f.ts', usePos)
		const firstDecl = src.indexOf('from u') + 'from '.length
		const contDecl = src.indexOf('into u') + 'into '.length
		const starts = (locs ?? []).map((l) => l.textSpan.start)
		expect(starts, 'rename locations').to.include(contDecl)
		expect(starts, 'rename locations').to.include(usePos)
		expect(starts, 'rename must not touch the earlier binding').to.not.include(firstDecl)
	})

	it('P2-3 continuation declaration span points after into', () => {
		const body = 'from u in ${users} select u into u select u'
		const { svc, src } = serviceFor(body)
		const usePos = src.lastIndexOf('select u') + 'select '.length
		const defs = (
			svc.getDefinitionAtPosition as (
				f: string,
				p: number
			) => { fileName: string; textSpan: { start: number; length: number } }[]
		)?.('/f.ts', usePos)
		const contDecl = src.indexOf('into u') + 'into '.length
		expect(defs?.[0]?.textSpan.start).to.equal(contDecl)
	})

	it('P2 join keys complete + hover through the key-side env', () => {
		const body = 'from u in ${users} join d in ${depts} on u.deptId equals d.'
		const bsrc = [...DECLS, `const q = lq${BT}${body}${BT}`].join('\n')
		const bls = ts.createLanguageService(hostFor({ '/f.ts': bsrc }))
		const bprogram = bls.getProgram() as unknown as TsProgramLike
		const bsvc = create({
			languageService: { getSemanticDiagnostics: () => [] as unknown[] },
			languageServiceHost: {
				readFile: (f: string) => (f === '/f.ts' ? bsrc : undefined),
				getScriptSnapshot: (f: string) =>
					f === '/f.ts' ? ts.ScriptSnapshot.fromString(bsrc) : undefined,
			},
			project: {
				getCompilerOptions: () => ({ plugins: [] }),
				getLanguageService: () => ({ getProgram: () => bprogram }),
			},
		})
		const at = bsrc.indexOf('d.') + 'd.'.length
		const completions = (
			bsvc.getCompletionsAtPosition as (
				f: string,
				p: number,
				o: never
			) => { entries: { name: string }[] }
		)?.('/f.ts', at, {} as never)
		expect(completions?.entries.map((e) => e.name)).to.include('id')
	})

	it('P2-5 dependent source resolves through let bindings', () => {
		const bad = serviceFor('from u in ${users} let v = u from t in v.tags where t.nope select t')
		expect(bad.text).to.match(/t\.nope/)
	})

	it('3.2 nested completion/hover with partial, nullable, and exclusion rules', () => {
		const partial = 'from u in ${users} where u.address.ci select u'
		const psrc = [...DECLS, `const q = lq${BT}${partial}${BT}`].join('\n')
		const pls = ts.createLanguageService(hostFor({ '/f.ts': psrc }))
		const pprogram = pls.getProgram() as unknown as TsProgramLike
		const psvc = create({
			languageService: { getSemanticDiagnostics: () => [] as unknown[] },
			languageServiceHost: {
				readFile: (f: string) => (f === '/f.ts' ? psrc : undefined),
				getScriptSnapshot: (f: string) =>
					f === '/f.ts' ? ts.ScriptSnapshot.fromString(psrc) : undefined,
			},
			project: {
				getCompilerOptions: () => ({ plugins: [] }),
				getLanguageService: () => ({ getProgram: () => pprogram }),
			},
		})
		const at = psrc.indexOf('u.address.ci') + 'u.address.ci'.length
		const completions = (
			psvc.getCompletionsAtPosition as (
				f: string,
				p: number,
				o: never
			) => { entries: { name: string; replacementSpan?: { start: number; length: number } }[] }
		)?.('/f.ts', at, {} as never)
		expect(completions?.entries.map((e) => e.name)).to.include('city')
		const span = completions?.entries.find((e) => e.name === 'city')?.replacementSpan
		expect(span && psrc.slice(span.start, span.start + span.length)).to.equal('ci')
		// Hover on the nested member keeps the property type.
		const full = 'from u in ${users} where u.address.city select u'
		const hsrc = [...DECLS, `const q = lq${BT}${full}${BT}`].join('\n')
		const hls = ts.createLanguageService(hostFor({ '/f.ts': hsrc }))
		const hprogram = hls.getProgram() as unknown as TsProgramLike
		const hsvc = create({
			languageService: {
				getQuickInfoAtPosition: (...a: unknown[]) =>
					hls.getQuickInfoAtPosition?.(...(a as [string, number])) as unknown as never,
			},
			languageServiceHost: {
				readFile: (f: string) => (f === '/f.ts' ? hsrc : undefined),
				getScriptSnapshot: (f: string) =>
					f === '/f.ts' ? ts.ScriptSnapshot.fromString(hsrc) : undefined,
			},
			project: {
				getCompilerOptions: () => ({ plugins: [] }),
				getLanguageService: () => ({ getProgram: () => hprogram }),
			},
		})
		const cityPos = hsrc.indexOf('u.address.city') + 'u.address.'.length
		const qi = (
			hsvc.getQuickInfoAtPosition as (
				f: string,
				p: number
			) => { displayParts?: { text: string }[] } | undefined
		)?.('/f.ts', cityPos)
		expect(qi?.displayParts?.map((d) => d.text).join('') ?? '', 'nested hover').to.contain('string')
	})
})
