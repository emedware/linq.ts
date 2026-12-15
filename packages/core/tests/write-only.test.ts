import { expect } from 'chai'
import { MemStore } from '../src/mem'
import { from } from '../src/mem-linq'
import type { Queryable } from '../src/query'
import {
	assertReadableQueryable,
	isWriteOnlyQueryable,
	WRITE_ONLY_QUERYABLE,
	WriteOnlyQueryable,
} from '../src/write-only'
import '../src/mem-order'
import '../src/mem-set'
import '../src/mem-join'
import '../src/mem-sequence'
import '../src/mem-merge'

function makeCommand(count = 1, rows: { n: number }[] = [{ n: 1 }]) {
	let runs = 0
	const source = new WriteOnlyQueryable<{ n: number }>({
		runCount: async () => {
			runs++
			return count
		},
		runRows: async () => {
			runs++
			return rows
		},
	})
	return { source, runs: () => runs }
}

describe('write-only queryable (1.1)', () => {
	it('implements the public Queryable contract', async () => {
		const { source } = makeCommand(2)
		const asQuery: Queryable<{ n: number }> = source
		expect(await asQuery.count()).to.equal(2)
	})

	it('is thenable as PromiseLike<number> via await', async () => {
		const { source } = makeCommand(3)
		expect(await source).to.equal(3)
	})

	it('carries the shared marker; probe detects it without instanceof', () => {
		const { source } = makeCommand()
		expect((source as unknown as Record<PropertyKey, unknown>)[WRITE_ONLY_QUERYABLE]).to.equal(true)
		expect(isWriteOnlyQueryable(source)).to.equal(true)
		expect(isWriteOnlyQueryable(Object.create(source))).to.equal(true)
	})

	it('assertReadableQueryable rejects write-only queryables (fresh and completed)', async () => {
		const { source } = makeCommand(1, [{ n: 7 }])
		expect(() => assertReadableQueryable(source, 'from')).to.throw(/write-only queryable/)
		await source.toArray()
		expect(() => assertReadableQueryable(source, 'join')).to.throw(/write-only queryable/)
	})

	it('assertReadableQueryable accepts arrays, plain iterables, and read sources', () => {
		expect(() => assertReadableQueryable([{ n: 1 }], 'from')).to.not.throw()
		expect(() => assertReadableQueryable(new Set([{ n: 1 }]), 'union')).to.not.throw()
		expect(() => assertReadableQueryable(from([{ n: 1 }]), 'join')).to.not.throw()
		expect(() => assertReadableQueryable('x', 'from')).to.not.throw()
		expect(() => assertReadableQueryable(null, 'from')).to.not.throw()
	})

	it('provider wrappers forwarding the marker are detected', () => {
		const wrapper = { isWriteOnly: true, toArray: async () => [] as { n: number }[] }
		expect(isWriteOnlyQueryable(wrapper)).to.equal(true)
		expect(() => assertReadableQueryable(wrapper, 'concat')).to.throw(/write-only queryable/)
	})

	it('regular Queryable instances are non-thenable', () => {
		const q = from([{ n: 1 }])
		expect((q as unknown as { then?: unknown }).then).to.equal(undefined)
		expect(isWriteOnlyQueryable(q)).to.equal(false)
	})

	it('third-party read sources without then keep working and are not flagged', async () => {
		const thirdParty = {
			owner: {},
			where() {
				return this
			},
			select() {
				return this
			},
			toArray: async () => [{ n: 9 }],
			count: async () => 1,
		}
		expect(isWriteOnlyQueryable(thirdParty)).to.equal(false)
		expect(await thirdParty.toArray()).to.deep.equal([{ n: 9 }])

		describe('write-only queryable (1.2 single execution)', () => {
			it('concurrent count consumers share one execution', async () => {
				let runs = 0
				const source = new WriteOnlyQueryable<{ n: number }>({
					runCount: async () => {
						runs++
						return 5
					},
					runRows: async () => [],
				})
				const [a, b] = await Promise.all([source.count(), source.count()])
				expect(a).to.equal(5)
				expect(b).to.equal(5)
				expect(runs).to.equal(1)
			})

			it('repeated await reuses the cached outcome', async () => {
				let runs = 0
				const source = new WriteOnlyQueryable<{ n: number }>({
					runCount: async () => {
						runs++
						return 4
					},
					runRows: async () => [],
				})
				expect(await source).to.equal(4)
				expect(await source).to.equal(4)
				expect(runs).to.equal(1)
			})

			it('Promise.resolve and async-return assimilation execute once', async () => {
				let runs = 0
				const source = new WriteOnlyQueryable<{ n: number }>({
					runCount: async () => {
						runs++
						return 6
					},
					runRows: async () => [],
				})
				const viaResolve = await Promise.resolve(source)
				const viaReturn = await (async () => source)()
				expect(viaResolve).to.equal(6)
				expect(viaReturn).to.equal(6)
				expect(runs).to.equal(1)
			})

			it('rows then count reuses rows length', async () => {
				const { source, runs } = makeCommand(0, [{ n: 1 }, { n: 2 }, { n: 3 }])
				const rows = await source.toArray()
				expect(rows).to.have.length(3)
				expect(await source.count()).to.equal(3)
				expect(runs()).to.equal(1)
			})

			it('count then toArray rejects with a result-mode error', async () => {
				const { source, runs } = makeCommand(2, [{ n: 1 }, { n: 2 }])
				expect(await source.count()).to.equal(2)
				let err: unknown = null
				try {
					await source.toArray()
				} catch (e) {
					err = e
				}
				expect((err as Error).message).to.match(/after count\(\).*not supported/)
				expect(runs()).to.equal(1)
			})

			it('retained failures reject again without retrying', async () => {
				let runs = 0
				const boom = new Error('boom')
				const source = new WriteOnlyQueryable<{ n: number }>({
					runCount: async () => {
						runs++
						throw boom
					},
					runRows: async () => {
						runs++
						throw boom
					},
				})
				await source.count().catch(() => undefined)
				let second: unknown = null
				try {
					await source.count()
				} catch (e) {
					second = e
				}
				expect(second).to.equal(boom)
				expect(runs).to.equal(1)
			})

			it('a new instance executes again explicitly', async () => {
				let runs = 0
				const make = () =>
					new WriteOnlyQueryable<{ n: number }>({
						runCount: async () => {
							runs++
							return runs
						},
						runRows: async () => [],
					})
				expect(await make().count()).to.equal(1)
				expect(await make().count()).to.equal(2)
			})
		})
	})
})

describe('write-only queryable (1.3 unsupported members)', () => {
	const UNSUPPORTED: [string, (s: WriteOnlyQueryable<{ n: number }>) => unknown][] = [
		['where', (s) => s.where(() => true)],
		['select', (s) => s.select((x) => x)],
		['longCount', (s) => s.longCount()],
		['count(predicate)', (s) => s.count(() => true)],
		['first', (s) => s.first()],
		['single', (s) => s.single()],
		['elementAt', (s) => s.elementAt(0)],
		['any', (s) => s.any()],
		['all', (s) => s.all(() => true)],
		['contains', (s) => s.contains({ n: 1 })],
		['sequenceEqual', (s) => s.sequenceEqual([])],
		['concat', (s) => s.concat([])],
		['union', (s) => s.union([])],
		['intersect', (s) => s.intersect([])],
		['except', (s) => s.except([])],
		['unionBy', (s) => s.unionBy([], (x) => x.n)],
		['intersectBy', (s) => s.intersectBy([], (x) => x.n)],
		['exceptBy', (s) => s.exceptBy([], (x) => x.n)],
		['distinctBy', (s) => s.distinctBy((x) => x.n)],
		[
			'join',
			(s) =>
				s.join(
					[],
					(x) => x.n,
					(x: { n: number }) => x.n,
					(o) => o
				),
		],
		[
			'groupJoin',
			(s) =>
				s.groupJoin(
					[],
					(x) => x.n,
					(x: { n: number }) => x.n,
					(o) => o
				),
		],
		[
			'groupBy',
			(s) =>
				s.groupBy(
					(x) => x.n,
					(k) => k
				),
		],
		[
			'aggregateBy',
			(s) =>
				s.aggregateBy(
					(x) => x.n,
					0,
					(a) => a
				),
		],
		['orderBy', (s) => s.orderBy((x) => x.n)],
		['orderByDescending', (s) => s.orderByDescending((x) => x.n)],
		['thenBy', (s) => s.thenBy((x) => x.n)],
		['thenByDescending', (s) => s.thenByDescending((x) => x.n)],
		['skip', (s) => s.skip(1)],
		['take', (s) => s.take(1)],
		['distinct', (s) => s.distinct()],
		['order', (s) => s.order()],
		['orderDescending', (s) => s.orderDescending()],
		['reverse', (s) => s.reverse()],
		['append', (s) => s.append({ n: 9 })],
		['prepend', (s) => s.prepend({ n: 9 })],
		['skipWhile', (s) => s.skipWhile({ n: 1 })],
		['takeWhile', (s) => s.takeWhile((x) => x.n > 0)],
		['skipLast', (s) => s.skipLast(1)],
		['takeLast', (s) => s.takeLast(1)],
		['chunk', (s) => s.chunk(2)],
		['zip', (s) => s.zip([1], (x, y) => x.n + y)],
		['defaultIfEmpty', (s) => s.defaultIfEmpty()],
		['countBy', (s) => s.countBy((x) => x.n)],
		['cast', (s) => s.cast((x) => x)],
	]

	for (const [name, call] of UNSUPPORTED) {
		it(`${name} throws without executing`, async () => {
			let runs = 0
			const source = new WriteOnlyQueryable<{ n: number }>({
				runCount: async () => {
					runs++
					return 1
				},
				runRows: async () => {
					runs++
					return [{ n: 1 }]
				},
			})
			let err: unknown = null
			try {
				await call(source)
			} catch (e) {
				err = e
			}
			expect((err as Error)?.message ?? `${name}: no error`, name).to.match(
				/not supported on a write-only queryable/
			)
			expect(runs, name).to.equal(0)
			// Later supported consumption still works — no mode was selected.
			expect(await source.count()).to.equal(1)
			expect(runs).to.equal(1)
		})
	}

	it('terminal unsupported members throw without executing', async () => {
		const TERMINALS: [string, (s: WriteOnlyQueryable<{ n: number }>) => unknown][] = [
			['firstOrDefault', (s) => s.firstOrDefault()],
			['singleOrDefault', (s) => s.singleOrDefault()],
			['last', (s) => s.last()],
			['lastOrDefault', (s) => s.lastOrDefault()],
			['elementAtOrDefault', (s) => s.elementAtOrDefault(0)],
			['toDictionary', (s) => s.toDictionary((x) => x.n)],
			['toLookup', (s) => s.toLookup((x) => x.n)],
			['toHashSet', (s) => s.toHashSet()],
			['toList', (s) => s.toList()],
			['sum', (s) => s.sum()],
			['avg', (s) => s.avg()],
			['average', (s) => s.average()],
			['min', (s) => s.min()],
			['max', (s) => s.max()],
			['minBy', (s) => s.minBy((x) => x.n)],
			['maxBy', (s) => s.maxBy((x) => x.n)],
			['aggregate', (s) => s.aggregate(0, (a) => a)],
			['ofType', (s) => s.ofType((x): x is { n: number } => true)],
		]
		for (const [name, call] of TERMINALS) {
			let runs = 0
			const source = new WriteOnlyQueryable<{ n: number }>({
				runCount: async () => {
					runs++
					return 1
				},
				runRows: async () => {
					runs++
					return [{ n: 1 }]
				},
			})
			let err: unknown = null
			try {
				await call(source)
			} catch (e) {
				err = e
			}
			expect((err as Error)?.message ?? `${name}: no error`, name).to.match(
				/not supported on a write-only queryable/
			)
			expect(runs, name).to.equal(0)
		}
	})

	it('async iteration throws without executing', async () => {
		let runs = 0
		const source = new WriteOnlyQueryable<{ n: number }>({
			runCount: async () => {
				runs++
				return 1
			},
			runRows: async () => {
				runs++
				return [{ n: 1 }]
			},
		})
		let err: unknown = null
		try {
			for await (const _row of source) {
				// should not reach
			}
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/not supported on a write-only queryable/)
		expect(runs).to.equal(0)
	})
})

describe('write-only queryable (1.4 snapshot protection)', () => {
	it('repeated toArray consumers cannot corrupt each other', async () => {
		const source = new WriteOnlyQueryable<{ n: number; tags: string[] }>({
			runCount: async () => 1,
			runRows: async () => [{ n: 1, tags: ['a'] }],
		})
		const first = await source.toArray()
		first[0].n = 999
		first[0].tags.push('mutated')
		const second = await source.toArray()
		expect(second).to.deep.equal([{ n: 1, tags: ['a'] }])
		expect(first).to.not.deep.equal(second)
	})

	it('mutating executor-owned rows after execution does not corrupt the cache', async () => {
		const owned = [{ n: 1, tags: ['a'] }]
		const source = new WriteOnlyQueryable<{ n: number; tags: string[] }>({
			runCount: async () => 1,
			runRows: async () => owned,
		})
		const before = await source.toArray()
		owned[0].n = 42
		owned[0].tags.push('late')
		const after = await source.toArray()
		expect(after).to.deep.equal(before)
		expect(after).to.deep.equal([{ n: 1, tags: ['a'] }])
	})

	it('rows-mode count still reflects execution length after mutation', async () => {
		const source = new WriteOnlyQueryable<{ n: number }>({
			runCount: async () => 99,
			runRows: async () => [{ n: 1 }, { n: 2 }],
		})
		const rows = await source.toArray()
		rows.length = 0
		expect(await source.count()).to.equal(2)
	})
})

describe('write-only queryable guards (2.1 core)', () => {
	function writeCmd(rows: { n: number }[] = [{ n: 1 }]) {
		return new WriteOnlyQueryable<{ n: number }>({
			runCount: async () => rows.length,
			runRows: async () => rows,
		})
	}

	it('from() rejects fresh and completed write-only queryables', async () => {
		const fresh = writeCmd()
		expect(() => from(fresh as unknown as never)).to.throw(/write-only queryable/)
		const done = writeCmd([{ n: 5 }])
		expect(await done.toArray()).to.deep.equal([{ n: 5 }])
		expect(() => from(done as unknown as never)).to.throw(/write-only queryable/)
	})

	it('joins reject write-only inners at composition time', () => {
		const outer = from([{ n: 1 }])
		const cmd = writeCmd()
		expect(() =>
			outer.join(
				cmd as unknown as never,
				(o) => o.n,
				(i: { n: number }) => i.n,
				(o) => o
			)
		).to.throw(/write-only queryable/)
		expect(() =>
			outer.groupJoin(
				cmd as unknown as never,
				(o) => o.n,
				(i: { n: number }) => i.n,
				(o) => o
			)
		).to.throw(/write-only queryable/)
	})

	it('selectMany-produced write sources reject when yielded', () => {
		const cmd = writeCmd()
		const q = from([{ n: 1 }]).selectMany(() => cmd as unknown as never)
		expect(() => q.toArray()).to.throw(/write-only queryable/)
	})

	it('set operations reject write-only others, empty or not', () => {
		const outer = from([{ n: 1 }])
		const cmd = writeCmd()
		for (const op of ['concat', 'union', 'intersect', 'except'] as const) {
			expect(() => outer[op](cmd as unknown as never), op).to.throw(/write-only queryable/)
		}
		// Empty-input shortcuts still validate: the guard runs before any short circuit.
		const emptyOuter = from([] as { n: number }[])
		expect(() => emptyOuter.union(cmd as unknown as never)).to.throw(/write-only queryable/)
	})

	it('sequenceEqual rejects without executing the write', async () => {
		let runs = 0
		const cmd = new WriteOnlyQueryable<{ n: number }>({
			runCount: async () => {
				runs++
				return 1
			},
			runRows: async () => {
				runs++
				return [{ n: 1 }]
			},
		})
		let err: unknown = null
		try {
			await from([{ n: 1 }]).sequenceEqual(cmd as unknown as never)
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/write-only queryable/)
		expect(runs).to.equal(0)
	})

	it('explicitly returned row arrays remain valid inputs', async () => {
		const cmd = writeCmd([{ n: 7 }, { n: 8 }])
		const rows = await cmd.toArray()
		expect(await from(rows).count()).to.equal(2)
		expect(await from(rows).sequenceEqual(rows)).to.equal(true)
		expect(await from(rows).union(rows).count()).to.equal(2)
	})

	it('mergeFrom source rejects write-only commands before mutation', async () => {
		const target = MemStore.instance.from([{ n: 1 }])
		const cmd = writeCmd([{ n: 2 }])
		let err: unknown = null
		try {
			await MemStore.instance.execute(target, {
				kind: 'mergeFrom',
				source: cmd as unknown as never,
				match: (t, s) => t.n === s.n,
				whenMatched: () => ({}),
				whenNotMatched: (s: { n: number }) => ({ ...s }),
			})
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/write-only queryable/)
	})
})
