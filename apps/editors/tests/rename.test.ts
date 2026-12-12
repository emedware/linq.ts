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

function serviceFor(src: string) {
	const ls = ts.createLanguageService(hostFor({ '/f.ts': src }))
	const program = ls.getProgram() as unknown as TsProgramLike
	const svc = create({
		languageService: {
			getSemanticDiagnostics: () => [] as unknown[],
			getRenameInfo: (...a: unknown[]) =>
				ls.getRenameInfo?.(...(a as [string, number, never])) as unknown as never,
			findRenameLocations: (...a: unknown[]) =>
				ls.findRenameLocations?.(...(a as [string, number, boolean, boolean])) as unknown as never,
		},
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
	return { svc, ls }
}

describe('lq-editor query-local rename (4.1/4.2)', () => {
	it('renames only the selected binding from declaration or reference', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const a = lq${BT}from u in \${users} where u.age > 18 select u${BT}`,
			`const b = lq${BT}from u in \${users} where u.age > 1 select u${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const declPos = src.indexOf('from u in') + 5
		const info = (
			svc.getRenameInfo as (f: string, p: number) => { canRename: boolean; displayName?: string }
		)?.('/f.ts', declPos)
		expect(info?.canRename).to.equal(true)
		const locs =
			(
				svc.findRenameLocations as (
					f: string,
					p: number
				) => { fileName: string; textSpan: { start: number; length: number } }[]
			)?.('/f.ts', declPos) ?? []
		expect(locs.length).to.be.greaterThan(1)
		// All locations are inside the first template only.
		const firstTpl = src.indexOf('const a =')
		const secondTpl = src.indexOf('const b =')
		for (const l of locs) {
			expect(l.textSpan.start).to.be.greaterThanOrEqual(firstTpl)
			expect(l.textSpan.start).to.be.lessThan(secondTpl)
			expect(src.slice(l.textSpan.start, l.textSpan.start + l.textSpan.length)).to.equal('u')
		}
		// Reference-initiated rename returns the same set.
		const refPos = src.indexOf('u.age')
		const locs2 =
			(
				svc.findRenameLocations as (
					f: string,
					p: number
				) => { textSpan: { start: number; length: number } }[]
			)?.('/f.ts', refPos) ?? []
		expect(locs2.map((l) => l.textSpan.start).sort((x, y) => x - y)).to.deep.equal(
			locs.map((l) => l.textSpan.start).sort((x, y) => x - y)
		)
	})

	it('binds both variables of source-driven writes independently', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface T { id: number }',
			'interface S { id: number }',
			'declare const t: T[]',
			'declare const s: S[]',
			`const q = lq${BT}update u in \${t} from x in \${s} on u.id equals x.id where x.id > 0 select { id: 1 }${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const xPos = src.indexOf('from x in') + 5
		const locs =
			(
				svc.findRenameLocations as (
					f: string,
					p: number
				) => { textSpan: { start: number; length: number } }[]
			)?.('/f.ts', xPos) ?? []
		expect(locs.length).to.be.greaterThan(1)
		for (const l of locs) {
			expect(src.slice(l.textSpan.start, l.textSpan.start + l.textSpan.length)).to.equal('x')
		}
	})

	it('expands receiver shorthand with prefix/suffix edits and leaves output keys intact', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} select u.{ age }${BT}`,
		].join('\n')
		const { svc } = serviceFor(src)
		const declPos = src.indexOf('from u in') + 5
		const locs =
			(
				svc.findRenameLocations as (
					f: string,
					p: number
				) => { textSpan: { start: number; length: number }; prefixText?: string }[]
			)?.('/f.ts', declPos) ?? []
		const shorthand = locs.filter((l) => l.prefixText !== undefined)
		expect(shorthand.length).to.be.greaterThanOrEqual(1)
		expect(shorthand[0].prefixText).to.contain('age')
		// Applying the preview: declaration + var + expanded shorthand.
		const newName = 'uu'
		let applied = src
		const sorted = [...locs].sort((a, b) => b.textSpan.start - a.textSpan.start)
		for (const l of sorted) {
			const pre = (l as { prefixText?: string }).prefixText ?? ''
			applied =
				applied.slice(0, l.textSpan.start) +
				pre +
				newName +
				applied.slice(l.textSpan.start + l.textSpan.length)
		}
		expect(applied).to.contain('from uu in')
		// Output key preserved: `age: uu` keeps the `age:` key.
		expect(applied).to.contain('age: uu')
		expect(applied).to.not.contain('uu: uu')
	})
})
