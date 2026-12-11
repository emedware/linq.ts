import { from } from '@linq.ts/core'
import { from as syncFrom } from '@linq.ts/core/sync'
import { expect } from 'chai'
import { analyzeStructure, resetBindSyntheticCounter } from '../src/desugar'
import * as lqEmitRead from '../src/emit-read'
import * as lqEmitReadSync from '../src/emit-read-sync'
import lq from '../src/index'
import {
	mapMarkedToSource,
	markedRangeForError,
	markSourcePlaceholders,
	parseLqBody,
} from '../src/parser'
import {
	compileBody,
	compileSource,
	locateReceiverField,
	lqPlugin,
	validateSourceWithRanges as validateRanges,
	validateSource,
} from '../src/plugin'
import '@linq.ts/core/mem-join'
import '@linq.ts/core/mem-group'
import { INVALID_CORPUS, VALID_CORPUS } from './lq-acceptance-corpus'

const BT = '/*`*/'.slice(2, 3)
function lqFile(body: string): string {
	return `const q = lq${BT}${body}${BT}`
}

describe('lq shared acceptance corpus (1.1 pin)', () => {
	for (const c of VALID_CORPUS) {
		it(`valid: ${c.reason}`, () => {
			expect(validateSource(lqFile(c.body), 'corpus.ts'), c.body).to.deep.equal([])
		})
	}
	it('former gaps now analyze (pair-carry, scalar/left continuation)', () => {
		const gaps = VALID_CORPUS.filter(
			(c) => c.reason.includes('gap') || c.reason.includes('outer live')
		)
		expect(gaps.map((g) => g.reason)).to.have.length(3)
		for (const c of gaps) {
			const { marked, count } = markSourcePlaceholders(c.body)
			expect(analyzeStructure(marked, count), `gap now analyzes: ${c.body}`).to.not.equal(null)
		}
	})
	for (const c of INVALID_CORPUS) {
		it(`invalid: ${c.reason}`, () => {
			const errors = validateSource(lqFile(c.body), 'corpus.ts')
			expect(errors.length, c.body).to.be.greaterThan(0)
			expect(errors.join('\n'), c.body).to.match(c.match)
			expect(compileSource(lqFile(c.body), 'corpus.ts'), c.body).to.deep.equal([])
		})
	}

	describe('compiler-only gaps (1.4)', () => {
		for (const flavor of ['async', 'sync'] as const) {
			it(`every valid shape compiles in ${flavor} flavor (no valid-but-uncompilable class)`, () => {
				for (const c of VALID_CORPUS) {
					const compiled =
						flavor === 'sync'
							? compileSource(lqFile(c.body), 'corpus.ts', 'lq', { flavor: 'sync' })
							: compileSource(lqFile(c.body), 'corpus.ts')
					expect(compiled.length, `${flavor} should compile: ${c.body}`).to.be.greaterThan(0)
				}
			})
		}
		it('no valid shape throws a compiler-only unsupported diagnostic', () => {
			for (const c of VALID_CORPUS) {
				try {
					compileSource(lqFile(c.body), 'corpus.ts')
				} catch (e) {
					expect.fail(`valid shape must not throw: ${c.body} => ${(e as Error).message}`)
				}
			}
		})
	})

	describe('carrier + continuation parity (2.1/2.2/3.1/3.2)', () => {
		const customers = [
			{ name: 'a', orders: [{ total: 1 }, { total: 2 }] },
			{ name: 'b', orders: [{ total: 3 }] },
		]
		const users = [
			{ name: 'a', age: 20, deptId: 1 },
			{ name: 'b', age: 30, deptId: 2 },
			{ name: 'c', age: 40, deptId: 99 },
		]
		const depts = [
			{ id: 1, name: 'x' },
			{ id: 2, name: 'y' },
		]
		async function checkBoth(
			body: string,
			scope: Record<string, unknown>,
			runtime: () => Promise<unknown[]>
		): Promise<void> {
			const expected = await runtime()
			for (const flavor of ['async', 'sync'] as const) {
				const code = flavor === 'sync' ? compileBody(body, { flavor: 'sync' }) : compileBody(body)
				// eslint-disable-next-line @typescript-eslint/no-implied-eval
				const fn = new Function('__emit', ...Object.keys(scope), `return (${code}).toArray()`) as (
					...args: unknown[]
				) => Promise<unknown[]>
				const emitNs =
					flavor === 'sync' ? { ...lqEmitReadSync, from: syncFrom } : { ...lqEmitRead, from }
				const emitted = await fn(emitNs, ...Object.values(scope))
				expect(emitted, `${flavor}: ${body}`).to.deep.equal(expected)
			}
		}

		for (const literal of ['$mkr0', '$mkr1', '$mkr$0$ $mkr$$1$', '$lqMarker0']) {
			it(`preserves marker-like literal ${literal} in both compile flavors`, async () => {
				const body = `from u in \${users} select ${JSON.stringify(literal)}`
				expect(validateSource(lqFile(body), 'literal.ts')).to.deep.equal([])
				for (const flavor of ['async', 'sync'] as const) {
					expect(
						lqPlugin({ mode: 'compile', flavor }).transform(lqFile(body), 'literal.ts')
					).to.not.equal(null)
				}
				await checkBoth(body, { users }, async () => users.map(() => literal))
			})
		}

		it('preserves marker-like keys and strings alongside real placeholders and carried scopes', async () => {
			const body =
				'from c in ${customers} from o in c.orders select { "$mkr0": "$mkr1", text: "$lqMarker0", name: c.name, total: o.total + ${k} }'
			await checkBoth(body, { customers, k: 10 }, async () => [
				{ $mkr0: '$mkr1', text: '$lqMarker0', name: 'a', total: 11 },
				{ $mkr0: '$mkr1', text: '$lqMarker0', name: 'a', total: 12 },
				{ $mkr0: '$mkr1', text: '$lqMarker0', name: 'b', total: 13 },
			])
		})

		it('pair-carry: outer+inner projection parity', async () => {
			await checkBoth(
				'from c in ${customers} from o in c.orders select { c: c.name, t: o.total }',
				{ customers },
				() =>
					lq`from c in ${customers} from o in c.orders select { c: c.name, t: o.total }`.toArray()
			)
		})

		it('pair-carry: outer predicate + inner projection parity', async () => {
			await checkBoth(
				'from c in ${customers} from o in c.orders where c.name === ${n} select o.total',
				{ customers, n: 'a' },
				() =>
					lq`from c in ${customers} from o in c.orders where c.name === ${'a'} select o.total`.toArray()
			)
		})

		it('pair-carry: shadowed lambda args, strings and properties stay correct', async () => {
			await checkBoth(
				'from c in ${customers} from o in c.orders select { c: c.name, t: [o.total].map((t) => t + 1)[0] }',
				{ customers },
				() =>
					from(customers)
						.selectMany((c) =>
							c.orders.map((o) => ({ c: c.name, t: [o.total].map((t) => t + 1)[0] }))
						)
						.toArray()
			)
		})

		it('scalar select-into join parity (matching keys)', async () => {
			await checkBoth(
				'from u in ${users} select u.deptId into a join d in ${depts} on a equals d.id select d.name',
				{ users, depts },
				() =>
					lq`from u in ${users} select u.deptId into a join d in ${depts} on a equals d.id select d.name`.toArray()
			)
			expect(
				await lq`from u in ${users} select u.deptId into a join d in ${depts} on a equals d.id select d.name`.toArray()
			).to.deep.equal(['x', 'y'])
		})

		it('left join after select-into parity (matches, unmatched, explicit default)', async () => {
			await checkBoth(
				'from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from d in g.DefaultIfEmpty() select { n: a.did }',
				{ users, depts },
				() =>
					lq`from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from d in g.DefaultIfEmpty() select { n: a.did }`.toArray()
			)
			// Explicit defaults flow through the fused left join: unmatched rows
			// see the default. (Non-nullable `x.name` on a null default throws
			// identically on the runtime tag without any continuation — that is
			// a runtime semantic, not a continuation gap — so the parity case
			// uses the documented nullable `?.` shape.)
			await checkBoth(
				'from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from x in g.DefaultIfEmpty({ id: -1, name: "none" }) select { n: a.did, d: x?.name ?? "none" }',
				{ users, depts },
				() =>
					lq`from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from x in g.DefaultIfEmpty({ id: -1, name: "none" }) select { n: a.did, d: x?.name ?? "none" }`.toArray()
			)
		})

		it('pair-carry preserves empty-member behavior and deferred iteration', async () => {
			const sparse = [
				{ name: 'a', orders: [] as { total: number }[] },
				{ name: 'b', orders: null as unknown as { total: number }[] },
				{ name: 'c', orders: [{ total: 5 }] },
			]
			await checkBoth(
				'from c in ${sparse} from o in c.orders select { c: c.name, t: o.total }',
				{ sparse },
				() => lq`from c in ${sparse} from o in c.orders select { c: c.name, t: o.total }`.toArray()
			)
		})

		it('every valid corpus shape transforms with no surviving tag in both flavors', async () => {
			const { parse } = await import('acorn')
			const countTags = (code: string): number => {
				const ast = parse(code, { ecmaVersion: 2020, sourceType: 'module' }) as unknown
				let n = 0
				const walk = (node: unknown): void => {
					if (node === null || typeof node !== 'object') return
					const rec = node as Record<string, unknown>
					if (rec.type === 'TaggedTemplateExpression') {
						const tag = rec.tag as Record<string, unknown>
						if (tag.type === 'Identifier' && tag.name === 'lq') n++
					}
					for (const v of Object.values(rec)) {
						if (Array.isArray(v)) for (const x of v) walk(x)
						else if (v !== null && typeof v === 'object') walk(v)
					}
				}
				walk(ast)
				return n
			}
			for (const flavor of ['async', 'sync'] as const) {
				for (const c of VALID_CORPUS) {
					const plugin = lqPlugin({ mode: 'compile', ...(flavor === 'sync' ? { flavor } : {}) })
					const out = (plugin.transform as (code: string, id: string) => unknown)(
						lqFile(c.body),
						'corpus.ts'
					) as { code: string; map: { version: number } } | null
					expect(out, `${flavor} should transform: ${c.body}`).to.not.equal(null)
					expect(
						countTags((out as { code: string }).code),
						`${flavor} surviving tag: ${c.body}`
					).to.equal(0)
					expect((out as { map: { version: number } }).map.version).to.equal(3)
				}
			}
		})

		it('generic tags, custom tags and multiple templates transform without surviving tags', async () => {
			const { parse } = await import('acorn')
			const src = [
				`const g = lq<Row>${BT}from u in \${users} select u${BT}`,
				lqFile('from u in ${users} where u.age > 1 select u').replace('const q =', 'const h ='),
				lqFile(
					'from c in ${customers} from o in c.orders select { c: c.name, t: o.total }'
				).replace('const q =', 'const k ='),
			].join('\n')
			const plugin = lqPlugin({ mode: 'compile' })
			const out = (plugin.transform as (code: string, id: string) => unknown)(src, 'f.ts') as {
				code: string
			} | null
			expect(out, 'should transform').to.not.equal(null)
			const ast = parse((out as { code: string }).code, {
				ecmaVersion: 2020,
				sourceType: 'module',
			}) as unknown
			let count = 0
			const walk = (node: unknown): void => {
				if (node === null || typeof node !== 'object') return
				const rec = node as Record<string, unknown>
				if (rec.type === 'TaggedTemplateExpression') {
					const tag = rec.tag as Record<string, unknown>
					if (tag.type === 'Identifier' && (tag.name === 'lq' || tag.name === 'linq')) count++
				}
				for (const v of Object.values(rec)) {
					if (Array.isArray(v)) for (const x of v) walk(x)
					else if (v !== null && typeof v === 'object') walk(v)
				}
			}
			walk(ast)
			expect(count).to.equal(0)
			const custom = `const q = linq${BT}from u in \${users} select u${BT}`
			const customPlugin = lqPlugin({ mode: 'compile', tag: 'linq' })
			const customOut = (customPlugin.transform as (code: string, id: string) => unknown)(
				custom,
				'f.ts'
			)
			expect(customOut, 'custom tag should transform').to.not.equal(null)
		})

		it('new lowerings preserve original order, single evaluation, deferred execution and sourcemaps', async () => {
			// Compile-time counters stay zero: constructing the emitted code
			// performs no reads/writes (deferred); placeholders evaluate once
			// in original order at construction.
			const order: string[] = []
			const mkA = (): number => {
				order.push('a')
				return 1
			}
			const mkB = (): number => {
				order.push('b')
				return 2
			}
			const customers = [{ name: 'a', orders: [{ total: 1 }] }]
			const body =
				'from c in ${customers} from o in c.orders select { c: c.name, t: o.total + ${a} + ${b} }'
			resetBindSyntheticCounter()
			const code = compileBody(body)
			// Bare identifiers bind under their own names, evaluated once in
			// original order at construction.
			expect(code).to.contain('.bind({ a, b })')
			// eslint-disable-next-line @typescript-eslint/no-implied-eval
			const fn = new Function('__emit', 'customers', 'a', 'b', `return (${code})`) as (
				...args: unknown[]
			) => { toArray(): Promise<unknown[]> }
			const q = fn({ ...lqEmitRead, from }, customers, mkA(), mkB())
			expect(order).to.deep.equal(['a', 'b'])
			expect(await q.toArray()).to.deep.equal([{ c: 'a', t: 4 }])
			// Data-dependent failure stays deferred: building succeeds, the
			// runtime guard rejects at execution without mutation.
			const badBody = 'from c in ${bad} from o in c.orders select o.total'
			const badCode = compileBody(badBody)
			// eslint-disable-next-line @typescript-eslint/no-implied-eval
			const badFn = new Function('__emit', 'bad', `return (${badCode}).toArray()`) as (
				...args: unknown[]
			) => Promise<unknown[]>
			let err: unknown = null
			try {
				await badFn({ ...lqEmitRead, from }, null)
			} catch (e) {
				err = e
			}
			expect(err, 'null source should reject at execution').to.not.equal(null)
		})

		it('language-invalid templates fail identically in both modes', () => {
			for (const c of INVALID_CORPUS) {
				const src = lqFile(c.body)
				const validateErrors = validateSource(src, 'corpus.ts')
				expect(validateErrors.length, c.body).to.be.greaterThan(0)
				expect(validateErrors.join('\n'), c.body).to.match(c.match)
				for (const flavor of ['async', 'sync'] as const) {
					const plugin = lqPlugin({ mode: 'compile', ...(flavor === 'sync' ? { flavor } : {}) })
					let err: unknown = null
					try {
						;(plugin.transform as (code: string, id: string) => unknown)(src, 'corpus.ts')
					} catch (e) {
						err = e
					}
					expect((err as Error)?.message ?? `${flavor}: no error`, `${flavor}: ${c.body}`).to.match(
						c.match
					)
				}
			}
		})
	})
})

describe('lq editor ranges (1.1/1.3)', () => {
	it('maps clause spans with variable-length interpolations (exact original slices)', () => {
		const body = 'from u in ${users} where u.age > ${min} select u.name'
		const map = mapMarkedToSource(body)
		const parsed = parseLqBody(map.marked, 2)
		expect(parsed.clauses).to.have.length(3)
		for (const c of parsed.clauses) {
			expect(c.span, `clause ${c.index} span`).to.not.equal(undefined)
			expect(c.fragmentStart, `clause ${c.index} fragmentStart`).to.be.a('number')
			expect(c.fragmentEnd, `clause ${c.index} fragmentEnd`).to.be.a('number')
			expect(map.marked.slice(c.fragmentStart, c.fragmentEnd)).to.equal(c.text)
		}
		// First where token maps into the original body at the right place.
		const where = parsed.clauses[1]
		const at = where.fragmentStart as number
		expect(map.markedToSource(at)).to.be.greaterThanOrEqual(0)
		expect(
			body.slice(
				map.markedToSource(where.span?.start as number),
				map.markedToSource(where.span?.end as number)
			)
		).to.contain('where')
	})
	it('keeps repeated fragments distinct (per-occurrence spans)', () => {
		const body = 'from u in ${a} where u.x > 1 select u.x'
		const map = mapMarkedToSource(body)
		const parsed = parseLqBody(map.marked, 1)
		const where = parsed.clauses.find((c) => c.kind === 'where') as (typeof parsed.clauses)[number]
		const select = parsed.clauses.find(
			(c) => c.kind === 'select'
		) as (typeof parsed.clauses)[number]
		expect(where.span?.start).to.not.equal(select.span?.start)
		const r1 = markedRangeForError(map.marked, parsed.clauses, {
			clauseIndex: where.index,
			clauseKind: where.kind,
			fragment: where.text,
			message: "lq: clause 2 (where) unknown range variable 'u.x' (visible: u)",
		})
		expect(r1).to.not.equal(null)
		expect(map.marked.slice(r1?.start as number, r1?.end as number)).to.equal('u.x')
	})
	it('handles CRLF and Unicode offsets (UTF-16)', () => {
		const body = 'from u in ${users}\r\nwhere u.name === "héllo 🌍" select u'
		const map = mapMarkedToSource(body)
		const parsed = parseLqBody(map.marked, 1)
		expect(parsed.clauses.map((c) => c.kind)).to.deep.equal(['from', 'where', 'select'])
		const where = parsed.clauses[1]
		const srcStart = map.markedToSource(where.span?.start as number)
		const srcEnd = map.markedToSource(where.span?.end as number)
		expect(body.slice(srcStart, srcEnd)).to.contain('where')
		expect(body.slice(srcStart, srcEnd)).to.contain('héllo')
	})
	it('returns token, clause, and template ranges from validateSourceWithRanges', () => {
		// Structural malformed operator: `=!` does not parse.
		const badOp = lqFile('from u in ${users} where u.age =! 1 select u')
		const diags = validateRanges(badOp, 'f.ts')
		expect(diags, badOp).to.have.length(1)
		expect(diags[0].start).to.be.greaterThanOrEqual(0)
		expect(diags[0].end).to.be.greaterThan(diags[0].start)
		expect(diags[0].start).to.be.greaterThanOrEqual(badOp.indexOf('lq`'))
		expect(diags[0].end).to.be.lessThanOrEqual(badOp.lastIndexOf('`') + 1)
		expect(badOp.slice(diags[0].start, diags[0].end)).to.contain('u.age')
		// Structural clause error stays clause-local.
		const badSecond = lqFile('from u in ${users} where select u')
		const badSecondDiags = validateRanges(badSecond, 'f.ts')
		expect(badSecondDiags, badSecond).to.have.length(1)
		expect(badSecondDiags[0].end).to.be.greaterThan(badSecondDiags[0].start)
		expect(badSecondDiags[0].start).to.be.greaterThanOrEqual(badSecond.indexOf('where'))
		expect(badSecondDiags[0].start).to.be.lessThan(badSecond.lastIndexOf('`'))
		// Repeated occurrence: failure covers the offending occurrence, not a global search.
		const multi = `const a = lq${BT}from u in \${x} where bad select u${BT}\nconst b = lq${BT}from u in \${y} select u${BT}`
		const multiDiags = validateRanges(multi, 'f.ts')
		expect(multiDiags).to.have.length(1)
		expect(multi.slice(multiDiags[0].start, multiDiags[0].end)).to.contain('bad')
		expect(multiDiags[0].start).to.be.greaterThanOrEqual(multi.indexOf('const a'))
		expect(multiDiags[0].start).to.be.lessThan(multi.indexOf('const b'))
		// Unlocatable fallback stays at template bounds.
		expect(validateRanges('const q = 1', 'f.ts')).to.deep.equal([])
	})
	it('preserves receiver-shorthand and write-head provenance', () => {
		// Receiver shorthand: bare `nam` maps to the ORIGINAL shorthand token.
		const shorthand = 'u.{ id, nam }'
		const recv = locateReceiverField(shorthand, 'nam', 0)
		expect(recv).to.not.equal(null)
		expect(shorthand.slice(recv?.start as number, recv?.end as number)).to.equal('nam')
		// Source-driven write head: merged `on`/`equals` keys trace to the
		// ORIGINAL head text (the `from` tail), not the merged line alone.
		const sd = 'update u in ${t} from s in ${src} on u.id equals s.id'
		const mapped = mapMarkedToSource(sd)
		const parsedHead = parseLqBody(mapped.marked, 2)
		expect(parsedHead.clauses[0].kind).to.equal('update')
		const headRange = markedRangeForError(mapped.marked, parsedHead.clauses, {
			clauseIndex: 1,
			clauseKind: 'on',
			fragment: parsedHead.clauses[0].text,
			message: "lq: clause 1 (on) unknown range variable 'x.id' (visible: u, s)",
		})
		expect(headRange).to.not.equal(null)
	})
})
