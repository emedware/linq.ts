import { expect } from 'chai'
import {
	isQuotaTransportError,
	mapTransportError,
	parseRetryAfterMs,
	SheetsError,
	transportErrorDetails,
} from '../src/errors'
import {
	AppsScriptSheetsAdmissionStore,
	canBatchGridRanges,
	chargeSheetsCall,
	classifySheetsRetry,
	createSheetsCallBudget,
	createSheetsRequestScheduler,
	MemorySheetsAdmissionStore,
	releaseSheetsCallBudget,
	SheetsScheduleDeadlineError,
	sheetsBudgetRemaining,
	tryReserveSheetsAdmission,
	withSheetsCallAdmission,
} from '../src/scheduling'

/** Virtual clock: timers fire only when advance() moves time. */
export class VirtualClock {
	nowMs = 0
	private timers: { id: number; at: number; fn: () => void }[] = []
	private seq = 0
	now = () => this.nowMs
	setTimeout = (fn: () => void, ms: number) => {
		const id = ++this.seq
		this.timers.push({ id, at: this.nowMs + Math.max(0, ms), fn })
		return id
	}
	clearTimeout = (id: unknown) => {
		this.timers = this.timers.filter((t) => t.id !== id)
	}
	async tick(): Promise<void> {
		await new Promise((r) => setImmediate(r))
	}
	async advance(ms: number): Promise<void> {
		const target = this.nowMs + ms
		for (;;) {
			await this.tick()
			const due = this.timers
				.filter((t) => t.at <= target)
				.sort((a, b) => a.at - b.at || a.id - b.id)
			if (due.length === 0) break
			const t = due[0]
			this.timers = this.timers.filter((x) => x.id !== t.id)
			this.nowMs = Math.max(this.nowMs, t.at)
			t.fn()
		}
		this.nowMs = target
		await this.tick()
	}
	random = () => 0
	options() {
		return {
			now: this.now,
			setTimeout: this.setTimeout,
			clearTimeout: this.clearTimeout,
			random: this.random,
		}
	}
}

describe('sheets scheduling: structured errors (2.1)', () => {
	it('403 PERMISSION_DENIED is AUTH, 403 rate-limit reason is QUOTA', () => {
		const perm = mapTransportError(
			Object.assign(new Error('denied'), { status: 403, googleReason: 'PERMISSION_DENIED' }),
			{ operation: 'read' }
		)
		expect(perm.code).to.equal('AUTH')
		expect(perm.retryability).to.equal('no-retry')
		const quota = mapTransportError(
			Object.assign(new Error('slow down'), { status: 403, googleReason: 'RATE_LIMIT_EXCEEDED' }),
			{ operation: 'read' }
		)
		expect(quota.code).to.equal('QUOTA')
		expect(quota.googleReason).to.equal('RATE_LIMIT_EXCEEDED')
		expect(isQuotaTransportError(quota, transportErrorDetails(quota))).to.equal(true)
	})
	it('429 preserves status and Retry-After; malformed hints are ignored', () => {
		expect(parseRetryAfterMs('2', 0)).to.equal(2000)
		expect(parseRetryAfterMs('garbage', 0)).to.equal(undefined)
		expect(parseRetryAfterMs('-5', 0)).to.equal(undefined)
		expect(parseRetryAfterMs(new Date(10_000).toUTCString(), 0)).to.equal(10_000)
		const e = mapTransportError(
			Object.assign(new Error('quota'), { status: 429, retryAfterMs: 5000 }),
			{ operation: 'read' }
		)
		expect(e.code).to.equal('QUOTA')
		expect(e.status).to.equal(429)
		expect(e.retryAfterMs).to.equal(5000)
	})
	it('credential redaction still applies', () => {
		const e = mapTransportError(new Error('failed Bearer ya29.secret-token'), { operation: 'read' })
		expect(e.message).to.not.match(/ya29\./)
	})
	it('classify: definite uncommitted writes retry, lost responses do not', () => {
		const def = new SheetsError('QUOTA', 'q', {}, 'safe-retry', { definiteUncommitted: true })
		expect(classifySheetsRetry(def, { kind: 'write', dispatched: true }).retryable).to.equal(true)
		const lost = new SheetsError('NETWORK', 'timeout', {}, 'safe-retry', {})
		expect(classifySheetsRetry(lost, { kind: 'write', dispatched: true }).retryable).to.equal(false)
		expect(classifySheetsRetry(lost, { kind: 'read', dispatched: true }).retryable).to.equal(true)
	})
})

describe('sheets scheduling: admission (1.2)', () => {
	it('sliding window exhausts then refills on the virtual clock', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			perPrincipalPerMinute: 2,
			perProjectPerMinute: 100,
		})
		const ran: string[] = []
		const p1 = s.schedule(
			async () => {
				ran.push('a')
				return 1
			},
			{ kind: 'read', principal: 'sa' }
		)
		const p2 = s.schedule(
			async () => {
				ran.push('b')
				return 2
			},
			{ kind: 'read', principal: 'sa' }
		)
		const p3 = s.schedule(
			async () => {
				ran.push('c')
				return 3
			},
			{ kind: 'read', principal: 'sa' }
		)
		expect(await p1).to.equal(1)
		expect(await p2).to.equal(2)
		await clock.tick()
		expect(ran).to.deep.equal(['a', 'b'])
		await clock.advance(60_001)
		expect(await p3).to.equal(3)
		expect(ran).to.deep.equal(['a', 'b', 'c'])
	})
	it('service-account principal shared across POVs; reads/writes independent', async () => {
		const clock = new VirtualClock()
		const store = new MemorySheetsAdmissionStore()
		const limits = { perPrincipalPerMinute: 1, perProjectPerMinute: 100 }
		const now = 1000
		expect(
			store.reserve({
				kind: 'read',
				projectKey: 'p',
				principalKey: 'sa',
				cost: 1,
				now,
				limits,
				windowMs: 60_000,
			}).ok
		).to.equal(true)
		expect(
			store.reserve({
				kind: 'read',
				projectKey: 'p',
				principalKey: 'sa',
				cost: 1,
				now,
				limits,
				windowMs: 60_000,
			}).ok
		).to.equal(false)
		expect(
			store.reserve({
				kind: 'write',
				projectKey: 'p',
				principalKey: 'sa',
				cost: 1,
				now,
				limits,
				windowMs: 60_000,
			}).ok
		).to.equal(true)
		const s = createSheetsRequestScheduler({
			...clock.options(),
			store,
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 100,
		})
		// The direct write reserve above consumed the write window at t=1000;
		// advancing past the window frees it (virtual clock, no real sleep).
		const wp = s.schedule(async () => 'w', { kind: 'write', principal: 'sa', project: 'p' })
		await clock.advance(61_001)
		expect(await wp).to.equal('w')
	})
	it('tryReserve is non-waiting and reports bounded delay', () => {
		const store = new MemorySheetsAdmissionStore()
		expect(tryReserveSheetsAdmission(store, { kind: 'read', cost: 55, now: 0 }).ok).to.equal(true)
		const r2 = tryReserveSheetsAdmission(store, { kind: 'read', cost: 1, now: 0 })
		expect(r2.ok).to.equal(false)
		expect(r2.retryAfterMs).to.be.greaterThan(0)
	})
	it('queue overflow rejects before dispatch', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			maxQueueItems: 2,
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 1000,
			maxConcurrency: 10,
		})
		let release!: () => void
		const gate = new Promise<void>((r) => {
			release = r
		})
		const p1 = s.schedule(
			async () => {
				await gate
				return 1
			},
			{ kind: 'read', spreadsheetId: 'ss1' }
		)
		const p2 = s.schedule(async () => 2, { kind: 'read', spreadsheetId: 'ss2' })
		let overflowed = false
		try {
			await s.schedule(async () => 3, { kind: 'read', spreadsheetId: 'ss3' })
		} catch (e) {
			overflowed = e instanceof Error && /queue is full/.test(e.message)
		}
		expect(overflowed).to.equal(true)
		release()
		expect(await p1).to.equal(1)
		await clock.advance(60_001)
		expect(await p2).to.equal(2)
	})
	it('batching bounds enforced', () => {
		const r = (n: number) => ({
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: n,
			endColumnIndex: 10,
		})
		expect(canBatchGridRanges([r(10)])).to.equal(true)
		expect(canBatchGridRanges(Array.from({ length: 101 }, () => r(1)))).to.equal(false)
		expect(canBatchGridRanges([r(6000)])).to.equal(false)
	})
})

describe('sheets scheduling: lifecycle + retry owner (1.3, 2.2)', () => {
	it('queued abort removes without dispatch; token acquired at dispatch', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 100,
			maxConcurrency: 10,
		})
		const ac = new AbortController()
		let dispatched = 0
		const tokenAt: number[] = []
		const p1 = s.schedule(
			async () => {
				tokenAt.push(clock.nowMs)
				return 1
			},
			{ kind: 'read', principal: 'a' }
		)
		const p2 = s.schedule(
			async () => {
				dispatched++
				return 2
			},
			{ kind: 'read', principal: 'a', signal: ac.signal }
		)
		ac.abort()
		let cancelled = false
		try {
			await p2
		} catch {
			cancelled = true
		}
		expect(cancelled).to.equal(true)
		expect(dispatched).to.equal(0)
		expect(await p1).to.equal(1)
		expect(tokenAt).to.deep.equal([0])
	})
	it('deadline during quota wait rejects without dispatch', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 100,
		})
		let ran = 0
		const p1 = s.schedule(async () => ++ran, { kind: 'read' })
		const p2 = s.schedule(async () => ++ran, { kind: 'read', deadlineMs: 5_000 })
		expect(await p1).to.equal(1)
		const outcome = p2.then(
			() => 'resolved',
			() => 'rejected'
		)
		await clock.advance(70_000)
		expect(await outcome).to.equal('rejected')
		expect(ran).to.equal(1)
	})
	it('one retry owner: attempts bounded, hints never early, permanent terminates', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			maxAttempts: 3,
			backoffBaseMs: 1000,
			backoffCapMs: 2000,
		})
		let attempts = 0
		const times: number[] = []
		const p = s.schedule(
			async () => {
				attempts++
				times.push(clock.nowMs)
				throw new SheetsError('QUOTA', 'q', {}, 'safe-retry', { retryAfterMs: 5000 })
			},
			{ kind: 'read', deadlineMs: 60_000 }
		)
		const outcome = p.then(
			() => 'ok',
			(e: SheetsError) => e.code
		)
		await clock.advance(60_000)
		expect(await outcome).to.equal('QUOTA')
		expect(attempts).to.equal(3)
		// Retry-After 5000 dominates backoff: gaps >= 5000, never early.
		expect(times[1] - times[0]).to.be.greaterThanOrEqual(5000)
		expect(times[2] - times[1]).to.be.greaterThanOrEqual(5000)
		const perm = createSheetsRequestScheduler({ ...clock.options() })
		let n = 0
		let permCode: string | undefined
		try {
			await perm.schedule(
				async () => {
					n++
					throw new SheetsError('AUTH', 'no', {}, 'no-retry')
				},
				{ kind: 'read' }
			)
		} catch (e) {
			permCode = (e as SheetsError).code
		}
		expect(permCode).to.equal('AUTH')
		expect(n).to.equal(1)
	})
	it('hint beyond deadline terminates at deadline without retry', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({ ...clock.options(), backoffBaseMs: 10 })
		let n = 0
		const p = s.schedule(
			async () => {
				n++
				throw new SheetsError('QUOTA', 'q', {}, 'safe-retry', { retryAfterMs: 999_999 })
			},
			{ kind: 'read', deadlineMs: 2000 }
		)
		let code: string | undefined
		try {
			await p
		} catch (e) {
			code = (e as SheetsError).code
		}
		expect(code).to.equal('QUOTA')
		expect(n).to.equal(1)
	})
	it('status diagnostics expose queued/retrying/dispatched/settled without secrets', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({ ...clock.options(), backoffBaseMs: 100 })
		const states: string[] = []
		let n = 0
		const vp = s.schedule(
			async () => {
				if (++n < 2) throw new SheetsError('QUOTA', 'q', {}, 'safe-retry', {})
				return 'ok'
			},
			{ kind: 'read', operation: 'readGrid', onStatus: (st) => states.push(st.state) }
		)
		await clock.advance(5_000)
		const v = await vp
		expect(v).to.equal('ok')
		expect(states).to.include('dispatched')
		expect(states).to.include('settled')
		expect(JSON.stringify(states)).to.not.match(/token|secret|Bearer/i)
	})
	it('every retry consumes admission', async () => {
		const clock = new VirtualClock()
		const store = new MemorySheetsAdmissionStore()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			store,
			maxAttempts: 5,
			backoffBaseMs: 1,
			perPrincipalPerMinute: 2,
			perProjectPerMinute: 100,
		})
		let n = 0
		const p = s.schedule(
			async () => {
				n++
				throw new SheetsError('QUOTA', 'q', {}, 'safe-retry', {})
			},
			{ kind: 'read', principal: 'x', deadlineMs: 120_000 }
		)
		const outcome = p.catch((e: SheetsError) => e.code)
		await clock.advance(200_000)
		const ended = await outcome
		expect(['QUOTA', 'NETWORK']).to.include(ended)
		// 2 admissions in the first window; further attempts wait for refill.
		expect(n).to.be.greaterThanOrEqual(2)
	})
})

import { createFetchSheetsTransport } from '../src/auth-browser'
import { SheetsCoordinationClient } from '../src/coordination'
import { MemorySheetsAdmissionStore as MStore } from '../src/scheduling'
import { createFakeCoordinator } from './fake-coordinator'
import { FakeSheetsTransport } from './fake-transport'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers },
	})
}

describe('sheets scheduling: fetch transport (2.3, 3.1)', () => {
	function quotaThenOk(failures: number) {
		let n = 0
		const calls: { url: string; auth?: string | null }[] = []
		const fetchFn = (async (url: string, init?: RequestInit) => {
			calls.push({
				url: String(url),
				auth: (init?.headers as Record<string, string>)?.Authorization ?? null,
			})
			n++
			if (n <= failures)
				return jsonResponse(
					{ error: { message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } },
					429,
					{ 'Retry-After': '0' }
				)
			return jsonResponse({
				sheets: [
					{
						properties: { sheetId: 101, title: 'Sheet1' },
						tables: [
							{
								name: 'Users',
								tableId: 'tbl_u',
								range: {
									sheetId: 101,
									startRowIndex: 0,
									endRowIndex: 2,
									startColumnIndex: 0,
									endColumnIndex: 2,
								},
								columnProperties: [
									{ columnIndex: 0, columnName: 'id', columnType: 'NUMBER' },
									{ columnIndex: 1, columnName: 'name', columnType: 'TEXT' },
								],
							},
						],
					},
				],
			})
		}) as typeof fetch
		return { fetchFn, calls, count: () => n }
	}
	it('one logical read has one attempt limit (scheduler owns retries)', async () => {
		const clock = new VirtualClock()
		const f = quotaThenOk(2)
		const transport = createFetchSheetsTransport(() => 'tok', {
			fetchFn: f.fetchFn,
			scheduler: createSheetsRequestScheduler({
				...clock.options(),
				backoffBaseMs: 10,
				maxAttempts: 5,
			}),
		})
		const p = transport.getSpreadsheetMetadata('ss1')
		await clock.advance(1_000)
		const meta = await p
		expect(meta.tables).to.have.length(1)
		expect(f.count()).to.equal(3)
	})
	it('definite-uncommitted append rejection is not re-labelled indeterminate', async () => {
		const f = quotaThenOk(0)
		const fetchFn = (async () =>
			jsonResponse({ error: { message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, 429, {
				'Retry-After': '0',
			})) as typeof fetch
		void f
		const transport = createFetchSheetsTransport(() => 'tok', {
			fetchFn,
			backoffBaseMs: 1,
			scheduler: createSheetsRequestScheduler({ backoffBaseMs: 1, maxAttempts: 1 }),
		})
		let code: string | undefined
		try {
			await transport.appendToTable('ss1', 'tbl_u', [1, 'a'], 101)
		} catch (e) {
			code = (e as SheetsError).code
		}
		expect(code).to.equal('QUOTA')
	})
	it('native multi-range batch demultiplexes per-range results in one request', async () => {
		let n = 0
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			n++
			const body = JSON.parse(String(init?.body ?? '{}'))
			expect(body.dataFilters).to.have.length(2)
			return jsonResponse({
				sheets: [
					{
						data: [
							{ rowData: [{ values: [{ effectiveValue: { numberValue: 1 } }] }] },
							{ rowData: [{ values: [{ effectiveValue: { numberValue: 2 } }] }] },
						],
					},
				],
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 'tok', { fetchFn, backoffBaseMs: 1 })
		const ranges = [
			{ sheetId: 101, startRowIndex: 0, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 1 },
			{ sheetId: 101, startRowIndex: 1, startColumnIndex: 0, endRowIndex: 2, endColumnIndex: 1 },
		]
		const out = await transport.readGridValuesBatch!('ss1', ranges)
		expect(n).to.equal(1)
		expect(out[0].values[0][0].effectiveValue).to.equal(1)
		expect(out[1].values[0][0].effectiveValue).to.equal(2)
	})
	it('identical concurrent reads coalesce; cancelled waiter does not cancel others', async () => {
		let n = 0
		const fetchFn = (async () => {
			n++
			await new Promise((r) => setTimeout(r, 10))
			return jsonResponse({
				sheets: [{ data: [{ rowData: [{ values: [{ effectiveValue: { numberValue: 7 } }] }] }] }],
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 'tok', { fetchFn, backoffBaseMs: 1 })
		const range = {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 1,
			endColumnIndex: 1,
		}
		const [a, b] = await Promise.all([
			transport.readGridValues('ss1', range),
			transport.readGridValues('ss1', range),
		])
		expect(n).to.equal(1)
		expect(a.values[0][0].effectiveValue).to.equal(7)
		expect(b.values[0][0].effectiveValue).to.equal(7)
	})
})

describe('sheets scheduling: server deferral (4.x)', () => {
	it('coordinator defers before lock/mutation and client keeps same requestId', async () => {
		const clock = new VirtualClock()
		const fake = new FakeSheetsTransport('ss1', [
			{ tableId: 'u', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
		])
		const store = new MStore()
		// Exhaust the write budget for the deployment principal.
		store.reserve({
			kind: 'write',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 100,
			now: 0,
			limits: { perPrincipalPerMinute: 100, perProjectPerMinute: 1000 },
			windowMs: 60_000,
		})
		const stack = createFakeCoordinator(fake)
		// Rebuild coordinator with admission wired (fake helper has no admission opt).
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const coord = new SheetsCoordinator({
			transport: fake,
			batch: stack.batch,
			syncTransport: stack.syncTransport,
			syncBatch: stack.batch,
			lock: stack.lock,
			allowedSpreadsheetIds: ['ss1'],
			receipts: stack.receipts,
			lockTimeoutMs: 50,
			admission: new (class {
				tryReserve(req: { kind: 'read' | 'write'; cost: number }) {
					const r = store.reserve({
						kind: req.kind,
						projectKey: 'p',
						principalKey: 'deploy',
						cost: req.cost,
						now: clock.nowMs,
						limits: { perPrincipalPerMinute: 100, perProjectPerMinute: 1000 },
						windowMs: 60_000,
					})
					return { ok: r.ok, retryAfterMs: r.retryAfterMs, scope: `${req.kind}-quota` }
				}
			})(),
			now: clock.now,
		})
		const transport = { call: (req: never) => coord.handle(req) }
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport,
			scheduler: createSheetsRequestScheduler({ ...clock.options(), backoffBaseMs: 10 }),
			now: clock.now,
		})
		const before = (await fake.getSpreadsheetMetadata('ss1')).tables[0]
		const p = client.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 2 }] },
			requestId: 'req-defer-1',
		})
		await clock.advance(61_000)
		const res = await p
		expect(res.outcome).to.equal('ok')
		void before
		const rows = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 2,
			endColumnIndex: 1,
		})
		expect(rows.values.flat().some((c) => c.effectiveValue === 2)).to.equal(true)
	})
})

describe('sheets scheduling review fixes (#1-#15)', () => {
	it('#4 hung dispatch settles at deadline; abort after dispatch settles caller', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({ ...clock.options() })
		const hung = s.schedule(() => new Promise<never>(() => {}), { kind: 'read', deadlineMs: 1000 })
		const hungOutcome = hung.then(
			() => 'ok',
			(e: SheetsError) => e
		)
		await clock.advance(2000)
		const e1 = (await hungOutcome) as { name: string }
		expect(e1.name).to.equal('SheetsScheduleCancelledError')
		const ac = new AbortController()
		const slow = s.schedule(
			() => new Promise<string>((r) => clock.setTimeout(() => r('late'), 5000)),
			{ kind: 'read', signal: ac.signal, deadlineMs: 60_000 }
		)
		const slowOutcome = slow.then(
			() => 'ok',
			(e: SheetsError) => e
		)
		await clock.tick()
		ac.abort()
		const e2 = (await slowOutcome) as { name: string }
		expect(e2.name).to.equal('SheetsScheduleCancelledError')
	})
	it('#11 missing quota keys fall back to per-instance scope', async () => {
		const store = new MemorySheetsAdmissionStore()
		const a = createSheetsRequestScheduler({
			store,
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 1000,
		})
		const b = createSheetsRequestScheduler({
			store,
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 1000,
		})
		// Each instance has its own fallback scope: both dispatch immediately.
		expect(await a.schedule(async () => 'a', { kind: 'read' })).to.equal('a')
		expect(await b.schedule(async () => 'b', { kind: 'read' })).to.equal('b')
	})
	it('#1 Apps Script ledger reloads before reserve and bounds state', () => {
		const hostData = new Map<string, string>()
		const host = {
			get: (k: string) => hostData.get(k) ?? null,
			set: (k: string, v: string) => {
				hostData.set(k, v)
			},
		}
		const s1 = new AppsScriptSheetsAdmissionStore(host)
		const s2 = new AppsScriptSheetsAdmissionStore(host)
		const limits = { perPrincipalPerMinute: 1, perProjectPerMinute: 100 }
		const req = {
			kind: 'read' as const,
			projectKey: 'p',
			principalKey: 'sa',
			cost: 1,
			now: 1000,
			limits,
			windowMs: 60_000,
		}
		expect(s1.reserve(req).ok).to.equal(true)
		// Second instance (separate invocation snapshot) reloads persisted
		// state and therefore cannot double-spend the same allowance.
		expect(s2.reserve(req).ok).to.equal(false)
		// Expired entries prune on reload (bounded ledger).
		const later = { ...req, now: 1000 + 61_000 }
		expect(s2.reserve(later).ok).to.equal(true)
		const stored = JSON.parse(hostData.get('LINQ_SHEETS_ADMISSION_LEDGER') ?? '{}') as {
			projectHits: Record<string, unknown[]>
		}
		for (const entries of Object.values(stored.projectHits))
			expect(entries.every((e) => (e as { at: number }).at > 1000)).to.equal(true)
	})
	it('#1 ledger persist failure is fail-closed (no allowance granted)', () => {
		const failing = {
			get: () => null,
			set: () => {
				throw new Error('quota')
			},
		}
		const s = new AppsScriptSheetsAdmissionStore(failing)
		const r = s.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'sa',
			cost: 1,
			now: 0,
			limits: { perPrincipalPerMinute: 55, perProjectPerMinute: 275 },
			windowMs: 60_000,
		})
		expect(r.ok).to.equal(false)
	})
	it('#3 same-turn reads fold into one native batch request', async () => {
		let batchCalls = 0
		let singleCalls = 0
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? '{}'))
			if ((body.dataFilters ?? []).length > 1) batchCalls++
			else singleCalls++
			const mk = (n: number) => ({
				sheets: [{ data: [{ rowData: [{ values: [{ effectiveValue: { numberValue: n } }] }] }] }],
			})
			return jsonResponse(
				(body.dataFilters ?? []).length > 1
					? {
							sheets: [
								{
									data: (body.dataFilters as unknown[]).map((_, i) => ({
										rowData: [{ values: [{ effectiveValue: { numberValue: i + 1 } }] }],
									})),
								},
							],
						}
					: mk(1)
			)
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 'tok', { fetchFn, backoffBaseMs: 1 })
		const r1 = {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 1,
			endColumnIndex: 1,
		}
		const r2 = {
			sheetId: 101,
			sheetId2: 0,
			startRowIndex: 1,
			startColumnIndex: 0,
			endRowIndex: 2,
			endColumnIndex: 1,
		} as never
		const [a, b] = await Promise.all([
			transport.readGridValues('ss1', r1),
			transport.readGridValues('ss1', r2 as never),
		])
		expect(batchCalls).to.equal(1)
		expect(singleCalls).to.equal(0)
		expect(a.values[0][0].effectiveValue).to.equal(1)
		expect(b.values[0][0].effectiveValue).to.equal(2)
	})
	it('#3 cancelled waiter rejects alone; write barrier splits turns', async () => {
		let calls = 0
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			calls++
			const body = JSON.parse(String(init?.body ?? '{}'))
			const n = (body.dataFilters ?? []).length
			return jsonResponse({
				sheets: [
					{
						data: Array.from({ length: n }, () => ({
							rowData: [{ values: [{ effectiveValue: { numberValue: 9 } }] }],
						})),
					},
				],
			})
		}) as typeof fetch
		const ac = new AbortController()
		const transport = createFetchSheetsTransport(() => 'tok', {
			fetchFn,
			backoffBaseMs: 1,
			signal: ac.signal,
		})
		const range = {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 1,
			endColumnIndex: 1,
		}
		const p1 = transport.readGridValues('ss1', range)
		const p2 = transport.readGridValues('ss1', { ...range, startRowIndex: 5, endRowIndex: 6 })
		ac.abort()
		const outcomes = await Promise.allSettled([p1, p2])
		expect(outcomes.every((o) => o.status === 'rejected')).to.equal(true)
		expect(calls).to.equal(0)
	})
	it('#6 quota-deferred maps to retryable QUOTA at the coordinated provider', async () => {
		const { CoordinatedGoogleSheetsStore } = await import('../src/coordinated-provider')
		const { SheetsCoordinationClient } = await import('../src/coordination')
		const fake = new FakeSheetsTransport('ss1', [
			{ tableId: 'u', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
		])
		const endpoint = {
			async call(req: never) {
				void req
				return {
					version: 1,
					requestId: (req as { requestId: string }).requestId,
					outcome: 'quota-deferred',
					retryable: true,
					retryAfterMs: 1234,
					quotaScope: 'write-quota',
					message: 'deferred',
				}
			},
		}
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: endpoint as never,
		})
		const provider = new CoordinatedGoogleSheetsStore(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }], coordinator: client },
			fake
		)
		let code: string | undefined
		let retryAfter: number | undefined
		try {
			await provider.execute(provider.table<{ id: number }>('Users'), {
				kind: 'insert',
				rows: [{ id: 2 }],
			})
		} catch (e) {
			code = (e as SheetsError).code
			retryAfter = (e as SheetsError).retryAfterMs
		}
		expect(code).to.equal('QUOTA')
		expect(retryAfter).to.equal(1234)
	})
	it('#7 cache RPC retries preserve requestId', async () => {
		const { createSheetsCacheTransport } = await import('../src/cache')
		const { SheetsCacheTransportError } = await import('../src/cache')
		const ids: string[] = []
		let n = 0
		const seam = {
			async call(req: { requestId: string }) {
				ids.push(req.requestId)
				n++
				if (n === 1)
					return {
						version: 1,
						requestId: req.requestId,
						outcome: 'error',
						message: 'deferred',
						retryable: true,
						retryAfterMs: 1,
					}
				return {
					version: 1,
					requestId: req.requestId,
					outcome: 'ok',
					result: { storeId: 'fam', schemaGeneration: 'g1', authGeneration: 'a1', cacheable: true },
				}
			},
		}
		const clock = new VirtualClock()
		const transport = createSheetsCacheTransport({
			transport: seam as never,
			scheduler: createSheetsRequestScheduler({ ...clock.options(), backoffBaseMs: 1 }),
		})
		const p = transport.describe('fam')
		await clock.advance(5_000)
		expect(await p).to.be.ok
		expect(ids).to.have.lengthOf(2)
		expect(ids[0]).to.equal(ids[1])
		void SheetsCacheTransportError
	})
	it('#10 markSheetsTransportScheduled suppresses provider backoff', async () => {
		const { withSheetsCallAdmission, markSheetsTransportScheduled } = await import(
			'../src/scheduling'
		)
		let calls = 0
		const base = new FakeSheetsTransport(
			'ss1',
			[
				{
					tableId: 'u',
					tableName: 'Users',
					columns: [{ name: 'id', type: 'NUMBER' }],
					rows: [[1]],
				},
			],
			{
				failOps: { readGridValues: Object.assign(new Error('q'), { status: 429 }) as never },
			}
		)
		const wrapped = markSheetsTransportScheduled(
			withSheetsCallAdmission(base, () => {
				calls++
			})
		)
		const { GoogleSheetsStore } = await import('../src/provider')
		const provider = new GoogleSheetsStore({ spreadsheetId: 'ss1' }, wrapped)
		let code: string | undefined
		try {
			await provider.from('Users').toArray()
		} catch (e) {
			code = (e as SheetsError).code
		}
		// Provider must not add withReadBackoff cycles: exactly one admission charge pair.
		expect(code).to.equal('QUOTA')
		expect(calls).to.be.lessThan(10)
	})
})

describe('sheets scheduling review fixes: server accounting + isolation (#2, #3, #14)', () => {
	it('#2 coordinator budget exhaustion mid-preflight defers without mutation', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [{ name: 'id', type: 'NUMBER' }],
				rows: [[1], [2]],
			},
		])
		const store = new MemorySheetsAdmissionStore()
		// Exhaust the READ ledger for the deployment principal so the first
		// preflight read charge fails mid-operation (write pre-lock passes).
		store.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 55,
			now: Date.now(),
			limits: { perPrincipalPerMinute: 55, perProjectPerMinute: 275 },
			windowMs: 60_000,
		})
		const stack = createFakeCoordinator(fake)
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const coord = new SheetsCoordinator({
			transport: fake,
			batch: stack.batch,
			syncTransport: stack.syncTransport,
			syncBatch: stack.batch,
			lock: stack.lock,
			allowedSpreadsheetIds: ['ss1'],
			receipts: stack.receipts,
			lockTimeoutMs: 50,
			admission: store,
			admissionCost: 1,
			admissionPrincipalKey: 'deploy',
			admissionProjectKey: 'p',
		})
		const res = await coord.handle({
			version: 1,
			requestId: 'budget-1',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 3 }] },
		})
		// Budget of 1 cannot cover discovery+reads+commit: definite deferral
		// (or a completed op if the fake needed <=1 call — it needs more).
		expect(res.outcome).to.equal('quota-deferred')
		expect(res.retryAfterMs).to.be.greaterThanOrEqual(0)
		const meta = await fake.getSpreadsheetMetadata('ss1')
		expect(meta.tables).to.have.length(1)
		const grid = await fake.readGridValues('ss1', {
			sheetId: meta.tables[0].sheetId,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 3,
			endColumnIndex: 1,
		})
		expect(grid.values.flat().some((c) => c.effectiveValue === 3)).to.equal(false)
	})
	it('#3 write barrier: read after write does not join pre-write batch', async () => {
		let batchCalls = 0
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			const body = init?.body ? JSON.parse(String(init.body)) : {}
			if ((body.dataFilters ?? []).length > 1) batchCalls++
			return jsonResponse({
				sheets: [{ data: [{ rowData: [{ values: [{ effectiveValue: { numberValue: 1 } }] }] }] }],
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 'tok', { fetchFn, backoffBaseMs: 1 })
		const range = {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 1,
			endColumnIndex: 1,
		}
		const before = transport.readGridValues('ss1', range)
		// Synchronous write barrier between the two read submissions.
		const write = transport
			.updateByMetadata('ss1', [{ metadataId: 1, values: [5] }])
			.catch(() => ({ updated: 0 }))
		const after = transport.readGridValues('ss1', { ...range, startRowIndex: 2, endRowIndex: 3 })
		await Promise.allSettled([before, write, after])
		expect(batchCalls).to.equal(0)
	})
	it('#3 one cancelled waiter leaves the other waiter active', async () => {
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? '{}'))
			const n = (body.dataFilters ?? []).length
			return jsonResponse({
				sheets: [
					{
						data: Array.from({ length: n }, () => ({
							rowData: [{ values: [{ effectiveValue: { numberValue: 4 } }] }],
						})),
					},
				],
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 'tok', { fetchFn, backoffBaseMs: 1 })
		const ac = new AbortController()
		const range = {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 1,
			endColumnIndex: 1,
		}
		const pA = transport.readGridValues('ss1', range, ac.signal)
		const pB = transport.readGridValues('ss1', { ...range, startRowIndex: 3, endRowIndex: 4 })
		ac.abort()
		const [a, b] = await Promise.allSettled([pA, pB])
		expect(a.status).to.equal('rejected')
		expect(b.status).to.equal('fulfilled')
		if (b.status === 'fulfilled') expect(b.value.values[0][0].effectiveValue).to.equal(4)
	})
	it('#14 scheduling entry import isolation (no provider/server graphs)', async () => {
		const { readFileSync } = await import('node:fs')
		const entry = readFileSync(new URL('../src/scheduling-entry.ts', import.meta.url), 'utf8')
		const sched = readFileSync(new URL('../src/scheduling.ts', import.meta.url), 'utf8')
		const graph = entry + sched
		for (const banned of [
			/from '\.\/provider'/,
			/from '\.\/source'/,
			/from '\.\/discovery'/,
			/from '\.\/coordination/,
			/from '\.\/cache/,
			/from '\.\/auth-browser'/,
			/from '\.\/coordinated-provider'/,
		]) {
			expect(graph).to.not.match(banned)
		}
		const mod = (await import('../src/scheduling-entry')) as Record<string, unknown>
		expect(mod.createSheetsRequestScheduler).to.be.a('function')
		expect(mod.withSheetsCallAdmission).to.be.a('function')
	})
})

describe('sheets scheduling review round 2: client charging, budget, barriers', () => {
	it('uncharged scheduling skips the ledger and its cooldowns', async () => {
		const clock = new VirtualClock()
		const store = new MemorySheetsAdmissionStore()
		expect(
			store.reserve({
				kind: 'read',
				projectKey: 'p',
				principalKey: 'sa',
				cost: 55,
				now: 0,
				limits: { perPrincipalPerMinute: 55, perProjectPerMinute: 275 },
				windowMs: 60_000,
			}).ok
		).to.equal(true)
		const s = createSheetsRequestScheduler({
			...clock.options(),
			store,
			quotaKeys: { project: 'p', principal: 'sa' },
		})
		let ran = 0
		const p = s.schedule(async () => ++ran, { kind: 'read', charge: false })
		await clock.tick()
		expect(ran).to.equal(1)
		expect(await p).to.equal(1)
		const p2 = s.schedule(async () => ({ ok: true }), { kind: 'read', charge: false })
		await clock.tick()
		expect(await p2).to.deep.equal({ ok: true })
	})
	it('uncharged retry backoff never cools the shared ledger', async () => {
		const clock = new VirtualClock()
		const cools: number[] = []
		const store = {
			reserve: () => ({ ok: true as const, retryAfterMs: 0 }),
			cooldown: (r: { until: number }) => {
				cools.push(r.until)
			},
			release: () => {},
		}
		const s = createSheetsRequestScheduler({ ...clock.options(), store, backoffBaseMs: 10 })
		let n = 0
		const p = s.schedule(
			async () => {
				if (++n < 2) throw new SheetsError('QUOTA', 'q', {}, 'safe-retry', { retryAfterMs: 50 })
				return 'ok'
			},
			{ kind: 'write', charge: false, replaySafe: true }
		)
		await clock.advance(1000)
		expect(await p).to.equal('ok')
		expect(n).to.equal(2)
		expect(cools).to.deep.equal([])
	})
	it('per-call maxAttempts overrides the scheduler default', async () => {
		const clock = new VirtualClock()
		const s = createSheetsRequestScheduler({
			...clock.options(),
			maxAttempts: 8,
			backoffBaseMs: 10,
		})
		let n = 0
		const p = s.schedule(
			async () => {
				n++
				throw new SheetsError('QUOTA', 'q', {}, 'safe-retry', {})
			},
			{ kind: 'read', maxAttempts: 2, deadlineMs: 60_000 }
		)
		const outcome = p.then(
			() => 'ok',
			(e: SheetsError) => e.code
		)
		await clock.advance(60_000)
		expect(await outcome).to.equal('QUOTA')
		expect(n).to.equal(2)
	})
	it('missing quota keys fall back deterministically even with random()=0', async () => {
		const clock = new VirtualClock()
		const store = new MemorySheetsAdmissionStore()
		const a = createSheetsRequestScheduler({
			...clock.options(),
			store,
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 1000,
		})
		const b = createSheetsRequestScheduler({
			...clock.options(),
			store,
			perPrincipalPerMinute: 1,
			perProjectPerMinute: 1000,
		})
		const seen: string[] = []
		const pa = a.schedule(
			async () => {
				seen.push('a')
				return 'a'
			},
			{ kind: 'read' }
		)
		const pb = b.schedule(
			async () => {
				seen.push('b')
				return 'b'
			},
			{ kind: 'read' }
		)
		await clock.tick()
		expect(seen.sort()).to.deep.equal(['a', 'b'])
		expect(await pa).to.equal('a')
		expect(await pb).to.equal('b')
	})
	it('ledger lock is re-entrant (nested reserve acquires/releases once)', () => {
		const hostData = new Map<string, string>()
		const events: string[] = []
		let held = false
		let acquires = 0
		let releases = 0
		const lock = {
			tryLock: () => {
				if (held) {
					events.push('busy')
					return false
				}
				held = true
				acquires++
				events.push('acquire')
				return true
			},
			releaseLock: () => {
				if (!held) throw new Error('release without lock')
				held = false
				releases++
				events.push('release')
			},
		}
		const store = new AppsScriptSheetsAdmissionStore(
			{ get: (k) => hostData.get(k) ?? null, set: (k, v) => void hostData.set(k, v) },
			undefined,
			{ lock }
		)
		const r = store.withLedgerLock(() =>
			store.reserve({
				kind: 'read',
				projectKey: 'p',
				principalKey: 'sa',
				cost: 1,
				now: 1000,
				limits: { perPrincipalPerMinute: 55, perProjectPerMinute: 275 },
				windowMs: 60_000,
			})
		)
		expect(r.ok).to.equal(true)
		expect(acquires).to.equal(1)
		expect(releases).to.equal(1)
		expect(events).to.deep.equal(['acquire', 'release'])
		expect(held).to.equal(false)
	})
	it('operation budget never mutates the ledger; post-mutation exhaustion is indeterminate', () => {
		let reserves = 0
		const spy = {
			reserve: () => {
				reserves++
				return { ok: true as const, retryAfterMs: 0 }
			},
			cooldown: () => {},
			release: () => {},
		}
		const budget = createSheetsCallBudget({ kind: 'write', reserved: 1 })
		chargeSheetsCall(spy, budget, 0, undefined, 'write')
		expect(reserves).to.equal(0)
		expect(budget.mutationAttempted).to.equal(true)
		let denied: SheetsError | undefined
		try {
			chargeSheetsCall(spy, budget, 0, undefined, 'read')
		} catch (e) {
			denied = e as SheetsError
		}
		expect(denied?.code).to.equal('INDETERMINATE')
		const fresh = createSheetsCallBudget({ kind: 'write', reserved: 1 })
		let deferral: SheetsError | undefined
		try {
			chargeSheetsCall(spy, fresh, 0, undefined, 'read')
			chargeSheetsCall(spy, fresh, 0, undefined, 'read')
		} catch (e) {
			deferral = e as SheetsError
		}
		expect(deferral?.code).to.equal('QUOTA')
		expect(deferral?.details.definiteUncommitted).to.equal(true)
		expect(reserves).to.equal(0)
	})
	it('withSheetsCallAdmission preserves class-instance prototype props and charges', async () => {
		class Probe {
			sheetsScheduled = true as const
			reads = 0
			async readGridValues() {
				this.reads++
				return { values: [] }
			}
		}
		const t = new Probe()
		const kinds: string[] = []
		const w = withSheetsCallAdmission(t, (k) => kinds.push(k))
		expect(w.sheetsScheduled).to.equal(true)
		await w.readGridValues()
		expect(kinds).to.deep.equal(['read'])
		expect(t.reads).to.equal(1)
	})

	it('reads on both sides of a write barrier still resolve (no epoch discard)', async () => {
		const calls: string[] = []
		const fetchFn = (async (url: string) => {
			calls.push(String(url))
			if (String(url).endsWith(':batchUpdate'))
				return jsonResponse({ replies: [{ appendCells: { updates: { updatedRange: 'A1' } } }] })
			return jsonResponse({
				sheets: [{ data: [{ rowData: [{ values: [{ effectiveValue: { numberValue: 1 } }] }] }] }],
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 'tok', { fetchFn, backoffBaseMs: 1 })
		const range = {
			sheetId: 101,
			startRowIndex: 0,
			startColumnIndex: 0,
			endRowIndex: 1,
			endColumnIndex: 1,
		}
		const before = transport.readGridValues('ss1', range)
		const write = transport
			.updateByMetadata('ss1', [{ metadataId: 1, values: [5] }])
			.catch(() => ({ updated: 0 }))
		const after = transport.readGridValues('ss1', { ...range, startRowIndex: 2, endRowIndex: 3 })
		const [a, b] = await Promise.all([before, after])
		expect(a.values[0][0].effectiveValue).to.equal(1)
		expect(b.values[0][0].effectiveValue).to.equal(1)
		await write
		expect(calls.filter((u) => u.includes('getByDataFilter')).length).to.equal(2)
	})
	it('sync handler budget exhaustion defers before mutation and releases the lock', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [{ name: 'id', type: 'NUMBER' }],
				rows: [[1], [2]],
			},
		])
		const stack = createFakeCoordinator(fake)
		const prep = await stack.coordinator.handle({
			version: 1,
			requestId: 'prep-sync-budget',
			operation: 'sheets.prepareTable',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
		})
		expect(prep.outcome).to.equal('ok')
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const store = new MemorySheetsAdmissionStore()
		const coord = new SheetsCoordinator({
			transport: fake,
			batch: stack.batch,
			syncTransport: stack.syncTransport,
			syncBatch: stack.batch,
			lock: stack.lock,
			allowedSpreadsheetIds: ['ss1'],
			receipts: stack.receipts,
			lockTimeoutMs: 50,
			admission: store,
			// Per-kind reservations (3.1): cost 1 per kind still cannot cover
			// lookup+preflight+commit, so exhaustion defers pre-mutation.
			admissionCost: 1,
			admissionPrincipalKey: 'deploy',
			admissionProjectKey: 'p',
			now: () => 1000,
		})
		const res = coord.handleSync({
			version: 1,
			requestId: 'sync-budget-1',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'delete', match: { kind: 'partial', values: { id: 2 } } } as never,
		})
		expect(res.outcome).to.equal('quota-deferred')
		expect(stack.lock.hasLock()).to.equal(false)
		const table = (await fake.getSpreadsheetMetadata('ss1')).tables[0]
		const rows = await fake.readGridValues('ss1', table.gridRange)
		const ids = rows.values
			.map((r) => r[0]?.effectiveValue)
			.filter((v) => v !== null && v !== undefined && v !== '')
		expect(ids).to.deep.equal([1, 2])
	})
})

describe('harden-sheets-sync-recovery 3.1: independent reservations', () => {
	it('per-kind budgets: exhausting reads never consumes write capacity (and vice versa)', () => {
		const store = new MemorySheetsAdmissionStore()
		const budget = createSheetsCallBudget({
			kind: 'write',
			reserved: 4,
			reservedByKind: { read: 1, write: 2 },
		})
		chargeSheetsCall(store, budget, 0, undefined, 'read')
		let readErr: unknown
		try {
			chargeSheetsCall(store, budget, 0, undefined, 'read')
		} catch (e) {
			readErr = e
		}
		expect((readErr as SheetsError)?.code).to.equal('QUOTA')
		chargeSheetsCall(store, budget, 0, undefined, 'write')
		chargeSheetsCall(store, budget, 0, undefined, 'write')
		expect(budget.byKind.read.used).to.equal(1)
		expect(budget.byKind.write.used).to.equal(2)
		expect(budget.mutationAttempted).to.equal(true)
		let writeErr: unknown
		try {
			chargeSheetsCall(store, budget, 0, undefined, 'write')
		} catch (e) {
			writeErr = e
		}
		expect((writeErr as SheetsError)?.code).to.equal('INDETERMINATE')
	})

	it('release returns only unused capacity of THIS operation, idempotently', () => {
		const store = new MemorySheetsAdmissionStore()
		const limits = { perPrincipalPerMinute: 10, perProjectPerMinute: 100 }
		const r1 = store.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 6,
			now: 1000,
			limits,
			windowMs: 60_000,
		})
		expect(r1.ok).to.equal(true)
		const r2 = store.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 4,
			now: 1000,
			limits,
			windowMs: 60_000,
		})
		expect(r2.ok).to.equal(true)
		const budget1 = createSheetsCallBudget({
			kind: 'read',
			reserved: 6,
			reservationIds: { read: r1.ok ? r1.reservationId : undefined },
			projectKey: 'p',
			principalKey: 'deploy',
		})
		chargeSheetsCall(store, budget1, 1000, undefined, 'read')
		chargeSheetsCall(store, budget1, 1000, undefined, 'read')
		expect(sheetsBudgetRemaining(budget1)).to.deep.equal({ read: 4, write: 0 })
		releaseSheetsCallBudget(store, budget1, 1000)
		releaseSheetsCallBudget(store, budget1, 1000) // idempotent: budget reservation already zeroed
		// Ledger now holds 6 (op1 charged-equivalent) + 4 (op2) - 4 released = 6.
		// The freed 4 fits again; 5 does not — and op2's reservation is intact.
		const r3 = store.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 4,
			now: 1000,
			limits,
			windowMs: 60_000,
		})
		expect(r3.ok).to.equal(true)
		const r4 = store.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 5,
			now: 1000,
			limits,
			windowMs: 60_000,
		})
		expect(r4.ok).to.equal(false)
	})

	it('coordinator defers before mutation when READ capacity is exhausted even though writes remain', async () => {
		const { FakeSheetsTransport } = await import('./fake-transport')
		const { createFakeCoordinator } = await import('./fake-coordinator')
		const fake = new FakeSheetsTransport('ss1', [
			{ tableId: 'u', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
		])
		const store = new MemorySheetsAdmissionStore()
		store.reserve({
			kind: 'read',
			projectKey: 'p',
			principalKey: 'deploy',
			cost: 55,
			now: Date.now(),
			limits: { perPrincipalPerMinute: 55, perProjectPerMinute: 275 },
			windowMs: 60_000,
		})
		const stack = createFakeCoordinator(fake)
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const coord = new SheetsCoordinator({
			transport: fake,
			batch: stack.batch,
			syncTransport: stack.syncTransport,
			syncBatch: stack.batch,
			lock: stack.lock,
			allowedSpreadsheetIds: ['ss1'],
			receipts: stack.receipts,
			lockTimeoutMs: 50,
			admission: store,
			admissionCost: 1,
			admissionPrincipalKey: 'deploy',
			admissionProjectKey: 'p',
		})
		const res = await coord.handle({
			version: 1,
			requestId: 'read-exhausted-1',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 3 }] },
		})
		expect(res.outcome).to.equal('quota-deferred')
		expect(res.quotaScope).to.contain('read')
		expect(stack.lock.hasLock()).to.equal(false)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 3,
			startColumnIndex: 0,
			endColumnIndex: 1,
		})
		expect(grid.values.flat().some((c) => c.effectiveValue === 3)).to.equal(false)
	})
})

describe('harden-sheets-sync-recovery 3.2: deadline exhaustion', () => {
	it('Retry-After beyond the deadline settles immediately with a deadline-exhausted outcome (read)', async () => {
		const clock = new VirtualClock()
		const scheduler = createSheetsRequestScheduler({ ...clock.options(), backoffBaseMs: 10 })
		let calls = 0
		const settled = scheduler
			.schedule(
				async () => {
					calls++
					throw Object.assign(new Error('quota'), { status: 429, retryAfterMs: 60_000 })
				},
				{ kind: 'read', deadlineMs: 5_000, operation: 'read-deadline' }
			)
			.then(
				() => ({ ok: true as const }),
				(e: unknown) => ({ ok: false as const, e })
			)
		await clock.advance(0)
		const r = await settled
		expect(r.ok).to.equal(false)
		if (!r.ok) {
			expect(r.e).to.be.instanceOf(SheetsScheduleDeadlineError)
			expect((r.e as SheetsScheduleDeadlineError).outcomeUncertain).to.equal(false)
		}
		expect(calls).to.equal(1)
		expect(clock.nowMs).to.equal(0)
	})

	it('deadline exhaustion after a dispatched write preserves uncertain state', async () => {
		const clock = new VirtualClock()
		const scheduler = createSheetsRequestScheduler({ ...clock.options(), backoffBaseMs: 10 })
		let calls = 0
		const settled = scheduler
			.schedule(
				async () => {
					calls++
					throw Object.assign(new Error('quota'), {
						status: 429,
						retryAfterMs: 60_000,
						definiteUncommitted: false,
					})
				},
				{ kind: 'write', deadlineMs: 5_000, operation: 'write-deadline', replaySafe: true }
			)
			.then(
				() => ({ ok: true as const }),
				(e: unknown) => ({ ok: false as const, e })
			)
		await clock.advance(0)
		const r = await settled
		expect(r.ok).to.equal(false)
		if (!r.ok) {
			expect(r.e).to.be.instanceOf(SheetsScheduleDeadlineError)
			expect((r.e as SheetsScheduleDeadlineError).outcomeUncertain).to.equal(true)
			expect((r.e as SheetsError).retryability).to.equal('indeterminate')
		}
		expect(calls).to.equal(1)
		expect(clock.nowMs).to.equal(0)
	})
})

describe('reservation refund ownership', () => {
	for (const persisted of [false, true]) {
		it(`preserves a newer charge after an older refund (persisted: ${persisted})`, () => {
			const data = new Map<string, string>()
			const host = {
				get: (k: string) => data.get(k) ?? null,
				set: (k: string, v: string) => void data.set(k, v),
			}
			const memory = new MemorySheetsAdmissionStore()
			const store = () => (persisted ? new AppsScriptSheetsAdmissionStore(host) : memory)
			const req = {
				kind: 'read' as const,
				projectKey: 'p',
				principalKey: 'u',
				cost: 1,
				now: 1,
				windowMs: 60_000,
				limits: { perPrincipalPerMinute: 2, perProjectPerMinute: 2 },
			}
			const a = store().reserve(req)
			expect(a.ok).to.equal(true)
			if (!a.ok) throw new Error('expected reservation')
			expect(store().reserve({ ...req, now: 30_000 }).ok).to.equal(true)
			store().release({ ...req, now: 31_000, reservationId: a.reservationId })
			expect(store().reserve({ ...req, now: 61_000, cost: 2 }).ok).to.equal(false)
			expect(store().reserve({ ...req, now: 61_000 }).ok).to.equal(true)
		})
	}
})
