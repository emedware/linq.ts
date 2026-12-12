import { expect } from 'chai'
import ts from 'typescript'
import { create, type TsProgramLike } from '../src/index'

const BT = String.fromCharCode(96)

function hostFor(files: Record<string, string>): ts.LanguageServiceHost {
	const options: ts.CompilerOptions = {
		strict: true,
		target: ts.ScriptTarget.ES2020,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
	}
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

export function serviceForRename(files: Record<string, string>) {
	const ls = ts.createLanguageService(hostFor(files))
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
			readFile: (f: string) => files[f],
			getScriptFileNames: () => Object.keys(files),
			getScriptSnapshot: (f: string) =>
				files[f] !== undefined ? ts.ScriptSnapshot.fromString(files[f]) : undefined,
		},
		project: {
			getCompilerOptions: () => ({ plugins: [] }),
			getLanguageService: () => ({ getProgram: () => program }),
		},
	})
	return { svc, ls }
}

export type RenameLoc = {
	fileName: string
	textSpan: { start: number; length: number }
	prefixText?: string
	suffixText?: string
}

describe('lq-editor bidirectional property rename (5.2/5.3)', () => {
	const userTs = 'export interface User { name: string; age: number }'
	const mainTs = [
		'import { lq } from "@linq.ts/lq"',
		'import type { User } from "./user"',
		'declare const users: User[]',
		'declare const other: User[]',
		`const q = lq${BT}from u in \${users} where u.age > 18 select u${BT}`,
		`const r = lq${BT}from v in \${other} select v${BT}`,
		'export function getAge(u: User): number { return u.age }',
	].join('\n')

	it('LQ initiation returns native + LQ locations', () => {
		const { svc } = serviceForRename({ '/user.ts': userTs, '/f.ts': mainTs })
		const pos = mainTs.indexOf('u.age') + 2
		const info = (
			svc.getRenameInfo as (f: string, p: number) => { canRename: boolean; displayName?: string }
		)?.('/f.ts', pos)
		expect(info?.canRename).to.equal(true)
		const locs =
			(svc.findRenameLocations as (f: string, p: number) => RenameLoc[])?.('/f.ts', pos) ?? []
		expect(locs.length).to.be.greaterThanOrEqual(3)
		const files = new Set(locs.map((l) => l.fileName))
		expect(files.has('/user.ts')).to.equal(true)
		expect(files.has('/f.ts')).to.equal(true)
	})

	it('TypeScript initiation includes matching LQ references', () => {
		const { svc, ls } = serviceForRename({ '/user.ts': userTs, '/f.ts': mainTs })
		const declPos = userTs.indexOf('age')
		const nativeOnly = (ls.findRenameLocations?.('/user.ts', declPos, false, false) ?? []).length
		const locs =
			(svc.findRenameLocations as (f: string, p: number) => RenameLoc[])?.('/user.ts', declPos) ??
			[]
		expect(locs.length).to.be.greaterThan(nativeOnly)
		expect(locs.some((l) => l.fileName === '/f.ts')).to.equal(true)

		describe('lq-editor property rename roles and preflight (5.3/5.4)', () => {
			const src = [
				'import { lq } from "@linq.ts/lq"',
				'interface User { name: string; age: number }',
				'interface Company { name: string }',
				'declare const users: User[]',
				'declare const companies: Company[]',
				'declare const t: User[]',
				`const q = lq${BT}from u in \${users} select { label: u.name } minus\${BT}`,
				`const c = lq${BT}from o in \${companies} select o.name\${BT}`,
			].join('\n')

			it('preserves read aliases and unrelated same-spelled properties', () => {
				const files = { '/f.ts': src.replace(' minus', '') }
				const { svc } = serviceForRename(files)
				const pos = files['/f.ts'].indexOf('u.name') + 2
				const locs =
					(svc.findRenameLocations as (f: string, p: number) => RenameLoc[])?.('/f.ts', pos) ?? []
				const texts = locs.map((l) =>
					files['/f.ts'].slice(l.textSpan.start, l.textSpan.start + l.textSpan.length)
				)
				expect(texts).to.include('name')
				expect(texts).to.not.include('label')
				const companyPos = files['/f.ts'].indexOf('o.name') + 2
				for (const l of locs) {
					expect(Math.abs(l.textSpan.start - companyPos) > 4).to.equal(true)
				}
			})

			it('updates write target keys and expands receiver shorthand', () => {
				const files = {
					'/f.ts': [
						'import { lq } from "@linq.ts/lq"',
						'interface User { name: string; age: number }',
						'declare const users: User[]',
						'declare const t: User[]',
						`const q = lq${BT}from u in \${users} select u.{ age }\${BT}`,
						`const w = lq${BT}update x in \${t} select { age: 1 }\${BT}`,
					].join('\n'),
				}
				const fixed = { '/f.ts': files['/f.ts'].replace(/\$\{BT\}/g, BT) }
				const { svc } = serviceForRename(fixed)
				const body = fixed['/f.ts']
				const pos = body.indexOf('u.{ age }') + 5
				const locs =
					(svc.findRenameLocations as (f: string, p: number) => RenameLoc[])?.('/f.ts', pos) ?? []
				const short = locs.filter((l) => l.prefixText !== undefined)
				expect(short.length).to.be.greaterThanOrEqual(1)
				expect(short[0].prefixText).to.contain('age')
				const keyPos = body.indexOf('select { age: 1 }') + 'select { '.length
				expect(locs.some((l) => Math.abs(l.textSpan.start - keyPos) < 2)).to.equal(true)
				// Applied preview keeps the read output shape.
				let applied = body
				const sorted = [...locs].sort((a, b) => b.textSpan.start - a.textSpan.start)
				for (const l of sorted) {
					const pre = l.prefixText ?? ''
					applied = `${applied.slice(0, l.textSpan.start) + pre}years${applied.slice(l.textSpan.start + l.textSpan.length)}`
				}
				expect(applied).to.contain('age: years')
			})

			it('declines ambiguous unions and unknown write targets with reasons', () => {
				const ambiguous = {
					'/f.ts': [
						'import { lq } from "@linq.ts/lq"',
						'interface A { age: number }',
						'interface B { age: string }',
						'declare const mixed: (A | B)[]',
						`const q = lq${BT}from u in \${mixed} select u.age\${BT}`,
					].join('\n'),
				}
				const fixedAmb = { '/f.ts': ambiguous['/f.ts'].replace(/\$\{BT\}/g, BT) }
				const { svc } = serviceForRename(fixedAmb)
				const pos = fixedAmb['/f.ts'].indexOf('u.age') + 2
				const info = (
					svc.getRenameInfo as (
						f: string,
						p: number
					) => { canRename: boolean; localizedErrorMessage?: string }
				)?.('/f.ts', pos)
				expect(info?.canRename).to.equal(false)
				expect(info?.localizedErrorMessage ?? '').to.contain('Cannot rename')
			})
		})
	})
})
