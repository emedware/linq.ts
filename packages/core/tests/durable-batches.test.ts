import { expect } from 'chai'
import { cacheSyncPushFingerprint, validateCacheSyncPushRequest } from '../src/cache-sync'
import {
	createDurableBatchEnvelope,
	createDurableBatchExecutor,
	DURABLE_BATCH_ENVELOPE_VERSION,
	type DurableBatchEnvelope,
	DurableBatchRegistry,
	type DurableBatchStorage,
	DurableOutcomeExpiredError,
} from '../src/durable-batches'

class MemStorage implements DurableBatchStorage {
	map = new Map<string, DurableBatchEnvelope>()
	failPrepare = false
	async prepare(e: DurableBatchEnvelope) {
		if (this.failPrepare) throw new Error('quota')
		if (this.map.has(e.requestId)) throw new Error('dup')
		this.map.set(e.requestId, structuredClone(e))
	}
	async get(id: string) {
		const v = this.map.get(id)
		return v ? structuredClone(v) : null
	}
	async list() {
		return [...this.map.values()].map((v) => structuredClone(v))
	}
	async transition(
		id: string,
		expect: { state?: DurableBatchEnvelope['state']; ownerGeneration?: number },
		patch: Partial<DurableBatchEnvelope>
	) {
		const cur = this.map.get(id)
		if (!cur) throw new Error('missing')
		if (expect.state && cur.state !== expect.state) throw new Error('state mismatch')
		if (expect.ownerGeneration !== undefined && cur.ownerGeneration !== expect.ownerGeneration)
			throw new Error('stale owner')
		for (const f of ['payloadJson', 'scope', 'meta', 'operationKind', 'version', 'preparedAt'])
			if (
				f in patch &&
				JSON.stringify((patch as Record<string, unknown>)[f]) !==
					JSON.stringify((cur as unknown as Record<string, unknown>)[f])
			)
				throw new Error(`transition cannot modify immutable field '${f}'.`)
		const next = { ...structuredClone(cur), ...patch, requestId: id, updatedAt: Date.now() }
		this.map.set(id, next)
		return structuredClone(next)
	}
	async acknowledge<T>(
		id: string,
		expect: { state?: DurableBatchEnvelope['state']; ownerGeneration?: number },
		apply: () => Promise<T> | T
	): Promise<T> {
		const cur = this.map.get(id)
		if (!cur) throw new Error('missing')
		if (expect.state && cur.state !== expect.state) throw new Error('state mismatch')
		if (expect.ownerGeneration !== undefined && cur.ownerGeneration !== expect.ownerGeneration)
			throw new Error('stale owner')
		const out = await apply()
		this.map.set(id, { ...structuredClone(cur), state: 'completed', updatedAt: Date.now() })
		return out
	}
	async cleanup(before: number) {
		let n = 0
		for (const [k, v] of this.map)
			if (v.state === 'completed' && v.updatedAt <= before) {
				this.map.delete(k)
				n++
			}
		return n
	}
	async remove(id: string) {
		this.map.delete(id)
	}
}
function op(
	storage: MemStorage,
	opts: { replaySafe?: boolean; failDispatch?: () => boolean; calls?: { n: number } } = {}
) {
	const registry = new DurableBatchRegistry()
	const calls = opts.calls ?? { n: 0 }
	registry.register({
		operationKind: 'send',
		replaySafe: opts.replaySafe ?? false,
		resolveAuth: () => ({ token: 'fresh-secret' }),
		dispatch: async (payload) => {
			calls.n++
			if (opts.failDispatch?.()) throw new Error('boom-lost-ack')
			return { ok: true, echo: payload }
		},
	})
	return createDurableBatchExecutor({ storage, registry, ownerGeneration: 7 })
}
const scope = { endpoint: 'https://api.example', storeId: 'app', pov: 'alice' }
describe('core/durable-batches executor (1.1-1.2)', () => {
	it('serializes, validates, rejects functions/cycles, never persists credentials', async () => {
		const env = createDurableBatchEnvelope({
			requestId: 'r1',
			operationKind: 'send',
			scope,
			payload: { a: 1 },
		})
		expect(env.version).to.equal(DURABLE_BATCH_ENVELOPE_VERSION)
		expect(env.payloadJson).to.equal('{"a":1}')
		expect(() =>
			createDurableBatchEnvelope({
				requestId: 'r',
				operationKind: 'k',
				scope,
				payload: { f: () => 1 },
			})
		).to.throw('serializable')
		const cyc: Record<string, unknown> = {}
		cyc.self = cyc
		expect(() =>
			createDurableBatchEnvelope({ requestId: 'r', operationKind: 'k', scope, payload: cyc })
		).to.throw('acyclic')
		const storage = new MemStorage()
		const ex = op(storage)
		const prepared = await ex.prepare({
			requestId: 'r2',
			operationKind: 'send',
			scope,
			payload: { x: 2 },
		})
		expect(prepared.state).to.equal('prepared')
		expect(JSON.stringify([...storage.map.values()])).to.not.contain('fresh-secret')
	})
	it('persistence failure prevents dispatch; execute flows prepared->possibly-sent->acknowledged->completed', async () => {
		const storage = new MemStorage()
		storage.failPrepare = true
		const calls = { n: 0 }
		const ex = op(storage, { calls })
		let threw = ''
		try {
			await ex.prepare({ requestId: 'r1', operationKind: 'send', scope, payload: {} })
		} catch (e) {
			threw = (e as Error).message
		}
		expect(threw).to.contain('quota')
		expect(calls.n).to.equal(0)
		storage.failPrepare = false
		await ex.prepare({ requestId: 'r2', operationKind: 'send', scope, payload: { v: 1 } })
		const seenStates: string[] = []
		const outcome = await ex.executeAndApply<{ ok: boolean; echo: unknown }>('r2', (res) => {
			expect(res.ok).to.equal(true)
		})
		expect(outcome.status).to.equal('completed')
		expect(storage.map.get('r2')?.state).to.equal('completed')
		expect(storage.map.get('r2')?.attempts).to.equal(1)
		seenStates.push(storage.map.get('r2')?.state as string)
		expect(seenStates).to.deep.equal(['completed'])
	})
	it('unknown outcome without replay parses as reconciliation-required; cancel never implies rollback', async () => {
		const storage = new MemStorage()
		const ex = op(storage, { replaySafe: false, failDispatch: () => true })
		await ex.prepare({ requestId: 'r1', operationKind: 'send', scope, payload: { v: 1 } })
		const out = await ex.execute('r1')
		expect(out.status).to.equal('reconciliation-required')
		expect(storage.map.get('r1')?.state).to.equal('reconciliation-required')
		const cancelled = await ex.cancel('r1')
		expect(cancelled.status).to.equal('cancelled')
		expect((cancelled as { note: string }).note).to.contain('NOT rolled back')
	})
	it('replaySafe failures stay possibly-sent and recover() replays exact bytes once', async () => {
		const storage = new MemStorage()
		let fail = true
		const calls = { n: 0 }
		const ex = op(storage, { replaySafe: true, failDispatch: () => fail, calls })
		await ex.prepare({ requestId: 'r1', operationKind: 'send', scope, payload: { v: 9 } })
		const first = await ex.execute('r1')
		expect(first.status).to.equal('reconciliation-required')
		expect(storage.map.get('r1')?.state).to.equal('possibly-sent')
		fail = false
		const recovered = await ex.recover()
		expect(recovered.length).to.equal(1)
		expect(recovered[0]?.status).to.equal('acknowledged')
		const applied = await ex.acknowledge('r1', () => undefined)
		expect(applied.state).to.equal('completed')
		expect(calls.n).to.equal(2)
	})
	it('unsupported envelope version is retained as reconciliation-required without sending', async () => {
		const storage = new MemStorage()
		const ex = op(storage)
		const env = createDurableBatchEnvelope({
			requestId: 'old',
			operationKind: 'send',
			scope,
			payload: {},
		})
		storage.map.set('old', { ...env, version: 999 })
		const out = await ex.recover()
		expect(out[0]?.status).to.equal('reconciliation-required')
		expect(storage.map.get('old')?.state).to.equal('reconciliation-required')
		expect(storage.map.get('old')?.payloadJson).to.equal(env.payloadJson)
	})
	it('cache-sync replay fields validate and fingerprint is canonical', () => {
		expect(() =>
			validateCacheSyncPushRequest({
				storeId: 'app',
				referenceCursor: null,
				changes: [],
				batchRequestId: 'br-1',
			})
		).to.throw('replayEpoch')
		expect(() =>
			validateCacheSyncPushRequest({
				storeId: 'app',
				referenceCursor: null,
				changes: [],
				batchRequestId: 'br-1',
				replayEpoch: 2,
				replayToken: 'rpe-2',
			})
		).to.not.throw()
		expect(() =>
			validateCacheSyncPushRequest({ storeId: 'app', referenceCursor: null, changes: [] })
		).to.not.throw()
		const a = cacheSyncPushFingerprint({
			storeId: 'app',
			referenceCursor: null,
			changes: [{ table: 't', key: 1, op: 'insert', row: { b: 2, a: 1 } }],
		})
		const b = cacheSyncPushFingerprint({
			storeId: 'app',
			referenceCursor: null,
			changes: [{ row: { a: 1, b: 2 }, op: 'insert', key: 1, table: 't' }],
		})
		expect(a).to.equal(b)
		expect(a).to.not.equal(
			cacheSyncPushFingerprint({
				storeId: 'app',
				referenceCursor: null,
				changes: [{ table: 't', key: 2, op: 'insert', row: { b: 2, a: 1 } }],
			})
		)
	})
})

describe('core/durable-batches review regressions (F2/F7/F12)', () => {
	it('F2: non-replaySafe + queryOutcome=null never resends on recover()', async () => {
		const storage = new MemStorage()
		let dispatched = 0
		const registry = new DurableBatchRegistry()
		registry.register({
			operationKind: 'send',
			replaySafe: false,
			resolveAuth: () => 'tok',
			queryOutcome: async () => null,
			dispatch: async () => {
				dispatched++
				throw new Error('lost')
			},
		})
		const ex = createDurableBatchExecutor({ storage, registry })
		await ex.prepare({ requestId: 'q1', operationKind: 'send', scope, payload: { v: 1 } })
		const first = await ex.execute('q1')
		expect(first.status).to.equal('reconciliation-required')
		// Outcome-only recovery (2.1 supersedes the old terminal marking):
		// queryOutcome null retains possibly-sent for later lookup.
		expect(storage.map.get('q1')?.state).to.equal('possibly-sent')
		const before = dispatched
		const recovered = await ex.recover()
		expect(recovered[0]?.status).to.equal('reconciliation-required')
		expect(storage.map.get('q1')?.state).to.equal('possibly-sent')
		expect(dispatched).to.equal(before) // no blind resend
	})
	it('2.1 outcome-only: temporary lookup failure retains the record; later verified result acks without a second dispatch', async () => {
		const storage = new MemStorage()
		let dispatched = 0
		let lookupMode: 'fail' | 'ok' = 'fail'
		const registry = new DurableBatchRegistry()
		registry.register({
			operationKind: 'send',
			replaySafe: false,
			resolveAuth: () => 'tok',
			queryOutcome: async () => {
				if (lookupMode === 'fail') throw new Error('outcome service temporarily unavailable')
				return { ok: 1 }
			},
			dispatch: async () => {
				dispatched++
				throw new Error('lost acknowledgement')
			},
		})
		const ex = createDurableBatchExecutor({ storage, registry })
		await ex.prepare({ requestId: 'o1', operationKind: 'send', scope, payload: { v: 1 } })
		const first = await ex.execute('o1')
		expect(first.status).to.equal('reconciliation-required')
		expect(storage.map.get('o1')?.state).to.equal('possibly-sent')
		// Recovery while lookup still fails: retained, no resend.
		const duringOutage = await ex.recover()
		expect(duringOutage[0]?.status).to.equal('reconciliation-required')
		expect(storage.map.get('o1')?.state).to.equal('possibly-sent')
		expect(dispatched).to.equal(1)
		// Lookup becomes available: verified result acknowledges WITHOUT dispatch.
		lookupMode = 'ok'
		const recovered = await ex.recover()
		expect(recovered[0]?.status).to.equal('acknowledged')
		expect(dispatched).to.equal(1)
		const done = await ex.executeAndApply('o1', () => undefined)
		expect(done.status).to.equal('completed')
		expect(storage.map.get('o1')?.state).to.equal('completed')
	})
	it('2.1 terminal expiry from queryOutcome marks reconciliation-required and retains the journal', async () => {
		const storage = new MemStorage()
		const registry = new DurableBatchRegistry()
		registry.register({
			operationKind: 'send',
			replaySafe: false,
			resolveAuth: () => 'tok',
			queryOutcome: async () => {
				throw new DurableOutcomeExpiredError('receipt expired; explicit reconciliation required.')
			},
			dispatch: async () => {
				throw new Error('lost')
			},
		})
		const ex = createDurableBatchExecutor({ storage, registry })
		await ex.prepare({ requestId: 'o2', operationKind: 'send', scope, payload: {} })
		await ex.execute('o2')
		const recovered = await ex.recover()
		expect(recovered[0]?.status).to.equal('reconciliation-required')
		expect(storage.map.get('o2')?.state).to.equal('reconciliation-required')
		expect(storage.map.get('o2')?.payloadJson).to.equal('{}')
	})
	it('F2b: possibly-sent unsafe without queryOutcome is reconciled by recover(), dispatch once only', async () => {
		const storage = new MemStorage()
		let dispatched = 0
		const registry = new DurableBatchRegistry()
		registry.register({
			operationKind: 'send',
			replaySafe: false,
			resolveAuth: () => 'tok',
			dispatch: async () => {
				dispatched++
				throw new Error('lost')
			},
		})
		const ex = createDurableBatchExecutor({ storage, registry })
		await ex.prepare({ requestId: 'q2', operationKind: 'send', scope, payload: {} })
		await ex.execute('q2')
		expect(dispatched).to.equal(1)
		const recovered = await ex.recover()
		expect(recovered[0]?.status).to.equal('reconciliation-required')
		expect(dispatched).to.equal(1)
	})
	it('F7: takeover bumps ownerGeneration; stale owner ack fails', async () => {
		const storage = new MemStorage()
		const registry = new DurableBatchRegistry()
		registry.register({
			operationKind: 'send',
			replaySafe: true,
			resolveAuth: () => 't',
			dispatch: async () => ({ ok: 1 }),
		})
		const exA = createDurableBatchExecutor({ storage, registry, ownerGeneration: 1 })
		const exB = createDurableBatchExecutor({ storage, registry, ownerGeneration: 5 })
		await exA.prepare({ requestId: 't1', operationKind: 'send', scope, payload: {} })
		const ack = await exA.execute('t1')
		expect(ack.status).to.equal('acknowledged')
		const taken = await exB.takeover('t1')
		expect(taken.ownerGeneration).to.be.greaterThan(1)
		let msg = ''
		try {
			await exA.acknowledge('t1', () => undefined, ack.envelope.ownerGeneration)
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('owner')
		const done = await exB.acknowledge('t1', () => undefined)
		expect(done.state).to.equal('completed')
	})
	it('F12: validate rejects unknown state/version; transition cannot mutate immutable fields', async () => {
		const { validateDurableBatchEnvelope } = await import('../src/durable-batches')
		const env = createDurableBatchEnvelope({
			requestId: 'v1',
			operationKind: 'send',
			scope,
			payload: { a: 1 },
		})
		expect(() => validateDurableBatchEnvelope({ ...env, state: 'bogus' })).to.throw('unknown state')
		expect(() => validateDurableBatchEnvelope({ ...env, version: 0 })).to.throw('positive integer')
		const storage = new MemStorage()
		await storage.prepare(env)
		let msg = ''
		try {
			await (
				storage as never as { transition: (id: string, e: object, p: object) => Promise<unknown> }
			).transition('v1', {}, { payloadJson: '"hacked"' })
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('immutable')
		expect(storage.map.get('v1')?.payloadJson).to.equal(env.payloadJson)
	})
})
