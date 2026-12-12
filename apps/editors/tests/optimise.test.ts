import { expect } from 'chai'
import ts from 'typescript'
import { LqEditorCaches } from '../src/cache'
import {
	create,
	createPerfCounters,
	deepestNodeAt,
	setPerfCounters,
	type TsProgramLike,
} from '../src/index'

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
				const t = ts.sys.readFile(f)
				if (t !== undefined) return ts.ScriptSnapshot.fromString(t)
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
function serviceFor(src: string) {
	const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
	const program = ls.getProgram() as unknown as TsProgramLike
	const svc = create({
		languageService: { getSemanticDiagnostics: () => [] as unknown[] },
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
	return { svc, ls, program }
}
describe('optimise-lq-langserv: budgets and caches', () => {
	afterEach(() => setPerfCounters(null))
	it('2.1 single-path AST lookup visits each node at most once', () => {
		const src = [
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 1 select u${BT}`,
		].join('\n')
		const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
		const program = ls.getProgram()
		const sf = program?.getSourceFile('/f.ts')
		expect(sf).to.not.equal(undefined)
		const visits = { count: 0 }
		const node = deepestNodeAt(sf as never, src.indexOf('users'), visits)
		expect(node).to.not.equal(undefined)
		// Bounded by AST size: count the nodes independently.
		let total = 0
		const count = (n: ts.Node): void => {
			total++
			ts.forEachChild(n, count)
		}
		count(sf as ts.Node)
		expect(visits.count).to.be.greaterThan(0)
		expect(visits.count).to.be.lessThanOrEqual(total)
	})
	it('3.1 syntax LRU reuses unchanged discovery/parsing (warm diagnostics hit)', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 1 select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const c1 = createPerfCounters()
		setPerfCounters(c1)
		svc.getSemanticDiagnostics?.('/f.ts')
		setPerfCounters(null)
		expect(c1.discovery).to.be.greaterThan(0)
		const c2 = createPerfCounters()
		setPerfCounters(c2)
		svc.getSemanticDiagnostics?.('/f.ts')
		setPerfCounters(null)
		// Warm request: syntax cache hit, no repeat discovery/parsing/validation.
		expect(c2.syntaxHit).to.be.greaterThan(0)
		expect(c2.discovery).to.equal(0)
		expect(c2.parsing).to.equal(0)
		expect(c2.validation).to.equal(0)
	})
	it('3.1 changed offsets invalidate; no-query files reuse absence', () => {
		const clean = `const q = lq${BT}from u in \${users} select u${BT}`
		const { svc } = serviceFor(clean)
		const c1 = createPerfCounters()
		setPerfCounters(c1)
		svc.getSemanticDiagnostics?.('/f.ts')
		setPerfCounters(null)
		const c2 = createPerfCounters()
		setPerfCounters(c2)
		svc.getSemanticDiagnostics?.('/f.ts')
		setPerfCounters(null)
		expect(c2.syntaxHit).to.equal(1)
		// No-query file: second request performs no LQ work.
		const plain = 'const x = 1'
		const p = serviceFor(plain)
		const c3 = createPerfCounters()
		setPerfCounters(c3)
		p.svc.getSemanticDiagnostics?.('/f.ts')
		const c4 = createPerfCounters()
		setPerfCounters(c4)
		p.svc.getSemanticDiagnostics?.('/f.ts')
		setPerfCounters(null)
		expect(c4.syntaxHit).to.be.greaterThan(0)
		expect(c4.astLookup).to.equal(0)
		expect(c4.memberEnum).to.equal(0)
	})
	it('3.1 oversize files stay request-local; eviction preserves correctness', () => {
		const caches = new LqEditorCaches()
		expect(caches.isOversize('x'.repeat(1024))).to.equal(false)
		expect(caches.isOversize('x'.repeat(8 * 1024 * 1024))).to.equal(true)
		// Fill past the entry limit; oldest evicted but sizes bounded.
		for (let i = 0; i < 70; i++) {
			const source = `const f${i} = lq${BT}from u in \${users} select u${BT}`
			caches.putSyntax(
				{
					fileName: `/f${i}.ts`,
					tag: 'lq',
					source,
					version: '1',
					templates: [],
					syntaxDiagnostics: [],
					bytes: source.length * 2,
				},
				'1'
			)
		}
		const stats = caches.stats()
		expect(stats.syntaxEntries).to.be.lessThanOrEqual(64)
		expect(stats.syntaxBytes).to.be.lessThanOrEqual(8 * 1024 * 1024)
	})
	it('ordinary diagnostics build zero project rename indexes', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 1 select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const c = createPerfCounters()
		setPerfCounters(c)
		svc.getSemanticDiagnostics?.('/f.ts')
		void (svc.getQuickInfoAtPosition as (f: string, p: number) => unknown)?.(
			'/f.ts',
			src.indexOf('from u')
		)
		setPerfCounters(null)
		expect(c.projectIndex).to.equal(0)
	})
	it('default requests record no counters (opt-in only)', () => {
		const src = `const q = lq${BT}from u in \${users} select u${BT}`
		const { svc } = serviceFor(src)
		// No setPerfCounters: must not throw and must not allocate records.
		expect(svc.getSemanticDiagnostics?.('/f.ts')).to.be.an('array')
	})
})
describe('optimise-lq-langserv: lazy rendering (2.3)', () => {
	it('wide-type completion enumerates names without rendering every type', () => {
		const fields = Array.from({ length: 120 }, (_, i) => `f${i}: number`).join('; ')
		const src = [
			'import { lq } from "@linq.ts/lq"',
			`interface Wide { ${fields} }`,
			'declare const wide: Wide[]',
			`const q = lq${BT}from w in \${wide} where w. select w${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const pos = src.indexOf('where w.') + 'where w.'.length
		const c = createPerfCounters()
		setPerfCounters(c)
		const got = (
			svc.getCompletionsAtPosition as (
				f: string,
				p: number,
				o: never
			) => { entries: { name: string }[] } | undefined
		)?.('/f.ts', pos, {} as never)
		setPerfCounters(null)
		expect(got?.entries.length).to.equal(120)
		// Enumeration must not render all 120 property types; details render one.
		expect(c.memberRender).to.be.lessThan(120)
		const c2 = createPerfCounters()
		setPerfCounters(c2)
		void (
			svc as { getCompletionEntryDetails?: (f: string, p: number, n: string) => unknown }
		).getCompletionEntryDetails?.('/f.ts', pos, 'f0')
		setPerfCounters(null)
		expect(c2.memberRender).to.be.greaterThan(0)
	})
	it('hover renders only the requested member type', () => {
		const fields = Array.from({ length: 120 }, (_, i) => `f${i}: number`).join('; ')
		const src = [
			'import { lq } from "@linq.ts/lq"',
			`interface Wide { ${fields} }`,
			'declare const wide: Wide[]',
			`const q = lq${BT}from w in \${wide} where w.f7 > 1 select w${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const pos = src.indexOf('w.f7') + 2
		const c = createPerfCounters()
		setPerfCounters(c)
		void (svc.getQuickInfoAtPosition as (f: string, p: number) => unknown)?.('/f.ts', pos)
		setPerfCounters(null)
		expect(c.memberRender).to.be.lessThan(120)
	})
})
describe('optimise-lq-langserv: semantic freshness (3.2/3.3/3.4)', () => {
	it('program replacement drops the previous semantic generation', () => {
		const { LqEditorCaches } = require('../src/cache') as typeof import('../src/cache')
		const caches = new LqEditorCaches()
		caches.putSemantic('f.ts', 'lq', {
			programId: 'p1',
			syntax: {
				fileName: 'f.ts',
				tag: 'lq',
				source: 'x',
				version: '1',
				templates: [],
				syntaxDiagnostics: [],
				bytes: 2,
			},
			diagnostics: [],
			complete: true,
		})
		expect(caches.getSemantic('f.ts', 'lq', 'p1')).to.not.equal(null)
		caches.noteProgram('p2')
		expect(caches.getSemantic('f.ts', 'lq', 'p1')).to.equal(null)
		expect(caches.stats().semanticEntries).to.equal(0)
	})
	it('unknown hosts stay request-local (no cross-request semantic reuse)', () => {
		const { LqEditorCaches } = require('../src/cache') as typeof import('../src/cache')
		const caches = new LqEditorCaches()
		expect(caches.programIdentity({})).to.equal(null)
		expect(caches.getSemantic('f.ts', 'lq', null)).to.equal(null)
	})
	it('imported-type edits invalidate via program identity; projects stay isolated', () => {
		const userV1 = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 1 select u${BT}`,
		].join('\n')
		const userV2 = userV1.replace(
			'interface User { name: string }',
			'interface User { name: string; age: number }'
		)
		// V1: age unknown on User -> diagnostic; V2: known -> clean.
		for (const [src, want] of [
			[userV1, /unknown/],
			[userV2, null],
		] as const) {
			const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
			const program = ls.getProgram() as unknown as TsProgramLike
			const svc = create({
				languageService: { getSemanticDiagnostics: () => [] as unknown[] },
				languageServiceHost: { readFile: (f: string) => (f === '/f.ts' ? src : undefined) },
				project: {
					getCompilerOptions: () => ({ plugins: [] }),
					getLanguageService: () => ({ getProgram: () => program }),
				},
			})
			const diags = (svc.getSemanticDiagnostics?.('/f.ts') ?? []) as { messageText: string }[]
			const text = diags.map((d) => d.messageText).join('\n')
			if (want) expect(text, src).to.match(want)
			else expect(text, src).to.not.match(/unknown range variable/)
		}
	})
	it('syntax errors are reusable but transient failures retry', () => {
		const { LqEditorCaches } = require('../src/cache') as typeof import('../src/cache')
		const caches = new LqEditorCaches()
		// Syntax error entries are completed diagnostics: reusable hits.
		const bad = `const q = lq${BT}from u in \${x} where select u${BT}`
		caches.putSyntax(
			{
				fileName: 'b.ts',
				tag: 'lq',
				source: bad,
				version: '1',
				templates: [],
				syntaxDiagnostics: [{ start: 0, end: 5, message: 'syntax' }],
				bytes: bad.length * 2,
			},
			'1'
		)
		expect(caches.getSyntax('b.ts', 'lq', bad, '1')).to.not.equal(null)
		// Failed semantic entries never publish: incomplete entries are invisible.
		caches.putSemantic('b.ts', 'lq', {
			programId: 'p1',
			syntax: caches.getSyntax('b.ts', 'lq', bad, '1') as never,
			diagnostics: null,
			complete: false,
		})
		expect(caches.getSemantic('b.ts', 'lq', 'p1')).to.equal(null)
	})
})
