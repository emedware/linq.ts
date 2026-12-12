import { expect } from 'chai'
import ts from 'typescript'
import {
	classifyLqDiagnostic,
	create,
	spellingCandidates,
	spellingDistance,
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

function serviceFor(src: string) {
	const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
	const program = ls.getProgram() as unknown as TsProgramLike
	const nativeFix = { fixName: 'nativeFix', description: 'native', changes: [] }
	const native = {
		getSemanticDiagnostics: () => [] as unknown[],
		getCodeFixesAtPosition: () => [nativeFix] as unknown as never,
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
	return { svc, src }
}

describe('lq-editor spelling quick fixes (3.1/3.2)', () => {
	it('classifies diagnostics without changing text, despite shared code 60100', () => {
		expect(
			classifyLqDiagnostic("lq: clause 2 (where) unknown range variable 'u.nmae' (visible: u)").kind
		).to.equal('unknown-member')
		expect(
			classifyLqDiagnostic("lq: clause 2 (where) unknown range variable 'usr' (visible: user)").kind
		).to.equal('unknown-variable')
		expect(
			classifyLqDiagnostic("lq: clause 2 (select) unknown selected property 'nam' (known: name)")
				.kind
		).to.equal('unknown-selected-property')
		expect(
			classifyLqDiagnostic('lq: clause 2 (where) type mismatch: number vs string').kind
		).to.equal('type-mismatch')
	})

	it('ranks transpositions, ties, and thresholds deterministically', () => {
		expect(spellingDistance('nmae', 'name')).to.equal(1)
		expect(spellingCandidates('nmae', ['name', 'age'])).to.deep.equal(['name'])
		// Ties sort by spelling.
		expect(spellingCandidates('abd', ['abc', 'abe'])).to.deep.equal(['abc', 'abe'])
		// Short names (<=4) allow 1 edit; long names allow 2.
		expect(spellingCandidates('abc', ['abcdef'])).to.deep.equal([])
		expect(spellingCandidates('abcdef', ['abcdeg'])).to.deep.equal(['abcdeg'])
		// Absent candidates: no actions.
		expect(spellingCandidates('zzz', ['name', 'age'])).to.deep.equal([])
	})

	it('offers a member correction and preserves native actions with no fix-all', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.nmae != 'x' select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const diags = (
			svc.getSemanticDiagnostics as (
				f: string
			) => { start: number; length: number; messageText: string }[]
		)?.('/f.ts')
		const lqDiag = diags.find(
			(d) => typeof d.messageText === 'string' && d.messageText.includes('u.nmae')
		)
		expect(lqDiag, 'lq diagnostic present').to.not.equal(undefined)
		if (!lqDiag) return
		const fixes = (
			svc.getCodeFixesAtPosition as (
				f: string,
				s: number,
				e: number,
				c: readonly number[]
			) => {
				fixName: string
				description: string
				changes: {
					fileName: string
					textChanges: { span: { start: number; length: number }; newText: string }[]
				}[]
			}[]
		)?.('/f.ts', lqDiag.start, lqDiag.start + lqDiag.length, [60100])
		const lqFix = fixes.find((f) => f.fixName === 'lqSpelling')
		expect(lqFix, 'lq fix offered').to.not.equal(undefined)
		expect(lqFix?.description).to.contain("'name'")
		expect(
			fixes.some((f) => f.fixName === 'nativeFix'),
			'native preserved'
		).to.equal(true)
		expect(lqFix, 'no fix-all id').to.not.have.property('fixId')
		// Applying the change edits only the diagnosed reference.
		const change = lqFix?.changes[0]?.textChanges[0]
		expect(change).to.not.equal(undefined)
		if (!change) return
		const applied =
			src.slice(0, change.span.start) +
			change.newText +
			src.slice(change.span.start + change.span.length)
		expect(applied).to.contain('u.name')
		expect(applied).to.not.contain('nmae')
	})

	it('filters variable corrections to visible bindings', () => {
		expect(spellingCandidates('usr', ['user', 'users', 'x'])).to.include('user')
		expect(spellingCandidates('usr', ['zzz'])).to.deep.equal([])
	})

	it('offers no action when no candidate exists, keeping native fixes', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.zzzzz != 'x' select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const diags = (
			svc.getSemanticDiagnostics as (
				f: string
			) => { start: number; length: number; messageText: string }[]
		)?.('/f.ts')
		const lqDiag = diags.find(
			(d) => typeof d.messageText === 'string' && d.messageText.includes('zzzzz')
		)
		expect(lqDiag).to.not.equal(undefined)
		if (!lqDiag) return
		const fixes = (
			svc.getCodeFixesAtPosition as (
				f: string,
				s: number,
				e: number,
				c: readonly number[]
			) => { fixName: string }[]
		)?.('/f.ts', lqDiag.start, lqDiag.start + lqDiag.length, [60100])
		expect(fixes.some((f) => f.fixName === 'lqSpelling')).to.equal(false)
		expect(fixes.some((f) => f.fixName === 'nativeFix')).to.equal(true)
	})
})

describe('lq-editor quick-fix offsets (3.3)', () => {
	function fixesFor(src: string) {
		const { svc } = serviceFor(src)
		const diags = (
			svc.getSemanticDiagnostics as (
				f: string
			) => { start: number; length: number; messageText: string }[]
		)?.('/f.ts')
		const lqDiag = diags.find(
			(d) => typeof d.messageText === 'string' && d.messageText.includes('nmae')
		)
		expect(lqDiag, 'lq diagnostic present').to.not.equal(undefined)
		if (!lqDiag) throw new Error('no diag')
		const fixes = (
			svc.getCodeFixesAtPosition as (
				f: string,
				s: number,
				e: number,
				c: readonly number[]
			) => {
				fixName: string
				description: string
				changes: {
					fileName: string
					textChanges: { span: { start: number; length: number }; newText: string }[]
				}[]
			}[]
		)?.('/f.ts', lqDiag.start, lqDiag.start + lqDiag.length, [60100])
		return { fixes: fixes.filter((f) => f.fixName === 'lqSpelling'), diag: lqDiag, src }
	}
	it('survives placeholders, repeated fragments, CRLF, and Unicode', () => {
		const head = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
		].join('\n')
		// Placeholders + repeated same-spelled member: fix targets the diagnosed occurrence.
		const repeated = `${head}\nconst q = lq${BT}from u in \${users} where u.nmae != 'x' \u0026\u0026 u.nmae != 'y' select u${BT}`
		{
			const { fixes, diag, src } = fixesFor(repeated)
			expect(fixes.length).to.be.greaterThan(0)
			const span = fixes[0].changes[0].textChanges[0].span
			expect(span.start).to.equal(diag.start + 'u.'.length)
			const applied = `${src.slice(0, span.start)}name${src.slice(span.start + span.length)}`
			expect(applied.indexOf('u.name')).to.be.greaterThan(-1)
			expect(applied.slice(span.start, span.start + 4)).to.equal('name')
		}
		// CRLF line endings: offsets stay on the diagnosed token.
		const crlf = repeated.replace(/\n/g, '\r\n')
		{
			const { fixes, diag } = fixesFor(crlf)
			expect(fixes.length).to.be.greaterThan(0)
			expect(crlf.slice(diag.start, diag.start + diag.length)).to.contain('nmae')
		}
		// Unicode before the template: offsets shift but stay exact.
		const uni = `const \u00e9\u00e8 = 1\n${repeated}`
		{
			const { fixes, diag, src } = fixesFor(uni)
			expect(fixes.length).to.be.greaterThan(0)
			expect(src.slice(diag.start, diag.start + diag.length)).to.contain('nmae')
			const span = fixes[0].changes[0].textChanges[0].span
			expect(src.slice(span.start, span.start + span.length)).to.equal('nmae')
		}
	})
})
