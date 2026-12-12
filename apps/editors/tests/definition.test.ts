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

function serviceFor(files: Record<string, string>, file: string) {
	const src = files[file]
	const ls = ts.createLanguageService(hostFor(files))
	const program = ls.getProgram() as unknown as TsProgramLike
	const native = {
		getSemanticDiagnostics: () => [] as unknown[],
		getDefinitionAtPosition: (...a: unknown[]) =>
			ls.getDefinitionAtPosition?.(...(a as [string, number])) as unknown as never,
		getDefinitionAndBoundSpan: (...a: unknown[]) =>
			ls.getDefinitionAndBoundSpan?.(...(a as [string, number])) as unknown as never,
	}
	const svc = create({
		languageService: native,
		languageServiceHost: {
			readFile: (f: string) => files[f],
			getScriptSnapshot: (f: string) =>
				files[f] !== undefined ? ts.ScriptSnapshot.fromString(files[f]) : undefined,
		},
		project: {
			getCompilerOptions: () => ({ plugins: [] }),
			getLanguageService: () => ({ getProgram: () => program }),
		},
	})
	return { svc, ls, src }
}

describe('lq-editor definition navigation (2.1)', () => {
	it('resolves a variable use to its query declaration with an original bound span', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 18 select u${BT}`,
		].join('\n')
		const { svc } = serviceFor({ '/f.ts': src }, '/f.ts')
		const usePos = src.indexOf('u.age')
		const defs = (
			svc.getDefinitionAtPosition as (
				f: string,
				p: number
			) => { fileName: string; textSpan: { start: number; length: number } }[]
		)?.('/f.ts', usePos)
		expect(defs, 'var defs').to.have.length(1)
		expect(
			src.slice(defs[0].textSpan.start, defs[0].textSpan.start + defs[0].textSpan.length)
		).to.equal('u')
		// Bound span covers the use token.
		const bound = (
			svc.getDefinitionAndBoundSpan as (
				f: string,
				p: number
			) => { textSpan: { start: number; length: number } }
		)?.('/f.ts', usePos)
		expect(src.slice(bound.textSpan.start, bound.textSpan.start + bound.textSpan.length)).to.equal(
			'u'
		)
	})

	it('resolves a property to its cross-file declaration', () => {
		const user = 'export interface User { name: string; age: number }'
		const main = [
			'import { lq } from "@linq.ts/lq"',
			'import type { User } from "./user"',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 18 select u${BT}`,
		].join('\n')
		const { svc } = serviceFor({ '/user.ts': user, '/f.ts': main }, '/f.ts')
		const memPos = main.indexOf('u.age') + 2
		const defs = (
			svc.getDefinitionAtPosition as (
				f: string,
				p: number
			) => { fileName: string; textSpan: { start: number; length: number } }[]
		)?.('/f.ts', memPos)
		expect(defs, 'property defs').to.have.length.above(0)
		const dest = defs[0]
		expect(dest.fileName).to.match(/user\.ts$/)
		const userSrc = user
		expect(
			userSrc.slice(dest.textSpan.start, dest.textSpan.start + dest.textSpan.length)
		).to.contain('age')
	})

	it('delegates interpolations and ordinary code to native', () => {
		const src = [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			'declare const threshold: number',
			`const q = lq${BT}from u in \${users} where u.age > \${threshold} select u${BT}`,
			'const plain = threshold + 1',
		].join('\n')
		const { svc, ls } = serviceFor({ '/f.ts': src }, '/f.ts')
		const interpPos = src.indexOf('threshold}') - 2
		const native = ls.getDefinitionAtPosition?.('/f.ts', interpPos)
		const got = (svc.getDefinitionAtPosition as (f: string, p: number) => unknown)?.(
			'/f.ts',
			interpPos
		)
		expect(JSON.stringify(got)).to.equal(JSON.stringify(native))
		const plainPos = src.lastIndexOf('threshold')
		expect(
			JSON.stringify(
				(svc.getDefinitionAtPosition as (f: string, p: number) => unknown)?.('/f.ts', plainPos)
			)
		).to.equal(JSON.stringify(ls.getDefinitionAtPosition?.('/f.ts', plainPos)))
	})
})
