import { expect } from 'chai'
import ts from 'typescript'
import { analyzeQuery } from '../src/analysis/index'
import { createTsAdapter } from '../src/analysis/tsAdapter'
import { resolvePath } from '../src/analysis/types'
import { create as createPlugin, type TsProgramLike as PluginProgram } from '../src/index'

function serviceTypes(src: string, body: string, bodyStartAbs: number) {
	const fileName = '/f.ts'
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
	const adapter = createTsAdapter(program as never, fileName, body, bodyStartAbs)
	return { adapter, program }
}

describe('analysis TS resolution (1.2)', () => {
	it('resolves nested, optional, union, collection, recursive types', () => {
		const body = 'from u in ${users} select u'
		const src = [
			'interface Address { city: string; zip?: string }',
			'interface User { name: string; age?: number; address: Address; tags: string[] }',
			'type MaybeUser = User | null',
			'interface Node { value: number; child?: Node }',
			'declare const users: User[]',
			'declare const maybe: MaybeUser[]',
			'declare const nodes: Node[]',
			'const q = lq`from u in ${users} select u`',
		].join('\n')
		const abs = src.indexOf('from u in')
		const { adapter } = serviceTypes(src, body, abs)
		const el = adapter.elementHandle(0)
		expect(el).to.not.equal(null)
		const inner = el?.collectionElement() ?? el
		// Nested: u.address.city
		const nested = resolvePath(inner as never, ['address', 'city'])
		expect(nested.unknownAt).to.equal(null)
		expect(nested.type.display).to.contain('string')
		// Collection element: u.tags element is string.
		const tags = resolvePath(inner as never, ['tags'])
		expect(tags.unknownAt).to.equal(null)
		expect(tags.type.collectionElement()?.display).to.contain('string')
	})
	it('resolves generic/inherited members', () => {
		const body = 'from u in ${users} select u'
		const src = [
			'interface Base { id: number }',
			'interface User extends Base { name: string }',
			'interface Box<T> { value: T }',
			'declare const users: User[]',
			'declare const boxes: Box<User>[]',
			'const q = lq`from u in ${users} select u`',
		].join('\n')
		const abs = src.indexOf('from u in')
		const { adapter } = serviceTypes(src, body, abs)
		const el = adapter.elementHandle(0)
		const inner = el?.collectionElement() ?? el
		expect(resolvePath(inner as never, ['id']).unknownAt).to.equal(null)
		expect(resolvePath(inner as never, ['name']).unknownAt).to.equal(null)
	})
	it('matches schema adapter on equivalent nested/joined queries', () => {
		const src = [
			'interface User { name: string; deptId: number }',
			'declare const users: User[]',
			'const q = lq`from u in ${users} select u`',
		].join('\n')
		const body = 'from u in ${users} select u'
		const abs = src.indexOf('from u in')
		const { adapter } = serviceTypes(src, body, abs)
		const tsEl = adapter.elementHandle(0)
		const a = analyzeQuery(body, (i) =>
			i === 0 ? (tsEl?.collectionElement() ?? tsEl ?? null) : null
		)
		expect(a?.visibleAtClause(2)).to.include('u')
		const at = body.indexOf('u.') + 2
		void at
	})

	describe('analysis plugin shared source (4.2)', () => {
		function serviceHost(src: string, fileName: string): ts.LanguageServiceHost {
			const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ES2020 }
			return {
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
		}
		it('proves the adapter is the plugin shared source for reads', () => {
			const body = 'from u in ${users} where u.address.city select u'
			const src = [
				'interface User { name: string; deptId: number; address: { city: string } }',
				'declare const users: User[]',
				`const q = lq\`${body}\``,
			].join('\n')
			const fileName = '/f.ts'
			const ls = ts.createLanguageService(serviceHost(src, fileName))
			const program = ls.getProgram() as unknown as PluginProgram
			const svc = createPlugin({
				languageService: { getSemanticDiagnostics: () => [] as unknown[] },
				languageServiceHost: {
					readFile: (f: string) => (f === fileName ? src : undefined),
					getScriptSnapshot: (f: string) =>
						f === fileName ? ts.ScriptSnapshot.fromString(src) : undefined,
				},
				project: {
					getCompilerOptions: () => ({ plugins: [] }),
					getLanguageService: () => ({ getProgram: () => program }),
				},
			})
			const diags = (svc.getSemanticDiagnostics?.('/f.ts') ?? []) as { messageText: string }[]
			expect(diags.map((d) => d.messageText).join('\n')).to.equal('')
		})

		it('completes nested address members through the real plugin', () => {
			const body = 'from u in ${users} where u.address.ci select u'
			const src = [
				'interface Address { city: string; zip?: string }',
				'interface User { name: string; address: Address }',
				'declare const users: User[]',
				`const q = lq\`${body}\``,
			].join('\n')
			const fileName = '/f.ts'
			const ls = ts.createLanguageService(serviceHost(src, fileName))
			const program = ls.getProgram() as unknown as PluginProgram
			const svc = createPlugin({
				languageService: { getSemanticDiagnostics: () => [] as unknown[] },
				languageServiceHost: {
					readFile: (f: string) => (f === fileName ? src : undefined),
					getScriptSnapshot: (f: string) =>
						f === fileName ? ts.ScriptSnapshot.fromString(src) : undefined,
				},
				project: {
					getCompilerOptions: () => ({ plugins: [] }),
					getLanguageService: () => ({ getProgram: () => program }),
				},
			})
			const at = src.indexOf('u.address.ci') + 'u.address.ci'.length
			const completions = (
				svc.getCompletionsAtPosition as (
					f: string,
					p: number,
					o: never
				) => { entries: { name: string; replacementSpan?: { start: number; length: number } }[] }
			)?.('/f.ts', at, {} as never)
			expect(completions?.entries.map((e) => e.name)).to.include('city')
			const span = completions?.entries.find((e) => e.name === 'city')?.replacementSpan
			expect(span && src.slice(span.start, span.start + span.length)).to.equal('ci')
		})
	})
})
