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

describe('lq-editor program-backed checking', () => {
	it('diagnoses u.nam with the runtime-identical message via a real program', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.nam != 'x' select u${BT}`,
		].join('\n')
		const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
		const program = ls.getProgram() as unknown as TsProgramLike
		const base = { getSemanticDiagnostics: () => [] as unknown[] }
		const svc = create({
			languageService: base,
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
		const diags = svc.getSemanticDiagnostics?.('/f.ts') as Array<{ messageText: string }>
		expect(diags.map((d) => d.messageText).join('\n')).to.match(/unknown range variable 'u\.nam'/)
	})
	it('flags u.age vs string mismatch and stays silent for placeholders', () => {
		const bad = [
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age != 'Finance' select u${BT}`,
		].join('\n')
		const clean = bad.replace("'Finance'", '${threshold}')
		for (const [src, want] of [
			[bad, /type mismatch: number vs string/],
			[clean, null],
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
			const diags = svc.getSemanticDiagnostics?.('/f.ts') as Array<{ messageText: string }>
			const text = diags.map((d) => d.messageText).join('\n')
			if (want) expect(text, src).to.match(want)
			else expect(text, src).to.equal('')
		}
	})
})

describe('lq-editor hover + completion (3.1/4.x)', () => {
	function serviceFor(src: string) {
		const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
		const program = ls.getProgram() as unknown as TsProgramLike
		const native = {
			getSemanticDiagnostics: () => [] as unknown[],
			getQuickInfoAtPosition: (...a: unknown[]) =>
				ls.getQuickInfoAtPosition?.(...(a as [string, number])) as unknown as never,
			getCompletionsAtPosition: (...a: unknown[]) =>
				ls.getCompletionsAtPosition?.(...(a as [string, number, never])) as unknown as never,
			getCompletionEntryDetails: (...a: unknown[]) =>
				ls.getCompletionEntryDetails?.(
					a[0] as string,
					a[1] as number,
					a[2] as string,
					undefined,
					undefined,
					undefined,
					undefined
				) as unknown as never,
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
		return { svc, ls, program }
	}
	const BT = String.fromCharCode(96)
	it('hovers u: User and u.age: number with original token spans', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 18 select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const bodyOff = src.indexOf('from u in')
		const uPos = src.indexOf('u in', bodyOff)
		const qi = (
			svc.getQuickInfoAtPosition as (
				f: string,
				p: number
			) =>
				| { displayParts?: { text: string }[]; textSpan: { start: number; length: number } }
				| undefined
		)?.('/f.ts', uPos)
		expect(qi, 'var hover got a result').to.not.equal(undefined)
		expect(qi?.displayParts?.map((d) => d.text).join('') ?? '', 'var hover').to.contain('u:')
		expect(
			src.slice(qi?.textSpan.start, (qi?.textSpan.start ?? 0) + (qi?.textSpan.length ?? 0)),
			'var span'
		).to.equal('u')
		const memPos = src.indexOf('u.age') + 2
		const qm = (
			svc.getQuickInfoAtPosition as (
				f: string,
				p: number
			) =>
				| { displayParts?: { text: string }[]; textSpan: { start: number; length: number } }
				| undefined
		)?.('/f.ts', memPos)
		expect(qm?.displayParts?.map((d) => d.text).join('') ?? '', 'member hover').to.contain('number')
		expect(
			src.slice(qm?.textSpan.start, (qm?.textSpan.start ?? 0) + (qm?.textSpan.length ?? 0)),
			'member span'
		).to.equal('age')
	})
	it('hovers write variables with their own types', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface T { id: number; name: string }',
			'interface S { id: number; active: boolean }',
			'declare const t: T[]',
			'declare const s: S[]',
			`const q = lq${BT}update u in \${t} from x in \${s} on u.id equals x.id where x.active select { name: u.name }${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const xPos = src.indexOf('x.active') + 2
		const qx = (
			svc.getQuickInfoAtPosition as (
				f: string,
				p: number
			) => { displayParts?: { text: string }[] } | undefined
		)?.('/f.ts', xPos)
		expect(qx?.displayParts?.map((d) => d.text).join(''), 'source var hover').to.contain('boolean')
	})
	it('preserves native hover in interpolations and ordinary code', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			'declare const threshold: number',
			`const q = lq${BT}from u in \${users} where u.age > \${threshold} select u${BT}`,
			'const plain = threshold + 1',
		].join('\n')
		const { svc, ls } = serviceFor(src)
		const interpPos = src.indexOf('threshold}') - 2
		const native = ls.getQuickInfoAtPosition?.('/f.ts', interpPos)
		const got = (svc.getQuickInfoAtPosition as (f: string, p: number) => unknown)?.(
			'/f.ts',
			interpPos
		)
		expect(JSON.stringify(got), 'interpolation delegates to native').to.equal(
			JSON.stringify(native)
		)
		const plainPos = src.lastIndexOf('threshold')
		const nativePlain = ls.getQuickInfoAtPosition?.('/f.ts', plainPos)
		const gotPlain = (svc.getQuickInfoAtPosition as (f: string, p: number) => unknown)?.(
			'/f.ts',
			plainPos
		)
		expect(JSON.stringify(gotPlain), 'ordinary code delegates to native').to.equal(
			JSON.stringify(nativePlain)
		)
	})
	it('completes members after u. and u.na with identifier-only replacement', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.na select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const dotPos = src.indexOf('u.') + 2
		const all = (
			svc.getCompletionsAtPosition as (
				f: string,
				p: number,
				o: never
			) =>
				| { entries: { name: string; replacementSpan?: { start: number; length: number } }[] }
				| undefined
		)?.('/f.ts', dotPos, {} as never)
		expect(
			all?.entries.map((e) => e.name),
			'member list'
		).to.include.members(['name', 'age'])
		const partialPos = src.indexOf('u.na') + 4
		const part = (
			svc.getCompletionsAtPosition as (
				f: string,
				p: number,
				o: never
			) =>
				| { entries: { name: string; replacementSpan?: { start: number; length: number } }[] }
				| undefined
		)?.('/f.ts', partialPos, {} as never)
		expect(
			part?.entries.map((e) => e.name),
			'filtered member list'
		).to.deep.equal(['name'])
		const span = part?.entries[0]?.replacementSpan
		if (span)
			expect(src.slice(span.start, span.start + span.length), 'identifier-only span').to.equal('na')
		// Completion details expose member types.
		const det = (
			svc as {
				getCompletionEntryDetails?: (
					f: string,
					p: number,
					n: string
				) => { displayParts?: { text: string }[] }
			}
		).getCompletionEntryDetails?.('/f.ts', partialPos, 'name')
		expect(det?.displayParts?.map((d) => d.text).join(''), 'member detail type').to.contain(
			'string'
		)
	})
	it('completes both variables of source-driven writes', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface T { id: number; name: string }',
			'interface S { id: number; active: boolean }',
			'declare const t: T[]',
			'declare const s: S[]',
			`const q = lq${BT}update u in \${t} from x in \${s} on u.id equals x.id where x. select { name: u.name }${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const pos = src.indexOf('where x.') + 8
		const got = (
			svc.getCompletionsAtPosition as (
				f: string,
				p: number,
				o: never
			) => { entries: { name: string }[] } | undefined
		)?.('/f.ts', pos, {} as never)
		expect(
			got?.entries.map((e) => e.name),
			'source var members'
		).to.include.members(['id', 'active'])
	})
	it('delegates completion inside interpolations to native', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'declare const users: { name: string }[]',
			'declare const threshold: number',
			`const q = lq${BT}from u in \${users} where u.name != \${threshold} select u${BT}`,
		].join('\n')
		const { svc, ls } = serviceFor(src)
		const pos = src.indexOf('threshold}') - 1
		const native = ls.getCompletionsAtPosition?.('/f.ts', pos, {})
		const got = (svc.getCompletionsAtPosition as (f: string, p: number, o: never) => unknown)?.(
			'/f.ts',
			pos,
			{} as never
		)
		expect(JSON.stringify(got), 'interpolation completion delegates').to.equal(
			JSON.stringify(native)
		)
	})
})
