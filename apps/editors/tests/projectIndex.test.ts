import { expect } from 'chai'
import ts from 'typescript'
import { makeMemberResolver, type TsProgramLike } from '../src/index'
import { buildProjectQueryIndex } from '../src/projectIndex'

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

describe('lq-editor project query index (5.1)', () => {
	it('includes unsaved and closed-file references, excludes dependencies', () => {
		const userTs = 'export interface User { name: string; age: number }'
		const openTs = [
			'import { lq } from "@linq.ts/lq"',
			'import type { User } from "./user"',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${users} where u.age > 18 select u${BT}`,
		].join('\n')
		const closedTs = [
			'import { lq } from "@linq.ts/lq"',
			'import type { User } from "./user"',
			'declare const archived: User[]',
			`const q = lq${BT}from u in \${archived} select u.age${BT}`,
		].join('\n')
		const files: Record<string, string> = {
			'/user.ts': userTs,
			'/open.ts': openTs,
			'/closed.ts': closedTs,
		}
		// Unsaved edit: host snapshot differs from readFile.
		const unsaved = openTs.replace('u.age > 18', 'u.age > 21')
		const ls = ts.createLanguageService(hostFor(files))
		const program = ls.getProgram() as unknown as TsProgramLike
		const index = buildProjectQueryIndex(
			program,
			{
				getScriptFileNames: () => [...Object.keys(files), '/node_modules/dep/f.ts'],
				getScriptSnapshot: (f: string) => {
					if (f === '/open.ts') return ts.ScriptSnapshot.fromString(unsaved)
					if (f === '/node_modules/dep/f.ts') return ts.ScriptSnapshot.fromString('const q = 1')
					if (files[f] !== undefined) return ts.ScriptSnapshot.fromString(files[f])
					return undefined
				},
				readFile: (f: string) => files[f],
			},
			'lq',
			(f, b, s) => makeMemberResolver(program, f, b, s) as never
		)
		expect(index.tainted).to.equal(false)
		const names = index.files.map((f) => f.fileName)
		expect(names).to.include('/open.ts')
		expect(names).to.include('/closed.ts')
		expect(names.some((n) => n.includes('node_modules'))).to.equal(false)
		// Unsaved snapshot wins over the stale readFile content.
		const open = index.files.find((f) => f.fileName === '/open.ts')
		expect(open?.source).to.contain('u.age > 21')
		// Closed file (never opened in an editor) is indexed from readFile.
		const closed = index.files.find((f) => f.fileName === '/closed.ts')
		expect(closed?.refs.some((r) => r.role === 'direct-member' && r.member === 'age')).to.equal(
			true
		)
		// Identity keys resolve through the import.
		const ages = index.files.flatMap((f) =>
			f.refs.filter((r) => r.member === 'age' && r.identityKey)
		)
		expect(ages.length).to.be.greaterThan(0)
		expect(new Set(ages.map((r) => r.identityKey)).size).to.equal(1)
	})

	it('marks tainted when a file cannot be analyzed', () => {
		const files: Record<string, string> = {
			'/a.ts': `const q = lq${BT}from u in \${x} select u${BT}`,
		}
		const ls = ts.createLanguageService(hostFor(files))
		const program = ls.getProgram() as unknown as TsProgramLike
		const index = buildProjectQueryIndex(
			program,
			{
				getScriptFileNames: () => ['/a.ts', '/boom.ts'],
				getScriptSnapshot: (f: string) => {
					if (f === '/boom.ts') throw new Error('snapshot exploded')
					if (files[f] !== undefined) return ts.ScriptSnapshot.fromString(files[f])
					return undefined
				},
				readFile: (f: string) => files[f],
			},
			'lq',
			() => {
				throw new Error('no resolver')
			}
		)
		expect(index.tainted).to.equal(true)
	})
})

describe('lq-editor canonical property identity: aliases, generics, inheritance (1.2)', () => {
	it('resolves imported aliases to one canonical key', () => {
		const files: Record<string, string> = {
			'/user.ts': 'export interface User { name: string }',
			'/f.ts': [
				'import type { User as Person } from "./user"',
				'declare const people: Person[]',
				'const q = people.length',
			].join('\n'),
		}
		const ls = ts.createLanguageService(hostFor(files))
		const program = ls.getProgram()!
		const checker = program.getTypeChecker()
		const sf = program.getSourceFile('/f.ts')!
		let sym: ts.Symbol | undefined
		function visit(n: ts.Node): void {
			if (
				ts.isIdentifier(n) &&
				n.text === 'people' &&
				n.parent &&
				!ts.isVariableDeclaration(n.parent)
			) {
				const t = checker.getTypeAtLocation(n)
				const el = (
					checker as unknown as { getElementTypeOfArrayType(t: ts.Type): ts.Type }
				).getElementTypeOfArrayType(t as ts.Type)
				if (el) sym = checker.getPropertyOfType(el, 'name')
			}
			ts.forEachChild(n, visit)
		}
		visit(sf)
		expect(sym, 'alias property symbol').to.not.equal(undefined)
		const { canonicalPropertyIdentity } =
			require('../src/navigation') as typeof import('../src/navigation')
		const id = canonicalPropertyIdentity(
			{ name: 'name', typeString: 'string', symbol: sym as never },
			checker as never,
			'/f.ts'
		)
		expect(id.ambiguous).to.equal(false)
		expect(id.canonicalKey).to.contain('/user.ts')
	})

	it('distinguishes unrelated same-spelled fields and inherited declarations', () => {
		const { canonicalPropertyIdentity } =
			require('../src/navigation') as typeof import('../src/navigation')
		const declA = {
			getSourceFile: () => ({ fileName: '/a.ts' }),
			getStart: () => 10,
			getEnd: () => 14,
		}
		const declB = {
			getSourceFile: () => ({ fileName: '/b.ts' }),
			getStart: () => 10,
			getEnd: () => 14,
		}
		const userAge = canonicalPropertyIdentity(
			{ name: 'age', typeString: 'number', symbol: { declarations: [declA] } },
			{},
			'/a.ts'
		)
		const companyAge = canonicalPropertyIdentity(
			{ name: 'age', typeString: 'string', symbol: { declarations: [declB] } },
			{},
			'/b.ts'
		)
		expect(userAge.canonicalKey).to.not.equal(companyAge.canonicalKey)
		const base = canonicalPropertyIdentity(
			{ name: 'id', typeString: 'number', symbol: { declarations: [declA] } },
			{},
			'/child.ts'
		)
		expect(base.canonicalKey).to.contain('/a.ts')
	})
})
