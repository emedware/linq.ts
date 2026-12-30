import { expect } from 'chai'
import '../src/mem'
import '../src/mem-delete'
import '../src/mem-insert'
import '../src/mem-join'
import '../src/mem-merge'
import '../src/mem-order'
import '../src/mem-sequence'
import '../src/mem-set'
import '../src/mem-transaction'
import '../src/mem-update'
import { MemStore } from '../src/mem'
import type { Queryable, SyncQueryable } from '../src/query'
import { from as syncFrom } from '../src/sync'
import { type SyncObservedQuery, watch } from '../src/watch'

interface Row {
	id: number
	name: string
	age?: number
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

function deferred<T>() {
	let resolve!: (v: T) => void
	let reject!: (e: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

describe('view observation contract + hints', () => {
	it('creation and dirty hints execute no query; invalidate coalesces; readers are independent', async () => {
		let executions = 0
		const root: Queryable<number> = {
			[Symbol.asyncIterator]() {
				throw new Error('expected toArray only')
			},
			toArray() {
				executions++
				return Promise.resolve([1, 2])
			},
		} as unknown as Queryable<number>
		const a = watch(root)
		const b = watch(root)
		expect(executions).to.equal(0)
		expect(a.dirty).to.equal(true)
		const hintsA: number[] = []
		const hintsB: number[] = []
		a.subscribeDirty(() => hintsA.push(executions))
		expect(executions).to.equal(0)
		a.invalidate()
		a.invalidate()
		await tick()
		expect(hintsA).to.deep.equal([0])
		expect(hintsB).to.deep.equal([])
		expect(a.dirty).to.equal(true)
		expect(b.dirty).to.equal(true)
		await a.toArray()
		expect(a.dirty).to.equal(false)
		expect(b.dirty).to.equal(true)
		expect(executions).to.equal(1)
		await b.changed()
		expect(b.dirty).to.equal(true)
		b.subscribeDirty(() => hintsB.push(1))
		await b.toArray()
		expect(b.dirty).to.equal(false)
	})

	it('failed reads leave dirty and preserve the previous acknowledged baseline', async () => {
		let fail = false
		const rows = [1, 2]
		const view: Queryable<number> = {
			[Symbol.asyncIterator]() {
				throw new Error('expected toArray only')
			},
			async toArray() {
				if (fail) throw new Error('boom')
				return [...rows]
			},
		} as unknown as Queryable<number>
		const obs = watch(view)
		expect(await obs.toArray()).to.deep.equal([1, 2])
		expect(obs.dirty).to.equal(false)
		fail = true
		let caught = false
		try {
			await obs.toArray()
		} catch (e) {
			caught = String((e as Error).message).includes('boom')
		}
		expect(caught).to.equal(true)
		expect(obs.dirty).to.equal(true)
		fail = false
		rows.push(3)
		expect(await obs.changed()).to.equal(true)
		const diff = await obs.changes()
		expect(diff.changed).to.equal(true)
		expect(diff.added).to.deep.equal([3])
	})

	it('signal during an async read leaves the listener dirty (acknowledges only its captured generation)', async () => {
		const gate = deferred<number[]>()
		let reads = 0
		const view: Queryable<number> = {
			[Symbol.asyncIterator]() {
				throw new Error('expected toArray only')
			},
			toArray() {
				reads++
				return reads === 1 ? gate.promise : Promise.resolve([1, 2, 3])
			},
		} as unknown as Queryable<number>
		const obs = watch(view)
		const pending = obs.toArray()
		obs.invalidate()
		gate.resolve([1, 2])
		expect(await pending).to.deep.equal([1, 2])
		expect(obs.dirty).to.equal(true)
	})

	it('coverage, host subscription, fake external writer, reconnect, callback isolation and disposal', async () => {
		const rows = [{ id: 1, name: 'a' }]
		let hostSignal: (() => void) | undefined
		let teardownCalls = 0
		let subscribes = 0
		const obs = watch(syncFrom(rows), {
			subscribeInvalidations(signal) {
				subscribes++
				hostSignal = signal
				return () => {
					teardownCalls++
				}
			},
		})
		expect(subscribes).to.equal(1)
		expect(obs.coverage.complete).to.equal(true)
		expect(obs.coverage.sources).to.include('host-signals')
		expect(obs.coverage.sources).to.include('local-writes')
		expect(obs.coverage.sources).to.include('manual')
		expect(obs.coverage.dependencies[0]?.kind).to.equal('array')
		const hints: number[] = []
		obs.subscribeDirty(() => {
			hints.push(1)
			throw new Error('callback failure')
		})
		obs.subscribeDirty(() => hints.push(2))
		// Fake external writer commits then signals (including a reconnect gap refresh).
		rows[0].name = 'external'
		hostSignal?.()
		hostSignal?.()
		await tick()
		expect(hints).to.deep.equal([1, 2])
		expect(await obs.toArray()).to.deep.equal([{ id: 1, name: 'external' }])
		const delivered: Row[][] = []
		const errors: unknown[] = []
		const unsub = obs.subscribe(
			(next) => {
				delivered.push(next)
			},
			(err) => {
				errors.push(err)
			}
		)
		await tick()
		expect(delivered).to.have.length(1)
		rows.push({ id: 2, name: 'b' })
		hostSignal?.()
		await tick()
		expect(delivered.at(-1)).to.deep.equal(rows)
		unsub()
		obs.dispose()
		expect(teardownCalls).to.equal(1)
		// Ignored after teardown and rejects operations after disposal.
		hostSignal?.()
		await tick()
		expect(delivered.at(-1)).to.deep.equal(rows)
		expect(() => obs.toArray()).to.throw(/disposed/)
		expect(() => obs.invalidate()).to.throw(/disposed/)
		expect(() => obs.subscribe(() => undefined)).to.throw(/disposed/)
		expect(() => obs.subscribeDirty(() => undefined)).to.throw(/disposed/)
		expect(errors).to.deep.equal([])
	})
})

describe('snapshots, changed and keyed changes', () => {
	it('detects direct in-place edits while clean, isolates consumers, supports equality and snapshot overrides', async () => {
		const rows = [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
		]
		const obs = watch(syncFrom(rows))
		const returned = obs.toArray()
		expect(obs.dirty).to.equal(false)
		returned[0]!.name = 'consumer'
		returned.push({ id: 99, name: 'push' })
		expect(rows[0]!.name).to.equal('a')
		expect(obs.changed()).to.equal(false)
		rows[0]!.name = 'direct'
		expect(obs.dirty).to.equal(false)
		expect(obs.changed()).to.equal(true)
		// changed() does not consume the baseline.
		expect(obs.changed()).to.equal(true)
		expect(obs.changes().changed).to.equal(true)
		expect(obs.changed()).to.equal(false)

		// Case-insensitive equality override.
		const eqRows = [{ id: 1, name: 'A' }]
		const eqObs = watch(syncFrom(eqRows), {
			equals: (a, b) => a.id === b.id && a.name.toLowerCase() === b.name.toLowerCase(),
		})
		eqObs.toArray()
		eqRows[0]!.name = 'a'
		expect(eqObs.changed()).to.equal(false)

		// Unsupported values fail explicitly unless both overrides are supplied.
		const mapRows = [{ id: 1, data: new Map([['x', 1]]) }]
		expect(() => watch(syncFrom(mapRows)).toArray()).to.throw(/unsupported value/)
		expect(() => watch(syncFrom([{ id: 1, fn: () => 1 }])).toArray()).to.throw(/unsupported value/)
		const custom = watch(syncFrom(mapRows), {
			snapshot: (r) => ({ id: r.id, data: new Map(r.data) }),
			equals: (a, b) => a.id === b.id && a.data.get('x') === b.data.get('x'),
		})
		expect(custom.toArray()).to.deep.equal([{ id: 1, data: new Map([['x', 1]]) }])
		mapRows[0]!.data.set('x', 2)
		expect(custom.changed()).to.equal(true)
	})

	it('rejects identifiable one-shot iterator roots before enumeration', () => {
		function* once() {
			yield 1
			yield 2
		}
		const gen = once()
		let enumerated = false
		const query = syncFrom({
			*[Symbol.iterator]() {
				enumerated = true
				yield* gen
			},
		})
		// Direct generator root is identifiable (re-iterating returns itself).
		expect(() => watch(syncFrom(gen))).to.throw(/repeatable|one-shot/)
		expect(enumerated).to.equal(false)
		expect(query.toArray()).to.deep.equal([1, 2])

		// Derived memory queries must keep the one-shot root metadata.
		let enumeratedWhere = false
		function* onceWhere() {
			enumeratedWhere = true
			yield 1
			yield 2
		}
		expect(() => watch(syncFrom(onceWhere()).where((x) => x > 0))).to.throw(/repeatable|one-shot/)
		expect(enumeratedWhere).to.equal(false)
		expect(() => watch(syncFrom(once()).select((x) => x))).to.throw(/repeatable|one-shot/)
		expect(() =>
			watch(
				syncFrom(once())
					.bind({ x: 1 })
					.where((x) => x > 0)
			)
		).to.throw(/repeatable|one-shot/)
		expect(() => watch(syncFrom(once()).selectMany((x) => [x, x * 10]))).to.throw(
			/repeatable|one-shot/
		)
		expect(() =>
			watch(
				syncFrom([{ id: 1 }]).join(
					once(),
					(x) => x.id,
					(x) => x,
					(a, b) => ({ ...a, other: b })
				)
			)
		).to.throw(/repeatable|one-shot/)
		expect(() => watch(syncFrom([1]).concat(once()))).to.throw(/repeatable|one-shot/)
	})

	it('keyed changes: first read, duplicate rejection without acknowledgement, filter transitions, updates, key changes, order-only', () => {
		const rows: Row[] = []
		const obs = watch(syncFrom(rows), { key: (r) => r.id })
		const first = obs.changes()
		expect(first.changed).to.equal(false)
		expect(first.added).to.deep.equal([])
		expect(obs.dirty).to.equal(false)

		rows.push({ id: 1, name: 'a', age: 10 }, { id: 2, name: 'b', age: 20 })
		obs.invalidate()
		const added = obs.changes()
		expect(added.changed).to.equal(true)
		expect(added.added).to.deep.equal(rows)
		expect(added.removed).to.deep.equal([])
		expect(added.updated).to.deep.equal([])

		// Duplicate keys fail without acknowledging the previous baseline.
		rows.push({ id: 2, name: 'dup' })
		obs.invalidate()
		expect(() => obs.changes()).to.throw(/duplicate key/)
		expect(obs.dirty).to.equal(true)
		rows.pop()

		// Filter/update/key-change in one transition.
		rows.splice(0, rows.length, { id: 2, name: 'b2', age: 21 }, { id: 3, name: 'c', age: 30 })
		obs.invalidate()
		const mixed = obs.changes()
		expect(mixed.changed).to.equal(true)
		expect(mixed.added.map((r) => r.id)).to.deep.equal([3])
		expect(mixed.removed.map((r) => r.id)).to.deep.equal([1])
		expect(mixed.updated).to.deep.equal([
			{ before: { id: 2, name: 'b', age: 20 }, after: { id: 2, name: 'b2', age: 21 } },
		])

		// Kept equal, but order changed: changed true with empty diff lists.
		const reordered = [...rows].reverse()
		rows.splice(0, rows.length, ...reordered)
		obs.invalidate()
		const orderOnly = obs.changes()
		expect(orderOnly.changed).to.equal(true)
		expect(orderOnly.added).to.deep.equal([])
		expect(orderOnly.removed).to.deep.equal([])
		expect(orderOnly.updated).to.deep.equal([])

		const invalid = watch(syncFrom(rows), { key: (r) => r as unknown as string })
		expect(() => invalid.changes()).to.throw(/string or number/)
	})
})

it('custom snapshot copies preserve prototypes/functions and isolate changes()/subscribe() output', async () => {
	class Box {
		constructor(
			public value: number,
			public fn: () => number
		) {}
	}
	class PlainBox {
		constructor(public value: number) {}
	}
	const fn = () => 42
	const rows = [{ id: 1, value: 10 }]
	const obs = watch(syncFrom(rows), {
		key: () => 1,
		snapshot: (r) => new Box(r.value, fn) as unknown as { id: number; value: number },
		equals: (a, b) => (a as unknown as Box).value === (b as unknown as Box).value,
	})
	const first = obs.changes()
	expect(first.added[0]).to.be.instanceOf(Box)
	expect((first.added[0] as unknown as Box).fn).to.equal(fn)
	;(first.added[0] as unknown as Box).value = 999
	// Mutating the returned diff must not corrupt the stored baseline.
	const second = obs.changes()
	expect(second.changed).to.equal(false)
	expect((second.added ?? []).length).to.equal(0)

	const boxRows = [{ id: 1, value: 5 }]
	const plain = watch(syncFrom(boxRows), {
		key: () => 1,
		snapshot: (r) => new PlainBox(r.value) as unknown as { id: number; value: number },
		equals: (a, b) => (a as unknown as PlainBox).value === (b as unknown as PlainBox).value,
	})
	const delivered: unknown[] = []
	plain.subscribe((next) => {
		delivered.push(next[0])
	})
	await tick()
	expect(delivered[0]).to.be.instanceOf(PlainBox)
	;(delivered[0] as PlainBox).value = 999
	plain.invalidate()
	await tick()
	// Consumer mutation of delivered row must not corrupt stored delivery state.
	expect(delivered).to.have.length(1)
	boxRows[0]!.value = 6
	plain.invalidate()
	await tick()
	expect(delivered).to.have.length(2)
	expect(delivered[1] as PlainBox).to.be.instanceOf(PlainBox)
	expect((delivered[1] as PlainBox).value).to.equal(6)
})

it('custom snapshot copies preserve typed arrays, DataView, ArrayBuffer and Buffer', () => {
	const BufferCtor = (
		globalThis as {
			Buffer?: {
				isBuffer(v: unknown): boolean
				from(v: number[]): unknown
			}
		}
	).Buffer
	const source = [{ id: 1 }]
	const obs = watch(syncFrom(source), {
		key: () => 1,
		snapshot: () =>
			({
				id: 1,
				floats: new Float64Array([1, 2]),
				view: new DataView(new Uint8Array([3, 4, 5]).buffer),
				buffer: new Uint8Array([6, 7]).buffer,
				...(BufferCtor ? { nodeBuffer: BufferCtor.from([8, 9]) } : {}),
			}) as unknown as { id: number },
		equals: () => true,
	})
	const added = obs.changes().added[0] as unknown as {
		floats: Float64Array
		view: DataView
		buffer: ArrayBuffer
		nodeBuffer?: unknown
	}
	expect(added.floats).to.be.instanceOf(Float64Array)
	expect([...added.floats]).to.deep.equal([1, 2])
	expect(added.view).to.be.instanceOf(DataView)
	expect([
		...new Uint8Array(added.view.buffer, added.view.byteOffset, added.view.byteLength),
	]).to.deep.equal([3, 4, 5])
	expect(added.buffer).to.be.instanceOf(ArrayBuffer)
	expect([...new Uint8Array(added.buffer)]).to.deep.equal([6, 7])
	if (BufferCtor) {
		expect(BufferCtor.isBuffer(added.nodeBuffer)).to.equal(true)
		expect([...(added.nodeBuffer as Uint8Array)]).to.deep.equal([8, 9])
	}
})

it('accepts third-party SyncQueryable operands without Symbol.iterator and defers custom iterables', () => {
	const makeSyncOther = (): SyncQueryable<{ id: number; n: number }> => {
		const other = {
			toArray: () => [{ id: 1, n: 7 }],
			where: () => other,
		} as unknown as SyncQueryable<{ id: number; n: number }>
		return other
	}
	const other = makeSyncOther()
	const observed = watch(other, { key: (r) => r.id })
	expect(observed.toArray()).to.deep.equal([{ id: 1, n: 7 }])
	expect(observed.changed()).to.equal(false)
	expect(observed.changes().changed).to.equal(false)
	observed.dispose()
	const joined = syncFrom([{ id: 1 }]).join(
		other,
		(x) => x.id,
		(y) => y.id,
		(a, b) => ({ ...a, n: b?.n })
	)
	expect(joined.toArray()).to.deep.equal([{ id: 1, n: 7 }])
	expect(
		syncFrom([{ id: 1 }])
			.groupJoin(
				makeSyncOther(),
				(x) => x.id,
				(y) => y.id,
				(a, group) => ({ id: a.id, n: group.count() })
			)
			.toArray()
	).to.deep.equal([{ id: 1, n: 1 }])
	expect(
		syncFrom([{ id: 1 }])
			.concat(makeSyncOther() as unknown as SyncQueryable<{ id: number }>)
			.count()
	).to.equal(2)
	expect(
		syncFrom([{ id: 1 }])
			.zip(makeSyncOther(), (a, b) => ({ id: a.id, n: b.n }))
			.toArray()
	).to.deep.equal([{ id: 1, n: 7 }])
	expect(
		syncFrom([{ id: 1 }])
			.union(makeSyncOther() as unknown as SyncQueryable<{ id: number }>)
			.count()
	).to.equal(2)

	let iteratorCalls = 0
	const customIterable: Iterable<number> = {
		[Symbol.iterator]() {
			iteratorCalls++
			let index = 0
			return {
				next() {
					return index < 1 ? { done: false, value: ++index } : { done: true, value: undefined }
				},
				[Symbol.iterator]() {
					return this
				},
			}
		},
	}
	const deferred = syncFrom(customIterable)
	expect(iteratorCalls).to.equal(0)
	const deferredObs = watch(deferred)
	expect(iteratorCalls).to.equal(0)
	expect(deferredObs.toArray()).to.deep.equal([1])
	expect(iteratorCalls).to.equal(1)
})

it('treats NaN number keys with SameValueZero for order-only change detection', () => {
	const rows = [{ id: Number.NaN, name: 'a' }]
	const obs = watch(syncFrom(rows), { key: (r) => r.id })
	const first = obs.changes()
	expect(first.changed).to.equal(true)
	const second = obs.changes()
	expect(second.changed).to.equal(false)
	expect(second.added).to.deep.equal([])
	expect(second.removed).to.deep.equal([])
})

describe('exact subscriptions', () => {
	it('delivers initial empty results, ignores hidden edits, coalesces signals and refreshes in-flight work', async () => {
		const rows = [{ id: 1, name: 'a', hidden: 1 }]
		const view = syncFrom(rows).select((r) => ({ id: r.id, name: r.name }))
		const obs = watch(view)
		const received: { id: number; name: string }[][] = []
		obs.subscribe((next) => {
			received.push(next)
		})
		await tick()
		expect(received).to.deep.equal([[{ id: 1, name: 'a' }]])

		// Hidden edit never changes the projected result.
		rows[0]!.hidden = 2
		obs.invalidate()
		await tick()
		expect(received).to.have.length(1)

		// Coalesce multiple signals into one evaluation/delivery.
		rows[0]!.name = 'b'
		obs.invalidate()
		rows[0]!.name = 'c'
		obs.invalidate()
		await tick()
		expect(received).to.have.length(2)
		expect(received[1]).to.deep.equal([{ id: 1, name: 'c' }])

		// In-flight subscriber: a signal during next() queues one follow-up.
		const gate = deferred<void>()
		let inFlightDeliveries = 0
		const unsub = obs.subscribe(async (next) => {
			inFlightDeliveries++
			if (inFlightDeliveries === 2) await gate.promise
			received.push(next)
		})
		await tick()
		expect(inFlightDeliveries).to.equal(1)
		rows[0]!.name = 'd'
		obs.invalidate()
		await tick()
		// First subscriber delivered 'd'; second is stuck in its initial delivery.
		expect(received.at(-1)).to.deep.equal([{ id: 1, name: 'd' }])
		rows[0]!.name = 'e'
		obs.invalidate()
		gate.resolve()
		await tick()
		await tick()
		expect(received.at(-1)).to.deep.equal([{ id: 1, name: 'e' }])
		unsub()
	})

	it('isolates errors, preserves unread differences and stops after unsubscribe', async () => {
		const rows = [{ id: 1, name: 'a' }]
		const obs = watch(syncFrom(rows))
		const errors: unknown[] = []
		const good: Row[][] = []
		let failNext = true
		obs.subscribe(
			() => {
				if (failNext) {
					failNext = false
					throw new Error('next failed')
				}
			},
			(e) => errors.push(e)
		)
		obs.subscribe((next) => {
			good.push(next)
		})
		await tick()
		expect(errors).to.have.length(1)
		expect(good).to.deep.equal([[{ id: 1, name: 'a' }]])
		rows.push({ id: 2, name: 'b' })
		obs.invalidate()
		await tick()
		expect(good.at(-1)).to.deep.equal(rows)
		// Consumer mutation of delivered rows does not affect stored delivery state.
		good[0]![0]!.name = 'mutated'
		expect(rows[0]!.name).to.equal('a')
	})

	it('stopped subscribers receive no onError for in-flight rejections after unsubscribe/dispose', async () => {
		const rows = [{ id: 1, name: 'a' }]
		const obs = watch(syncFrom(rows))
		const errors: unknown[] = []
		let unsub!: () => void
		unsub = obs.subscribe(
			() => {
				unsub()
				throw new Error('after unsubscribe')
			},
			(e) => errors.push(e)
		)
		await tick()
		expect(errors).to.deep.equal([])

		const gate = deferred<void>()
		const obs2 = watch(syncFrom(rows))
		const errors2: unknown[] = []
		obs2.subscribe(
			async () => {
				await gate.promise
				throw new Error('after dispose')
			},
			(e) => errors2.push(e)
		)
		await tick()
		obs2.dispose()
		gate.resolve()
		await tick()
		expect(errors2).to.deep.equal([])
	})

	it('reports equality/copy failures through onError without unhandled rejections and keeps observing', async () => {
		let throwEquals = false
		const rows = [{ id: 1, v: 1 }]
		const obs = watch(syncFrom(rows), {
			equals: (a, b) => {
				if (throwEquals) throw new Error('eq boom')
				return a.id === b.id && a.v === b.v
			},
		})
		const errors: unknown[] = []
		const delivered: number[][] = []
		const unhandled: unknown[] = []
		const onUnhandled = (reason: unknown) => unhandled.push(reason)
		process.on('unhandledRejection', onUnhandled)
		try {
			obs.subscribe(
				(next) => {
					delivered.push(next.map((r) => r.v))
				},
				(error) => errors.push(error)
			)
			await tick()
			expect(delivered).to.deep.equal([[1]])
			rows[0]!.v = 2
			throwEquals = true
			obs.invalidate()
			await tick()
			expect(errors).to.have.length(1)
			expect(delivered).to.have.length(1)
			expect(unhandled).to.deep.equal([])
			throwEquals = false
			obs.invalidate()
			await tick()
			expect(delivered.at(-1)).to.deep.equal([2])
		} finally {
			process.off('unhandledRejection', onUnhandled)
		}
	})

	it('reports evaluation errors through onError without dropping the subscription', async () => {
		let fail = true
		const rows = [1]
		const view = syncFrom(rows).select((n) => {
			if (fail) throw new Error('eval failed')
			return n
		})
		const obs = watch(view)
		const errors: unknown[] = []
		const received: number[][] = []
		obs.subscribe(
			(next) => {
				received.push(next)
			},
			(e) => errors.push(e)
		)
		await tick()
		expect(errors).to.have.length(1)
		expect(received).to.deep.equal([])
		fail = false
		obs.invalidate()
		await tick()
		expect(received).to.deep.equal([[1]])
	})
})

describe('materializers', () => {
	it('preserves sync/async flavor parity and evaluates once per materialization', async () => {
		let syncEvals = 0
		let asyncEvals = 0
		const syncRows = [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
			{ id: 1, name: 'dup' },
		]
		const asyncRows = [...syncRows]
		const sQuery = syncFrom(syncRows).select((r) => {
			syncEvals++
			return r
		})
		const obsS: SyncObservedQuery<Row> = watch(sQuery)
		const s1 = obsS.toArray()
		const s2 = obsS.toList()
		expect(s1).to.deep.equal(syncRows)
		expect(s2).to.deep.equal(syncRows)
		expect(obsS.toHashSet()).to.be.instanceOf(Set)
		expect(obsS.toDictionary((r) => r.id).get(1)).to.deep.equal({ id: 1, name: 'dup' })
		expect(
			obsS
				.toLookup((r) => r.id)
				.get(1)!
				.map((r) => r.name)
		).to.deep.equal(['a', 'dup'])
		expect(syncEvals).to.equal(15) // 3 rows per eval × 5 materializations

		const aQuery = MemStore.instance.from(asyncRows).select((r) => {
			asyncEvals++
			return r
		})
		const obsA = watch(aQuery)
		expect(obsA.toArray()).to.be.instanceOf(Promise)
		expect(await obsA.toArray()).to.deep.equal(asyncRows)
		expect(await obsA.toList()).to.deep.equal(asyncRows)
		expect(await obsA.toHashSet()).to.be.instanceOf(Set)
		expect((await obsA.toDictionary((r) => r.id)).get(2)).to.deep.equal({ id: 2, name: 'b' })
		expect((await obsA.toLookup((r) => r.id)).get(1)).to.have.length(2)
		expect(asyncEvals).to.equal(18) // 3 rows × 6 materializations
	})

	it('keeps full ordered baselines after lossy conversions and recovers from selector failure', () => {
		const rows: Row[] = [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
		]
		const obs = watch(syncFrom(rows), { key: (r) => r.id })
		const collapsed = obs.toDictionary(() => 'same')
		expect([...collapsed.values()]).to.deep.equal([rows[1]])
		expect(obs.changes()).to.deep.equal({ changed: false, added: [], removed: [], updated: [] })
		const dict = obs.toDictionary((r) => r.id)
		expect([...dict.keys()]).to.deep.equal([1, 2])
		// Reordering did not change the dictionary's set of keys, but the full ordered baseline sees it.
		rows.reverse()
		expect(obs.changed()).to.equal(true)
		const orderDiff = obs.changes()
		expect(orderDiff.changed).to.equal(true)
		expect(orderDiff.added).to.deep.equal([])
		expect(orderDiff.removed).to.deep.equal([])

		let failOnce = true
		const obs2 = watch(syncFrom(rows))
		obs2.toArray()
		rows.push({ id: 3, name: 'c' })
		expect(() =>
			obs2.toDictionary((r) => {
				if (r.id === 3 && failOnce) {
					failOnce = false
					throw new Error('selector failed')
				}
				return r.id
			})
		).to.throw(/selector failed/)
		expect(obs2.dirty).to.equal(true)
		// Previous baseline preserved: changes still reports the added row.
		const changes = obs2.changes()
		expect(changes.added).to.deep.equal([{ id: 3, name: 'c' }])
		expect(obs2.dirty).to.equal(false)
	})
})

describe('memory source signals', () => {
	it('propagates dependencies through aliases, bindings, shells, joins and set operands; isolates unrelated tables', async () => {
		const left: Row[] = [{ id: 1, name: 'a' }]
		const right: { id: number; age: number }[] = [{ id: 1, age: 10 }]
		const unrelated: Row[] = [{ id: 9, name: 'z' }]
		const tLeft = syncFrom(left)
		const alias = syncFrom(left)
		const tRight = syncFrom(right)
		const tOther = syncFrom(unrelated)

		const bound = tLeft.bind({ min: 0 }).where((r) => r.id >= 0)
		const boundObs = watch(bound)
		boundObs.toArray()
		alias.update({ id: 1 }, { name: 'via-alias' })
		expect(boundObs.dirty).to.equal(true)
		boundObs.toArray()

		// Join depends on both explicit operands.
		const joined = watch(
			tLeft.join(
				tRight,
				(l) => l.id,
				(r) => r.id,
				(l, r) => ({ ...l, age: r?.age })
			)
		)
		joined.toArray()
		tRight.update({ id: 1 }, { age: 99 })
		expect(joined.dirty).to.equal(true)
		joined.toArray()
		tLeft.update({ id: 1 }, { name: 'left2' })
		expect(joined.dirty).to.equal(true)

		// Set operands union dependencies.
		const union = watch(syncFrom([{ id: 1, name: 'base' }]).union(tLeft))
		union.toArray()
		alias.update({ id: 1 }, { name: 'via-alias-2' })
		expect(union.dirty).to.equal(true)

		// Unrelated table sharing the same owner does not signal.
		const lone = watch(tOther)
		lone.toArray()
		tLeft.update({ id: 1 }, { name: 'x' })
		expect(lone.dirty).to.equal(false)
		await tick()
	})

	it('publishes sync and async Array/Set mutations: CRUD, merge, deleteFrom, transactions, rollback', async () => {
		for (const backing of ['array', 'set'] as const) {
			const initial: Row[] = [
				{ id: 1, name: 'a', age: 1 },
				{ id: 2, name: 'b', age: 2 },
			]
			const target = backing === 'array' ? initial : new Set(initial)
			const table = syncFrom(target) as unknown as {
				insert(r: Row[]): number
				update(m: object, p: object): number
				upsert(m: object, i: Row, p: object): number
				mergeFrom(src: unknown, m: Function, o: object): number
				deleteFrom(src: unknown, m: Function): number
				delete(m: object): number
			}
			const obs = watch(syncFrom(target))
			obs.toArray()
			let signals = 0
			obs.subscribeDirty(() => signals++)
			table.insert([{ id: 3, name: 'c', age: 3 }])
			await tick()
			expect(signals).to.equal(1)
			obs.toArray()
			table.update({ id: 1 }, { age: 10 })
			await tick()
			expect(signals).to.equal(2)
			obs.toArray()
			table.upsert({ id: 8 }, { id: 8, name: 'new', age: 8 }, { age: 8 })
			await tick()
			expect(signals).to.equal(3)
			obs.toArray()
			table.mergeFrom(
				syncFrom([
					{ id: 2, age: 20 },
					{ id: 9, age: 9 },
				]),
				(t: Row, s: Row) => t.id === s.id,
				{
					whenMatched: (_t: Row, s: Row) => ({ age: s.age }),
					whenNotMatched: (s: Row) => ({ id: s.id, name: 'merged', age: s.age }),
				}
			)
			await tick()
			expect(signals).to.equal(4)
			obs.toArray()
			table.deleteFrom(syncFrom([{ id: 3 }]), (t: Row, s: Row) => t.id === s.id)
			await tick()
			expect(signals).to.equal(5)
			obs.toArray()
			table.delete({ id: 8 })
			await tick()
			expect(signals).to.equal(6)
		}

		// Async table CRUD also signals (MemStore.instance.from returns an async table).
		const live: Row[] = [{ id: 1, name: 'a', age: 1 }]
		const asyncTable = MemStore.instance.from(live)
		const asyncObs = watch(asyncTable)
		await asyncObs.toArray()
		let asyncSignals = 0
		asyncObs.subscribeDirty(() => asyncSignals++)
		await asyncTable.insert([{ id: 2, name: 'b', age: 2 }])
		await tick()
		expect(asyncSignals).to.equal(1)

		// Transaction commit coalesces per target; rollback does not signal.
		const txRows: Row[] = [{ id: 1, name: 'a', age: 1 }]
		const txTable = MemStore.instance.from(txRows)
		const right: Row[] = []
		const rightTable = MemStore.instance.from(right)
		const txObs = watch(
			txTable.join(
				right,
				(l) => l.id,
				(r) => r.id,
				(l, r) => [l.name, r?.name]
			)
		)
		await txObs.toArray()
		let txSignals = 0
		txObs.subscribeDirty(() => txSignals++)
		const trx = await MemStore.instance.beginTransaction()
		await trx.execute(txTable as never, {
			kind: 'insert',
			rows: [{ id: 2, name: 'b', age: 2 }],
		})
		await trx.execute(txTable as never, {
			kind: 'update',
			match: { id: 1 },
			patch: { age: 5 },
		})
		await trx.execute(rightTable as never, {
			kind: 'insert',
			rows: [{ id: 2, name: 'right' }],
		})
		await tick()
		expect(txSignals).to.equal(0)
		await trx.commit()
		await tick()
		expect(txSignals).to.equal(1)
		expect(await txObs.toArray()).to.deep.include(['b', 'right'])
		const trx2 = await MemStore.instance.beginTransaction()
		await trx2.execute(txTable as never, {
			kind: 'delete',
			match: { id: 2 },
		})
		await trx2.rollback()
		await tick()
		expect(txSignals).to.equal(1)
	})

	it('exact delivery does not acknowledge an unread keyed update', async () => {
		const rows = [{ id: 1, name: 'before' }]
		const obs = watch(syncFrom(rows), { key: (r) => r.id })
		const [before] = obs.toArray()
		const names: string[] = []
		obs.subscribe(([row]) => {
			names.push(row.name)
		})
		await tick()
		rows[0].name = 'after'
		obs.invalidate()
		await tick()
		expect(names).to.deep.equal(['before', 'after'])
		expect(obs.changes().updated).to.deep.equal([{ before, after: rows[0] }])
		obs.dispose()
	})

	it('publishes a partial batch when a later row rejects its patch', async () => {
		for (const kind of ['update', 'upsert', 'mergeFrom'] as const) {
			for (const set of [false, true]) {
				const first = { id: 1, name: 'a' }
				const rows = [first, Object.freeze({ id: 2, name: 'b' })]
				const target = set ? new Set(rows) : rows
				const obs = watch(syncFrom(target))
				obs.toArray()
				let signals = 0
				obs.subscribeDirty(() => signals++)
				const table = syncFrom(target) as unknown as {
					update(m: object, p: object): number
					upsert(m: object, i: Row, p: object): number
					mergeFrom(src: unknown, m: Function, o: object): number
				}
				const patch = { name: 'changed' }
				expect(() => {
					if (kind === 'update') table.update(() => true, patch)
					else if (kind === 'upsert') table.upsert(() => true, first, patch)
					else
						table.mergeFrom(syncFrom(rows), (a: Row, b: Row) => a.id === b.id, {
							whenMatched: () => patch,
						})
				}).to.throw()
				expect(first.name, kind).to.equal('changed')
				expect(obs.dirty).to.equal(true)
				await tick()
				expect(signals).to.equal(1)
				obs.dispose()
			}
		}
	})

	it('failed writes before mutation leave no signal', async () => {
		const rows: Row[] = [{ id: 1, name: 'a', age: 1 }]
		const table = syncFrom(rows) as unknown as {
			update(m: object, p: object, o?: object): number
			mergeFrom(src: unknown, m: Function, o: object): number
		}
		const obs = watch(syncFrom(rows))
		obs.toArray()
		let signals = 0
		obs.subscribeDirty(() => signals++)
		expect(() => table.update({ id: 99 }, { age: 2 }, { expected: 'one' })).to.throw(/one/)
		await tick()
		expect(signals).to.equal(0)
		// A failing match callback before mutation does not signal.
		expect(() =>
			table.mergeFrom(
				syncFrom([{ id: 2 }]),
				() => {
					throw new Error('match failed')
				},
				{ whenNotMatched: () => ({ id: 2, name: 'x', age: 2 }) }
			)
		).to.throw(/match failed/)
		await tick()
		expect(signals).to.equal(0)
		expect(rows).to.have.length(1)
	})

	it('Set mergeFrom applies NaN and BigInt patches and signals the committed write', async () => {
		const nanRows = new Set([{ id: 1, value: null as unknown }])
		const nanTable = syncFrom(nanRows) as unknown as {
			mergeFrom(src: unknown, m: Function, o: object): number
		}
		const nanObs = watch(syncFrom(nanRows))
		nanObs.toArray()
		let nanSignals = 0
		nanObs.subscribeDirty(() => nanSignals++)
		nanTable.mergeFrom(
			syncFrom([{ id: 1, value: Number.NaN }]),
			(t: { id: number }, s: { id: number }) => t.id === s.id,
			{ whenMatched: (_t: unknown, s: { value: unknown }) => ({ value: s.value }) }
		)
		expect(Number.isNaN([...nanRows][0]!.value)).to.equal(true)
		await tick()
		expect(nanSignals).to.equal(1)

		const bigRows = new Set([{ id: 1, value: 1n }])
		const bigTable = syncFrom(bigRows) as unknown as {
			mergeFrom(src: unknown, m: Function, o: object): number
		}
		bigTable.mergeFrom(
			syncFrom([{ id: 1, value: 2n }]),
			(t: { id: number }, s: { id: number }) => t.id === s.id,
			{ whenMatched: (_t: unknown, s: { value: bigint }) => ({ value: s.value }) }
		)
		expect([...bigRows][0]!.value).to.equal(2n)
	})
})
