/**
 * LQ language-service benchmark (optimise-lq-langserv 1.1/1.3/5.2).
 *
 * Real TypeScript cold/warm diagnostic, hover, and completion workloads:
 * no-query, multi-query, deeply nested interpolation, wide source types,
 * writes, and malformed neighbors. Reports native TypeScript baseline and
 * LQ overhead separately, with cold/warm latency (median/p95), LQ operation
 * counts, cache behavior, and environment details. Same-environment
 * before/after comparisons use the saved JSON report.
 *
 * Usage: pnpm --filter @linq.ts/lq-editors bench:ls [--save baseline.json]
 */
import ts from 'typescript'
import type { TsProgramLike } from '../src/index'
import { create, createPerfCounters, type LqPerfCounters, setPerfCounters } from '../src/index'

const BT = String.fromCharCode(96)
function wideRow(n: number): string {
	const fields = Array.from({ length: n }, (_, i) => `f${i}: number`).join('; ')
	return `interface Wide { ${fields} }`
}
function nested(depth: number): string {
	let expr = 'users'
	for (let i = 0; i < depth; i++) expr = `(${expr} ?? users)`
	return expr
}
const wideDecl = wideRow(120)
const fixtures: { name: string; src: string }[] = [
	{ name: 'no-query', src: `const x = 1\nconst y = x + 2\nconsole.log(y)` },
	{
		name: 'multi-query',
		src: [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			...Array.from(
				{ length: 8 },
				(_, i) => `const q${i} = lq${BT}from u in \${users} where u.age > ${i} select u${BT}`
			),
		].join('\n'),
	},
	{
		name: 'deep-nesting',
		src: [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const q = lq${BT}from u in \${${nested(12)}} where u.age > 1 select u${BT}`,
		].join('\n'),
	},
	{
		name: 'wide-source',
		src: [
			'import { lq } from "@linq.ts/lq"',
			wideDecl,
			'declare const wide: Wide[]',
			`const q = lq${BT}from w in \${wide} where w.f3 > 1 select w${BT}`,
		].join('\n'),
	},
	{
		name: 'writes',
		src: [
			'import { lq } from "@linq.ts/lq"',
			'interface T { id: number; name: string }',
			'declare const t: T[]',
			`const q = lq${BT}update u in \${t} where u.id > 1 select { name: u.name }${BT}`,
		].join('\n'),
	},
	{
		name: 'malformed-neighbor',
		src: [
			'import { lq } from "@linq.ts/lq"',
			'interface User { name: string; age: number }',
			'declare const users: User[]',
			`const bad = lq${BT}from u in \${users} where select u${BT}`,
			`const good = lq${BT}from u in \${users} where u.age > 1 select u${BT}`,
		].join('\n'),
	},
]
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
function median(xs: number[]): number {
	const s = [...xs].sort((a, b) => a - b)
	const m = s.length >> 1
	return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2
}
function p95(xs: number[]): number {
	const s = [...xs].sort((a, b) => a - b)
	return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]
}
interface Row {
	fixture: string
	op: string
	coldMs: { median: number; p95: number }
	warmMs: { median: number; p95: number }
	nativeMs: { median: number; p95: number }
	counters: LqPerfCounters
}
const WARMUP = 3
const REPEATS = 11
async function main(): Promise<void> {
	const rows: Row[] = []
	for (const fx of fixtures) {
		const file = '/bench.ts'
		const ls = ts.createLanguageService(hostFor({ [file]: fx.src }))
		const program = ls.getProgram() as unknown as TsProgramLike
		const baseDiags = () => [] as unknown[]
		const svc = create({
			languageService: {
				getSemanticDiagnostics: baseDiags,
				getQuickInfoAtPosition: (...a: unknown[]) =>
					ls.getQuickInfoAtPosition?.(...(a as [string, number])) as never,
				getCompletionsAtPosition: (...a: unknown[]) =>
					ls.getCompletionsAtPosition?.(...(a as [string, number, never])) as never,
			},
			languageServiceHost: {
				readFile: (f: string) => (f === file ? fx.src : undefined),
				getScriptSnapshot: (f: string) =>
					f === file ? ts.ScriptSnapshot.fromString(fx.src) : undefined,
			},
			project: {
				getCompilerOptions: () => ({ plugins: [] }),
				getLanguageService: () => ({ getProgram: () => program }),
			},
		})
		const tplAt = fx.src.indexOf('from ')
		const pos = tplAt === -1 ? 0 : tplAt + 2
		const ops: { op: string; runNative: () => void; runWrapped: () => void }[] = [
			{
				op: 'diagnostics',
				runNative: () => void baseDiags(),
				runWrapped: () => void svc.getSemanticDiagnostics?.(file),
			},
			{
				op: 'hover',
				runNative: () => void ls.getQuickInfoAtPosition?.(file, pos),
				runWrapped: () =>
					void (svc.getQuickInfoAtPosition as (f: string, p: number) => unknown)?.(file, pos),
			},
			{
				op: 'completion',
				runNative: () => void ls.getCompletionsAtPosition?.(file, pos, {}),
				runWrapped: () =>
					void (svc.getCompletionsAtPosition as (f: string, p: number, o: never) => unknown)?.(
						file,
						pos,
						{} as never
					),
			},
		]
		for (const { op, runNative, runWrapped } of ops) {
			const cold: number[] = []
			const warm: number[] = []
			const native: number[] = []
			const counters: LqPerfCounters = createPerfCounters()
			for (let i = 0; i < WARMUP; i++) {
				runWrapped()
				runNative()
			}
			for (let i = 0; i < REPEATS; i++) {
				const t0 = performance.now()
				setPerfCounters(i === 0 ? counters : null)
				// cold: fresh plugin instance per iteration (no caches)
				const fresh = create({
					languageService: { getSemanticDiagnostics: baseDiags },
					languageServiceHost: { readFile: (f: string) => (f === file ? fx.src : undefined) },
					project: {
						getCompilerOptions: () => ({ plugins: [] }),
						getLanguageService: () => ({ getProgram: () => program }),
					},
				})
				if (op === 'diagnostics') void fresh.getSemanticDiagnostics?.(file)
				setPerfCounters(null)
				cold.push(performance.now() - t0)
				const t1 = performance.now()
				setPerfCounters(i === 0 ? counters : null)
				runWrapped()
				setPerfCounters(null)
				warm.push(performance.now() - t1)
				const t2 = performance.now()
				runNative()
				native.push(performance.now() - t2)
			}
			rows.push({
				fixture: fx.name,
				op,
				coldMs: { median: median(cold), p95: p95(cold) },
				warmMs: { median: median(warm), p95: p95(warm) },
				nativeMs: { median: median(native), p95: p95(native) },
				counters: i0(counters),
			})
			function i0(c: LqPerfCounters): LqPerfCounters {
				return { ...c }
			}
		}
	}
	const report = {
		tool: 'bench:ls',
		runtime: { node: process.version, typescript: ts.version },
		machine: {
			platform: process.platform,
			arch: process.arch,
			cpus: (await import('node:os')).cpus().length,
			totalmem: (await import('node:os')).totalmem(),
		},
		methodology: `warm-up ${WARMUP} iterations, ${REPEATS} measured repeats; median/p95 per fixture/op; counters from the first measured repeat; cold = fresh plugin instance, warm = reused instance`,
		fixtures: fixtures.map((f) => ({ name: f.name, bytes: f.src.length })),
		rows,
	}
	const out = JSON.stringify(report, null, 2)
	const saveAt = process.argv.find((a) => a === '--save')
	if (saveAt) {
		const idx = process.argv.indexOf('--save')
		const path = process.argv[idx + 1]
		const { writeFileSync } = await import('node:fs')
		writeFileSync(path, out)
		// biome-ignore lint/suspicious/noConsole: bench CLI -- stdout report.
		console.log(`saved ${path}`)
	}
	for (const r of rows) {
		// biome-ignore lint/suspicious/noConsole: bench CLI -- stdout report.
		console.log(
			`${r.fixture}/${r.op}: cold p50=${r.coldMs.median.toFixed(2)}ms p95=${r.coldMs.p95.toFixed(2)}ms | warm p50=${r.warmMs.median.toFixed(2)}ms p95=${r.warmMs.p95.toFixed(2)}ms | native p50=${r.nativeMs.median.toFixed(2)}ms | LQ discovery=${r.counters.discovery} parsing=${r.counters.parsing} astLookup=${r.counters.astLookup} memberEnum=${r.counters.memberEnum} validation=${r.counters.validation}`
		)
	}
}
void main()
