// `@linq.ts/google-sheets/scheduling` — quota-aware request scheduling
// (add-sheets-request-scheduler).
//
// One retry owner per actual Sheets request: sliding read/write admission
// windows keyed by (project, effective principal), bounded concurrency and
// queue, capped exponential backoff with jitter + server Retry-After hints,
// a shared overall deadline, and observable queued/retrying/dispatched/
// settled diagnostics with no credential material.
//
// Scope: a scheduler instance only promises capacity for its participating
// requests. Other applications sharing the same Google project/principal
// consume the same real quota outside this instance — reactive 429 handling
// (the retry owner) therefore stays enabled on top of proactive budgets.
// Cross-instance / cross-tab sharing requires injecting one shared instance
// (or a shared {@link SheetsAdmissionStore}); the default in-memory ledger
// is per instance. Server endpoints account for their own Google traffic
// via `tryReserve` (coordination-server / cache-server entries).
import { isQuotaTransportError, SheetsError, transportErrorDetails } from './errors'

/** Request class: reads and writes draw on independent Google budgets. */
export type SheetsRequestKind = 'read' | 'write'

/** Stable, non-secret quota identity supplied by the host. Keys must NEVER
 * be derived from access-token bytes: a token refresh keeps the principal
 * identity, and a service account running as its owner shares one principal
 * budget across every application point of view. */
export interface SheetsQuotaKeys {
	project?: string
	principal?: string
}

/** Per-call scheduling context. */
export interface SheetsScheduleContext extends SheetsQuotaKeys {
	kind: SheetsRequestKind
	spreadsheetId?: string
	operation?: string
	cost?: number
	deadlineMs?: number
	/** Per-call attempt limit override (defaults to options.maxAttempts). */
	maxAttempts?: number
	/** When false, the call is scheduled (queued, backed off, bounded by its
	 * deadline) without consuming the Sheets read/write admission ledger.
	 * Used for coordinator/cache endpoint RPCs: the endpoint accounts for
	 * its own Google traffic, so the browser only owns retry/deadline policy. */
	charge?: boolean
	signal?: AbortSignal
	/** Writes only: retry only if the rejection establishes no mutation for
	 * the attempt, or `replaySafe` protects the exact durable replay. */
	replaySafe?: boolean
	onStatus?: (status: SheetsScheduleStatus) => void
}

/** Observable lifecycle state of one scheduled call. */
export interface SheetsScheduleStatus {
	state: 'queued' | 'retrying' | 'dispatched' | 'settled'
	kind: SheetsRequestKind
	operation?: string
	attempt: number
	waitReason?: 'quota' | 'concurrency' | 'retry-after' | 'backoff' | 'queue'
	nextEligibleAt?: number
	errorCode?: string
}

/** Injected clock/timer/randomness seams (deterministic tests). */
export interface SheetsSchedulerClock {
	now?: () => number
	setTimeout?: (fn: () => void, ms: number) => unknown
	clearTimeout?: (handle: unknown) => void
	random?: () => number
}

export interface SheetsSchedulerOptions extends SheetsSchedulerClock {
	perPrincipalPerMinute?: number
	perProjectPerMinute?: number
	perSpreadsheetConcurrency?: number
	maxConcurrency?: number
	maxQueueItems?: number
	deadlineMs?: number
	maxAttempts?: number
	backoffBaseMs?: number
	backoffCapMs?: number
	store?: SheetsAdmissionStore
	quotaKeys?: SheetsQuotaKeys
}

/** Shared admission ledger seam: the scheduler serializes check-and-reserve
 * per store. Server adapters are exported only from coordination-server /
 * cache-server entries. */
export interface SheetsAdmissionStore {
	reserve(
		req: SheetsReserveRequest
	):
		| { ok: true; retryAfterMs: number; reservationId?: string }
		| { ok: false; retryAfterMs: number }
	cooldown(req: {
		kind: SheetsRequestKind
		projectKey: string
		principalKey: string
		until: number
	}): void
	release(req: {
		reservationId?: string
		kind: SheetsRequestKind
		projectKey: string
		principalKey: string
		cost: number
		now: number
	}): void
}

export interface SheetsReserveRequest {
	kind: SheetsRequestKind
	projectKey: string
	principalKey: string
	cost: number
	now: number
	limits: { perPrincipalPerMinute: number; perProjectPerMinute: number }
	windowMs: number
	cooldownUntil?: number
}

export const SHEETS_SCHEDULER_DEFAULTS = {
	perPrincipalPerMinute: 55,
	perProjectPerMinute: 275,
	perSpreadsheetConcurrency: 1,
	maxConcurrency: 4,
	maxQueueItems: 1000,
	deadlineMs: 120_000,
	maxAttempts: 8,
	backoffBaseMs: 1000,
	backoffCapMs: 32_000,
	windowMs: 60_000,
} as const

type LedgerEntry = { at: number; cost: number; reservationId?: string }
let reservationSequence = 0

/** In-memory admission store: sliding dispatch windows per (kind, project)
 * and (kind, principal), plus per-scope cooldowns. Conservative: every
 * attempted dispatch is charged; only undispatched reservations release. */
export class MemorySheetsAdmissionStore implements SheetsAdmissionStore {
	private projectHits = new Map<string, LedgerEntry[]>()
	private principalHits = new Map<string, LedgerEntry[]>()
	private cooldowns = new Map<string, number>()
	private prune(list: LedgerEntry[], now: number, windowMs: number): LedgerEntry[] {
		const cutoff = now - windowMs
		let i = 0
		while (i < list.length && list[i].at <= cutoff) i++
		return i > 0 ? list.slice(i) : list
	}
	private total(list: LedgerEntry[]): number {
		return list.reduce((s, e) => s + e.cost, 0)
	}
	private key(kind: SheetsRequestKind, scope: string, id: string): string {
		return `${kind}:${scope}:${id}`
	}
	reserve(
		req: SheetsReserveRequest
	):
		| { ok: true; retryAfterMs: number; reservationId?: string }
		| { ok: false; retryAfterMs: number } {
		const pk = this.key(req.kind, 'p', req.projectKey)
		const uk = this.key(req.kind, 'u', req.principalKey)
		let earliest = Number.POSITIVE_INFINITY
		const coolUntil = Math.max(
			this.cooldowns.get(pk) ?? 0,
			this.cooldowns.get(uk) ?? 0,
			req.cooldownUntil ?? 0
		)
		if (coolUntil > req.now) earliest = Math.min(earliest, coolUntil)
		const check = (
			raw: LedgerEntry[] | undefined,
			limit: number
		): { list: LedgerEntry[]; waitUntil: number } => {
			const list = this.prune(raw ?? [], req.now, req.windowMs)
			const over = this.total(list) + req.cost - limit
			let waitUntil = 0
			if (over > 0) {
				let acc = 0
				for (const e of list) {
					acc += e.cost
					if (acc >= over) {
						waitUntil = e.at + req.windowMs
						break
					}
				}
				if (!waitUntil) waitUntil = req.now + req.windowMs
			}
			return { list, waitUntil }
		}
		const proj = check(this.projectHits.get(pk), req.limits.perProjectPerMinute)
		const prin = check(this.principalHits.get(uk), req.limits.perPrincipalPerMinute)
		this.projectHits.set(pk, proj.list)
		this.principalHits.set(uk, prin.list)
		earliest = Math.min(
			earliest,
			proj.waitUntil || Number.POSITIVE_INFINITY,
			prin.waitUntil || Number.POSITIVE_INFINITY
		)
		if (earliest !== Number.POSITIVE_INFINITY)
			return { ok: false, retryAfterMs: Math.max(1, earliest - req.now) }
		const reservationId = `${req.now}:${++reservationSequence}:${Math.random()}`
		proj.list.push({ at: req.now, cost: req.cost, reservationId })
		prin.list.push({ at: req.now, cost: req.cost, reservationId })
		return { ok: true, retryAfterMs: 0, reservationId }
	}
	cooldown(req: {
		kind: SheetsRequestKind
		projectKey: string
		principalKey: string
		until: number
	}): void {
		for (const k of [
			this.key(req.kind, 'p', req.projectKey),
			this.key(req.kind, 'u', req.principalKey),
		]) {
			const cur = this.cooldowns.get(k) ?? 0
			if (req.until > cur) this.cooldowns.set(k, req.until)
		}
	}
	release(req: {
		reservationId?: string
		kind: SheetsRequestKind
		projectKey: string
		principalKey: string
		cost: number
		now: number
	}): void {
		if (!req.reservationId || req.cost <= 0) return
		for (const [map, k] of [
			[this.projectHits, this.key(req.kind, 'p', req.projectKey)],
			[this.principalHits, this.key(req.kind, 'u', req.principalKey)],
		] as const) {
			const list = map.get(k)
			if (!list) continue
			const index = list.findIndex((entry) => entry.reservationId === req.reservationId)
			if (index < 0) continue
			const entry = list[index]!
			if (entry.cost <= req.cost) list.splice(index, 1)
			else entry.cost -= req.cost
		}
	}
	snapshot(): { projectScopes: number; principalScopes: number } {
		return { projectScopes: this.projectHits.size, principalScopes: this.principalHits.size }
	}
}

/** Synchronous reservation outcome for server handlers (Apps Script). */
export interface SheetsTryReserveResult {
	reservationId?: string
	ok: boolean
	retryAfterMs: number
	scope?: string
}

/** Non-waiting admission check for synchronous/server handlers. Reserves
 * `cost` units atomically or reports the bounded delay. Never sleeps. */
export function tryReserveSheetsAdmission(
	store: SheetsAdmissionStore,
	req: {
		kind: SheetsRequestKind
		projectKey?: string
		principalKey?: string
		cost?: number
		now?: number
		perPrincipalPerMinute?: number
		perProjectPerMinute?: number
	}
): SheetsTryReserveResult {
	const now = req.now ?? Date.now()
	const r = store.reserve({
		kind: req.kind,
		projectKey: req.projectKey ?? 'default',
		principalKey: req.principalKey ?? 'default',
		cost: req.cost ?? 1,
		now,
		limits: {
			perPrincipalPerMinute:
				req.perPrincipalPerMinute ?? SHEETS_SCHEDULER_DEFAULTS.perPrincipalPerMinute,
			perProjectPerMinute: req.perProjectPerMinute ?? SHEETS_SCHEDULER_DEFAULTS.perProjectPerMinute,
		},
		windowMs: SHEETS_SCHEDULER_DEFAULTS.windowMs,
	})
	return r.ok
		? { ok: true, retryAfterMs: 0, reservationId: r.reservationId }
		: { ok: false, retryAfterMs: r.retryAfterMs, scope: `${req.kind}-quota` }
}

let schedulerInstanceSeq = 0

/** Call cancelled or deadline expired before dispatch. */
export class SheetsScheduleCancelledError extends SheetsError {
	constructor(message: string, operation?: string) {
		super('NETWORK', message, { operation }, 'no-retry')
		this.name = 'SheetsScheduleCancelledError'
	}
}

/**
 * Deadline-exhausted outcome (harden-sheets-sync-recovery 3.2): the server
 * retry hint (or computed backoff) leaves no permitted attempt before the
 * overall deadline, so the call settles IMMEDIATELY without dispatching
 * again. `outcomeUncertain` preserves uncertainty from earlier write
 * attempts — a write that may have committed stays uncertain rather than
 * falsely definite.
 */
export class SheetsScheduleDeadlineError extends SheetsError {
	readonly outcomeUncertain: boolean
	constructor(
		operation: string | undefined,
		opts: { outcomeUncertain: boolean; retryAfterMs?: number }
	) {
		super(
			'QUOTA',
			opts.outcomeUncertain
				? 'Sheets scheduled call deadline exhausted: the server retry delay leaves no permitted attempt; the remote outcome of earlier write attempts is uncertain and must be reconciled.'
				: 'Sheets scheduled call deadline exhausted: the server retry delay leaves no permitted attempt; no further dispatch will be made.',
			{ operation },
			opts.outcomeUncertain ? 'indeterminate' : 'no-retry',
			{
				retryAfterMs: opts.retryAfterMs,
				definiteUncommitted: !opts.outcomeUncertain,
			}
		)
		this.name = 'SheetsScheduleDeadlineError'
		this.outcomeUncertain = opts.outcomeUncertain
	}
}

/** Queue overflow: rejected before dispatch, no remote effect. */
export class SheetsScheduleOverflowError extends SheetsError {
	constructor(operation?: string) {
		super(
			'QUOTA',
			'Sheets scheduler queue is full; rejecting before dispatch.',
			{ operation },
			'no-retry'
		)
		this.name = 'SheetsScheduleOverflowError'
	}
}

/** Retry classification shared by the scheduler retry owner. */
export function classifySheetsRetry(
	err: unknown,
	ctx: { kind: SheetsRequestKind; replaySafe?: boolean; dispatched: boolean }
): { retryable: boolean; quota: boolean; retryAfterMs?: number; definiteUncommitted: boolean } {
	const details = transportErrorDetails(err)
	const coordDeferred =
		(err as { name?: string })?.name === 'SheetsCoordinationError' &&
		(err as { quotaDeferred?: unknown })?.quotaDeferred === true
	const coordRetryAfter = coordDeferred
		? (err as { retryAfterMs?: number }).retryAfterMs
		: undefined
	if (coordDeferred) {
		return {
			retryable: true,
			quota: true,
			retryAfterMs: coordRetryAfter ?? details.retryAfterMs,
			definiteUncommitted: true,
		}
	}
	const cacheDeferred =
		(err as { name?: string })?.name === 'SheetsCacheTransportError' &&
		(err as { retryable?: unknown })?.retryable === true &&
		(err as { indeterminate?: unknown })?.indeterminate !== true
	if (cacheDeferred) {
		return {
			retryable: true,
			quota: true,
			retryAfterMs: (err as { retryAfterMs?: number }).retryAfterMs ?? details.retryAfterMs,
			definiteUncommitted: true,
		}
	}
	const quota =
		isQuotaTransportError(err, details) || (err instanceof SheetsError && err.code === 'QUOTA')
	const definiteUncommitted = details.definiteUncommitted === true || (quota && !ctx.dispatched)
	if (ctx.kind === 'read') {
		const retryable =
			err instanceof SheetsError
				? err.retryability === 'safe-retry'
				: quota || isTransient(err, details)
		return { retryable, quota, retryAfterMs: details.retryAfterMs, definiteUncommitted }
	}
	// Writes: only definite-uncommitted (never dispatched / structured) or
	// receipt-protected durable replay may retry. Lost responses stay put.
	const retryable =
		ctx.replaySafe === true
			? err instanceof SheetsError
				? err.retryability !== 'no-retry' || quota
				: quota || isTransient(err, details)
			: definiteUncommitted &&
				(quota ||
					isTransient(err, details) ||
					(err instanceof SheetsError && err.retryability === 'safe-retry'))
	return { retryable, quota, retryAfterMs: details.retryAfterMs, definiteUncommitted }
}

function isTransient(err: unknown, details: { status?: number }): boolean {
	if (err instanceof SheetsError) return err.retryability === 'safe-retry'
	const s = details.status
	if (s === 429 || s === 500 || s === 502 || s === 503 || s === 504) return true
	const m = err instanceof Error ? err.message : String(err)
	return /timeout|econn|network|fetch failed|socket/i.test(m)
}

interface QueuedJob {
	run: () => Promise<unknown>
	ctx: SheetsScheduleContext
	resolve: (v: unknown) => void
	reject: (e: unknown) => void
	attempt: number
	deadlineAt: number
	projectKey: string
	principalKey: string
	key: string
	dispatched: boolean
	/** Whether this job draws on the admission store (false for endpoint RPCs). */
	charge: boolean
	scopeCooldownUntil: number
	timer?: unknown
	abortHandler?: () => void
	deadlineTimer?: unknown
	/** Set when the caller aborted / deadline fired while dispatched: the
	 * underlying operation may still settle, but its outcome is discarded
	 * (reads) or preserved as uncertain (writes, via the durable journal). */
	abandoned?: 'cancelled' | 'deadline'
	state: 'queued' | 'retrying' | 'dispatched' | 'settled'
}

/** Quota-aware scheduler. Inject one shared instance into transports /
 * coordination / cache clients to coordinate them; separate instances do
 * not coordinate automatically (see module scope note). */
export class SheetsRequestScheduler {
	private store: SheetsAdmissionStore
	private queues = new Map<string, QueuedJob[]>()
	private rrOrder: string[] = []
	private rrIndex = 0
	private queuedCount = 0
	private inFlight = 0
	private perSheetInFlight = new Map<string, number>()
	private wakeTimer: unknown = null
	constructor(private opts: SheetsSchedulerOptions = {}) {
		this.store = opts.store ?? new MemorySheetsAdmissionStore()
	}
	private now(): number {
		return this.opts.now ? this.opts.now() : Date.now()
	}
	private random(): number {
		return this.opts.random ? this.opts.random() : Math.random()
	}
	private setTimer(fn: () => void, ms: number): unknown {
		return this.opts.setTimeout ? this.opts.setTimeout(fn, ms) : setTimeout(fn, Math.max(0, ms))
	}
	private clearTimer(h: unknown): void {
		if (h === undefined) return
		if (this.opts.clearTimeout) this.opts.clearTimeout(h)
		else clearTimeout(h as never)
	}
	private limits() {
		return {
			perPrincipalPerMinute:
				this.opts.perPrincipalPerMinute ?? SHEETS_SCHEDULER_DEFAULTS.perPrincipalPerMinute,
			perProjectPerMinute:
				this.opts.perProjectPerMinute ?? SHEETS_SCHEDULER_DEFAULTS.perProjectPerMinute,
		}
	}
	private instanceScope(): string {
		// Module-level sequence (not the injected randomness seam) so two
		// schedulers sharing a store never collide on the same fallback scope,
		// even under a deterministic test random() = 0.
		if (!this.cachedInstanceScope) {
			this.cachedInstanceScope = `instance-${++schedulerInstanceSeq}`
		}
		return this.cachedInstanceScope
	}
	private cachedInstanceScope: string | null = null
	private quotaKeys(ctx: SheetsScheduleContext) {
		// Missing keys fall back to a per-instance scope (never token-derived):
		// separate schedulers sharing a store stay independent unless the host
		// supplies stable project/principal keys explicitly.
		return {
			projectKey: ctx.project ?? this.opts.quotaKeys?.project ?? this.instanceScope(),
			principalKey: ctx.principal ?? this.opts.quotaKeys?.principal ?? this.instanceScope(),
		}
	}
	private status(
		job: QueuedJob,
		state: QueuedJob['state'],
		extra: Partial<SheetsScheduleStatus> = {}
	): void {
		job.state = state
		try {
			job.ctx.onStatus?.({
				state,
				kind: job.ctx.kind,
				operation: job.ctx.operation,
				attempt: job.attempt,
				...extra,
			})
		} catch {
			/* diagnostics never break scheduling */
		}
	}
	/** Schedule one actual request. The caller's promise stays pending
	 * through queue/backoff waits until its own result, cancellation,
	 * deadline, or terminal failure. Operation is invoked only at dispatch
	 * (so tokens are acquired then, never while waiting). */
	schedule<T>(op: () => Promise<T>, ctx: SheetsScheduleContext): Promise<T> {
		const maxQueue = this.opts.maxQueueItems ?? SHEETS_SCHEDULER_DEFAULTS.maxQueueItems
		if (this.pendingJobs.size >= maxQueue)
			return Promise.reject(new SheetsScheduleOverflowError(ctx.operation))
		const { projectKey, principalKey } = this.quotaKeys(ctx)
		const key = `${ctx.kind}:${projectKey}:${principalKey}`
		const deadlineMs =
			ctx.deadlineMs ?? this.opts.deadlineMs ?? SHEETS_SCHEDULER_DEFAULTS.deadlineMs
		return new Promise<T>((resolve, reject) => {
			if (ctx.signal?.aborted) {
				reject(
					new SheetsScheduleCancelledError(
						'Sheets scheduled call cancelled before dispatch.',
						ctx.operation
					)
				)
				return
			}
			const job: QueuedJob = {
				run: op as () => Promise<unknown>,
				ctx,
				resolve: resolve as (v: unknown) => void,
				reject,
				attempt: 0,
				deadlineAt: this.now() + deadlineMs,
				projectKey,
				principalKey,
				key,
				dispatched: false,
				charge: ctx.charge !== false,
				scopeCooldownUntil: 0,
				state: 'queued',
			}
			this.pendingJobs.add(job)
			// Overall deadline covers queue + backoff + network time: arm a
			// timer at the deadline itself so a hung dispatch also settles.
			if (Number.isFinite(job.deadlineAt)) {
				job.deadlineTimer = this.setTimer(
					() => this.cancelJob(job, 'deadline'),
					Math.max(0, job.deadlineAt - this.now())
				)
			}
			if (ctx.signal) {
				job.abortHandler = () => this.cancelJob(job, 'cancelled')
				ctx.signal.addEventListener('abort', job.abortHandler, { once: true })
			}
			this.enqueue(job)
			this.pump()
		})
	}
	private enqueue(job: QueuedJob): void {
		let q = this.queues.get(job.key)
		if (!q) {
			q = []
			this.queues.set(job.key, q)
			this.rrOrder.push(job.key)
		}
		q.push(job)
		this.queuedCount++
		this.status(job, job.attempt > 0 ? 'retrying' : 'queued', {
			waitReason: job.attempt > 0 ? 'backoff' : 'queue',
			nextEligibleAt: Math.max(this.now(), job.scopeCooldownUntil),
		})
	}
	private dequeue(job: QueuedJob): void {
		const q = this.queues.get(job.key)
		if (!q) return
		const i = q.indexOf(job)
		if (i >= 0) {
			q.splice(i, 1)
			this.queuedCount--
		}
		if (q.length === 0) {
			this.queues.delete(job.key)
			const ri = this.rrOrder.indexOf(job.key)
			if (ri >= 0) this.rrOrder.splice(ri, 1)
		}
	}
	private settle(job: QueuedJob, ok: boolean, value?: unknown, errorCode?: string): void {
		if (job.state === 'settled') return
		this.pendingJobs.delete(job)
		if (job.deadlineTimer !== undefined) {
			this.clearTimer(job.deadlineTimer)
			job.deadlineTimer = undefined
		}
		this.dequeue(job)
		if (job.timer !== undefined) {
			this.clearTimer(job.timer)
			job.timer = undefined
		}
		if (job.ctx.signal && job.abortHandler)
			job.ctx.signal.removeEventListener('abort', job.abortHandler)
		this.status(job, 'settled', { errorCode })
		if (ok) job.resolve(value)
		else job.reject(value)
	}
	cancelJob(job: QueuedJob, why: 'cancelled' | 'deadline'): void {
		if (job.state === 'settled') return
		if (job.dispatched) {
			// Abort/deadline AFTER dispatch: settle the caller now. The
			// underlying operation keeps running in the background (its
			// result is discarded here); for writes the durable journal —
			// not this promise — is the recovery authority, so the outcome
			// stays uncertain rather than falsely completed.
			job.abandoned = why
			const err = new SheetsScheduleCancelledError(
				why === 'deadline'
					? 'Sheets scheduled call exceeded its deadline while dispatched; the remote outcome is uncertain.'
					: 'Sheets scheduled call cancelled after dispatch; the remote outcome is uncertain.',
				job.ctx.operation
			)
			this.settle(job, false, err, 'NETWORK')
			this.pump()
			return
		}
		const err = new SheetsScheduleCancelledError(
			why === 'deadline'
				? 'Sheets scheduled call exceeded its deadline before dispatch.'
				: 'Sheets scheduled call cancelled before dispatch.',
			job.ctx.operation
		)
		this.settle(job, false, err, 'NETWORK')
		this.pump()
	}
	/** All unsettled jobs (queued + backing-off + in-flight) — diagnostics/tests.
	 * The queue bound counts these too, so retry bursts cannot exceed it. */
	get pendingCount(): number {
		return this.pendingJobs.size
	}
	private pendingJobs = new Set<QueuedJob>()
	private sheetKey(job: QueuedJob): string {
		return job.ctx.spreadsheetId ?? ''
	}
	private canDispatchConcurrency(job: QueuedJob): boolean {
		const maxGlobal = this.opts.maxConcurrency ?? SHEETS_SCHEDULER_DEFAULTS.maxConcurrency
		if (this.inFlight >= maxGlobal) return false
		const perSheet =
			this.opts.perSpreadsheetConcurrency ?? SHEETS_SCHEDULER_DEFAULTS.perSpreadsheetConcurrency
		const sk = this.sheetKey(job)
		if (sk && (this.perSheetInFlight.get(sk) ?? 0) >= perSheet) return false
		return true
	}
	private scheduleWake(delayMs: number): void {
		if (this.wakeTimer !== null) {
			this.clearTimer(this.wakeTimer)
			this.wakeTimer = null
		}
		if (!Number.isFinite(delayMs)) return
		this.wakeTimer = this.setTimer(
			() => {
				this.wakeTimer = null
				this.pump()
			},
			Math.max(0, delayMs)
		)
	}
	private pump(): void {
		if (this.wakeTimer !== null) {
			this.clearTimer(this.wakeTimer)
			this.wakeTimer = null
		}
		let progressed = true
		let nextWakeIn = Number.POSITIVE_INFINITY
		while (progressed) {
			progressed = false
			// Round-robin across ready scopes; FIFO within each scope.
			const scopes = [...this.rrOrder]
			for (let n = 0; n < scopes.length; n++) {
				if (this.rrOrder.length === 0) break
				this.rrIndex = (this.rrIndex + 1) % this.rrOrder.length
				const key = this.rrOrder[this.rrIndex]
				const q = this.queues.get(key)
				if (!q || q.length === 0) continue
				const job = q[0]
				const now = this.now()
				if (job.state === 'settled') {
					this.dequeue(job)
					progressed = true
					break
				}
				if (job.ctx.signal?.aborted) {
					this.cancelJob(job, 'cancelled')
					progressed = true
					break
				}
				if (now >= job.deadlineAt) {
					this.cancelJob(job, 'deadline')
					progressed = true
					break
				}
				if (!this.canDispatchConcurrency(job)) {
					nextWakeIn = Math.min(nextWakeIn, 5)
					continue
				}
				const waitMs = Math.max(0, job.scopeCooldownUntil - now)
				if (waitMs > 0) {
					nextWakeIn = Math.min(nextWakeIn, waitMs)
					continue
				}
				if (job.charge) {
					const cost = job.ctx.cost ?? 1
					const reserve = this.store.reserve({
						kind: job.ctx.kind,
						projectKey: job.projectKey,
						principalKey: job.principalKey,
						cost,
						now,
						limits: this.limits(),
						windowMs: SHEETS_SCHEDULER_DEFAULTS.windowMs,
					})
					if (!reserve.ok) {
						job.scopeCooldownUntil = Math.max(job.scopeCooldownUntil, now + reserve.retryAfterMs)
						this.status(job, job.attempt > 0 ? 'retrying' : 'queued', {
							waitReason: 'quota',
							nextEligibleAt: job.scopeCooldownUntil,
						})
						nextWakeIn = Math.min(nextWakeIn, reserve.retryAfterMs)
						continue
					}
				}
				this.dequeue(job)
				progressed = true
				void this.dispatch(job)
				break
			}
		}
		if (this.queuedCount > 0 && Number.isFinite(nextWakeIn)) this.scheduleWake(nextWakeIn)
		else if (this.queuedCount > 0) this.scheduleWake(5)
	}
	private async dispatch(job: QueuedJob): Promise<void> {
		job.attempt++
		job.dispatched = true
		this.inFlight++
		const sk = this.sheetKey(job)
		if (sk) this.perSheetInFlight.set(sk, (this.perSheetInFlight.get(sk) ?? 0) + 1)
		this.status(job, 'dispatched')
		try {
			const value = await job.run()
			this.finishFlight(job, sk)
			if (job.abandoned || !this.pendingJobs.has(job)) return
			this.settle(job, true, value)
		} catch (err) {
			this.finishFlight(job, sk)
			if (job.abandoned || !this.pendingJobs.has(job)) return
			const maxAttempts =
				job.ctx.maxAttempts ?? this.opts.maxAttempts ?? SHEETS_SCHEDULER_DEFAULTS.maxAttempts
			const cls = classifySheetsRetry(err, {
				kind: job.ctx.kind,
				replaySafe: job.ctx.replaySafe,
				dispatched: true,
			})
			const details = transportErrorDetails(err)
			const now = this.now()
			if (!cls.retryable || job.attempt >= maxAttempts || job.state === 'settled') {
				const code = err instanceof SheetsError ? err.code : undefined
				this.settle(job, false, err, code)
				this.pump()
				return
			}
			// Backoff: capped exponential + jitter; a valid Retry-After is a
			// lower bound and may exceed the cap. Beyond the deadline the
			// call terminates without another dispatch.
			const base = this.opts.backoffBaseMs ?? SHEETS_SCHEDULER_DEFAULTS.backoffBaseMs
			const cap = this.opts.backoffCapMs ?? SHEETS_SCHEDULER_DEFAULTS.backoffCapMs
			const exponential = Math.min(base * 2 ** (job.attempt - 1), cap)
			const jittered = exponential + Math.floor(this.random() * exponential * 0.25)
			const hint = details.retryAfterMs
			const delay = hint !== undefined ? Math.max(jittered, hint) : jittered
			if (cls.quota && job.charge) {
				this.store.cooldown({
					kind: job.ctx.kind,
					projectKey: job.projectKey,
					principalKey: job.principalKey,
					until: now + delay,
				})
				// The store cooldown gates OTHER jobs; this job requeues through its
				// own timer at the same instant. Uncharged jobs (endpoint RPCs) keep
				// their backoff on the timer alone and never cool the Sheets ledger.
				job.scopeCooldownUntil = Math.max(job.scopeCooldownUntil, now + delay)
			}
			if (now + delay >= job.deadlineAt) {
				// Deadline-exhausted (3.2): settle immediately with the
				// distinct outcome — no timer, no further dispatch. A write
				// dispatched at least once carries its uncertainty through.
				const outcomeUncertain = job.ctx.kind === 'write' && job.dispatched === true
				const exhausted = new SheetsScheduleDeadlineError(job.ctx.operation, {
					outcomeUncertain,
					retryAfterMs: hint,
				})
				this.settle(job, false, exhausted, exhausted.code)
				this.pump()
				return
			}
			job.dispatched = false
			this.status(job, 'retrying', {
				waitReason: hint !== undefined ? 'retry-after' : 'backoff',
				nextEligibleAt: now + delay,
			})
			// Requeue behind the cooldown via a per-job timer, then pump.
			job.timer = this.setTimer(() => {
				job.timer = undefined
				this.enqueue(job)
				this.pump()
			}, delay)
		}
	}
	private finishFlight(_job: QueuedJob, sk: string): void {
		this.inFlight = Math.max(0, this.inFlight - 1)
		if (sk) this.perSheetInFlight.set(sk, Math.max(0, (this.perSheetInFlight.get(sk) ?? 1) - 1))
		this.pump()
	}
}

/** Create a scheduler with policy defaults (see {@link SheetsSchedulerOptions}). */
export function createSheetsRequestScheduler(
	options?: SheetsSchedulerOptions
): SheetsRequestScheduler {
	return new SheetsRequestScheduler(options)
}

/** Wrap a custom transport method with explicit scheduler ownership. Custom
 * transports are opaque: provide this wrapper (or disable their internal
 * retry owner) so exactly one owner retries each actual request. */
export function scheduleSheetsCall<T>(
	scheduler: SheetsRequestScheduler,
	op: () => Promise<T>,
	ctx: SheetsScheduleContext
): Promise<T> {
	return scheduler.schedule(op, ctx)
}

/** Minimal script-lock seam for ledger serialization (Apps Script
 * LockService shape). When supplied, every ledger read-modify-write runs
 * under it — this is what makes reservations atomic across invocations. */
export interface SheetsLedgerLock {
	tryLock(timeoutMs: number): boolean
	releaseLock(): void
}

/** Bounded Apps Script-compatible ledger adapter (task 4.1): persists the
 * sliding-window ledger as JSON through a synchronous key/value host seam
 * (e.g. PropertiesService script properties). Every reserve/cooldown/
 * release RELOADS the persisted ledger first (so concurrent invocations
 * observe each other's reservations), prunes expired entries and empty
 * scopes (bounded state), mutates, and persists fail-closed: a storage
 * failure rolls the in-memory mutation back and reports no capacity, so
 * two invocations can never both consume the same allowance through a
 * lost persist. **Atomicity requires serialization**: pass `lock` (the
 * deployment script lock) — or wrap calls in the same lock host-side —
 * otherwise two truly simultaneous invocations can still race between
 * reload and persist. Bookkeeping never issues Sheets API requests;
 * abandoned reservations expire conservatively with the window.
 * Single-deployment scope: external quota consumers are invisible. */
export interface SheetsLedgerHost {
	get(key: string): string | null
	set(key: string, value: string): void
}

export class AppsScriptSheetsAdmissionStore implements SheetsAdmissionStore {
	private mem = new MemorySheetsAdmissionStore()
	/** Re-entrancy depth: callers (and this store's own reserve/cooldown/
	 * release) may nest lock-wrapped calls; only the outermost releases. */
	private lockDepth = 0
	constructor(
		private host: SheetsLedgerHost,
		private storageKey = 'LINQ_SHEETS_ADMISSION_LEDGER',
		private opts: { lock?: SheetsLedgerLock; lockTimeoutMs?: number; maxKeys?: number } = {}
	) {}
	private maps() {
		return this.mem as unknown as {
			projectHits: Map<string, LedgerEntry[]>
			principalHits: Map<string, LedgerEntry[]>
			cooldowns: Map<string, number>
		}
	}
	/** Reload persisted state (called at the start of every mutation). */
	private reload(now: number): void {
		const m = this.maps()
		m.projectHits.clear()
		m.principalHits.clear()
		m.cooldowns.clear()
		let raw: string | null = null
		try {
			raw = this.host.get(this.storageKey)
		} catch {
			raw = null
		}
		if (!raw) return
		let parsed: {
			projectHits?: Record<string, LedgerEntry[]>
			principalHits?: Record<string, LedgerEntry[]>
			cooldowns?: Record<string, number>
		}
		try {
			parsed = JSON.parse(raw)
		} catch {
			return
		} // corrupt = start empty for this op
		const cutoff = now - SHEETS_SCHEDULER_DEFAULTS.windowMs
		const maxKeys = this.opts.maxKeys ?? 64
		const seed = (target: Map<string, LedgerEntry[]>, src?: Record<string, LedgerEntry[]>) => {
			if (!src) return
			const entries = Object.entries(src)
				.map(([k, v]) => {
					const live = (Array.isArray(v) ? v : []).filter(
						(e) =>
							e &&
							typeof e.at === 'number' &&
							e.at > cutoff &&
							typeof e.cost === 'number' &&
							e.cost > 0
					)
					const latest = live.reduce((m, e) => Math.max(m, e.at), Number.NEGATIVE_INFINITY)
					return { k, live, latest }
				})
				.filter((e) => e.live.length > 0)
				// Keep the most recently used scopes when the bound is hit, so the
				// retained ledger is the conservative (most active) subset.
				.sort((a, b) => b.latest - a.latest)
			for (const { k, live } of entries) {
				if (target.size >= maxKeys) break
				target.set(k, live)
			}
		}
		seed(m.projectHits, parsed.projectHits)
		seed(m.principalHits, parsed.principalHits)
		if (parsed.cooldowns)
			for (const [k, v] of Object.entries(parsed.cooldowns)) {
				if (typeof v === 'number' && v > now) m.cooldowns.set(k, v)
			}
	}
	private persist(): void {
		const m = this.maps()
		this.host.set(
			this.storageKey,
			JSON.stringify({
				projectHits: Object.fromEntries(m.projectHits),
				principalHits: Object.fromEntries(m.principalHits),
				cooldowns: Object.fromEntries(m.cooldowns),
			})
		)
	}
	private snapshotState(): string {
		const m = this.maps()
		return JSON.stringify({ p: [...m.projectHits], u: [...m.principalHits], c: [...m.cooldowns] })
	}
	private restoreState(snap: string): void {
		const m = this.maps()
		const parsed = JSON.parse(snap) as {
			p: [string, LedgerEntry[]][]
			u: [string, LedgerEntry[]][]
			c: [string, number][]
		}
		m.projectHits.clear()
		m.principalHits.clear()
		m.cooldowns.clear()
		for (const [k, v] of parsed.p) m.projectHits.set(k, v)
		for (const [k, v] of parsed.u) m.principalHits.set(k, v)
		for (const [k, v] of parsed.c) m.cooldowns.set(k, v)
	}
	/** Attach a script lock when the host constructed the store without one
	 * (factory wiring convenience; an explicitly supplied lock is kept). */
	attachLedgerLock(lock: SheetsLedgerLock): void {
		if (!this.opts.lock) this.opts.lock = lock
	}
	/** Run `fn` under the optional script lock (short ledger critical section).
	 * Re-entrant for the same store instance: an outer `withLedgerLock` (e.g.
	 * the coordinator wrapping reserve) and the store's own nested call share
	 * one acquisition and one release. */
	withLedgerLock<T>(fn: () => T): T {
		const lock = this.opts.lock
		if (!lock) return fn()
		if (this.lockDepth > 0) {
			this.lockDepth++
			try {
				return fn()
			} finally {
				this.lockDepth--
			}
		}
		const acquired = lock.tryLock(this.opts.lockTimeoutMs ?? 30_000)
		if (!acquired)
			throw new SheetsError(
				'QUOTA',
				'Sheets admission ledger lock busy; retry shortly.',
				{},
				'safe-retry',
				{
					definiteUncommitted: true,
					retryAfterMs: SHEETS_SCHEDULER_DEFAULTS.backoffBaseMs,
				}
			)
		this.lockDepth = 1
		try {
			return fn()
		} finally {
			this.lockDepth = 0
			try {
				lock.releaseLock()
			} catch {
				/* best-effort */
			}
		}
	}
	reserve(req: SheetsReserveRequest) {
		return this.withLedgerLock(() => {
			const before = this.snapshotState()
			this.reload(req.now)
			const r = this.mem.reserve(req)
			try {
				this.persist()
			} catch {
				// Fail-closed rollback: never let two invocations share allowance
				// through a lost persist.
				this.restoreState(before)
				return { ok: false as const, retryAfterMs: Math.max(1, SHEETS_SCHEDULER_DEFAULTS.windowMs) }
			}
			return r
		})
	}
	cooldown(req: {
		kind: SheetsRequestKind
		projectKey: string
		principalKey: string
		until: number
	}): void {
		this.withLedgerLock(() => {
			const before = this.snapshotState()
			this.reload(Date.now())
			this.mem.cooldown(req)
			try {
				this.persist()
			} catch {
				this.restoreState(before)
			}
		})
	}
	release(req: {
		reservationId?: string
		kind: SheetsRequestKind
		projectKey: string
		principalKey: string
		cost: number
		now: number
	}): void {
		this.withLedgerLock(() => {
			const before = this.snapshotState()
			this.reload(req.now)
			this.mem.release(req)
			try {
				this.persist()
			} catch {
				this.restoreState(before)
			}
		})
	}
	/** The inner ledger (tests/diagnostics). */
	get memoryStore(): MemorySheetsAdmissionStore {
		return this.mem
	}
}

/** Bounded compatible multi-range read batching (task 3.1). Ranges are
 * grouped only within the same spreadsheet/principal scope and dispatch
 * turn; callers pass a `dispatch` that performs ONE native batch request.
 * Payload limits are checked before batching — oversize groups fall back
 * to independent dispatch by the caller. No snapshot isolation is implied. */
export const SHEETS_MAX_BATCH_RANGES = 100
export const SHEETS_MAX_BATCH_CELLS = 50_000

export function gridRangeCellCount(r: {
	startRowIndex: number
	startColumnIndex: number
	endRowIndex: number
	endColumnIndex: number
}): number {
	return (
		Math.max(0, r.endRowIndex - r.startRowIndex) *
		Math.max(0, r.endColumnIndex - r.startColumnIndex)
	)
}

/** True when ranges may share one native read batch (same scope assumed by
 * the caller; here: bounded count/cells and no empty ranges). */
export function canBatchGridRanges(
	ranges: readonly {
		startRowIndex: number
		startColumnIndex: number
		endRowIndex: number
		endColumnIndex: number
	}[]
): boolean {
	if (ranges.length === 0 || ranges.length > SHEETS_MAX_BATCH_RANGES) return false
	let cells = 0
	for (const r of ranges) {
		cells += gridRangeCellCount(r)
		if (cells > SHEETS_MAX_BATCH_CELLS) return false
	}
	return true
}

/** Non-waiting per-call admission used INSIDE server critical sections.
 * The pre-lock reservation (`reserved`) is the operation's whole budget;
 * every actual Google call consumes one unit from it. Exhaustion NEVER
 * touches the shared ledger from inside the business lock (a store's
 * script-lock update there could release the business lock early): the
 * operation exits the critical section and returns a deferral (before any
 * mutation) or an indeterminate outcome (once a mutation was attempted),
 * so the whole operation retries and re-reads fresh state. */
export interface SheetsCallBudget {
	kind: SheetsRequestKind
	/** Legacy single-pool view retained for diagnostics/back-compat. */
	reserved: number
	used: number
	/** Diagnostics only: charges split by request class. */
	byKind: Record<SheetsRequestKind, { used: number }>
	/** Independent per-kind reservations (harden-sheets-sync-recovery 3.1):
	 * reads and writes draw on separate pools, so exhausting one never
	 * consumes the other. `reservedByKind` is the admission-time split the
	 * operation actually holds; `used` totals charges across kinds. */
	reservedByKind: Record<SheetsRequestKind, number>
	reservationIds?: Partial<Record<SheetsRequestKind, string>>
	projectKey: string
	principalKey: string
	/** Set once a write call has been attempted under this budget: a later
	 * exhaustion can no longer claim the operation is definitely uncommitted. */
	mutationAttempted?: boolean
	/** Unused capacity returned to the shared ledger on operation exit. */
	remainingByKind?: () => Record<SheetsRequestKind, number>
}

export function createSheetsCallBudget(req: {
	kind: SheetsRequestKind
	reserved: number
	/** Explicit per-kind reservation split; defaults to the full amount on
	 * `kind` and 0 elsewhere (legacy single-kind operations). */
	reservedByKind?: Partial<Record<SheetsRequestKind, number>>
	reservationIds?: Partial<Record<SheetsRequestKind, string>>
	projectKey?: string
	principalKey?: string
}): SheetsCallBudget {
	const reservedByKind: Record<SheetsRequestKind, number> = {
		read: Math.max(
			0,
			req.reservedByKind?.read ?? (req.kind === 'read' ? Math.max(1, req.reserved) : 0)
		),
		write: Math.max(
			0,
			req.reservedByKind?.write ?? (req.kind === 'write' ? Math.max(1, req.reserved) : 0)
		),
	}
	const total =
		reservedByKind.read + reservedByKind.write > 0
			? reservedByKind.read + reservedByKind.write
			: Math.max(1, req.reserved)
	return {
		kind: req.kind,
		reserved: total,
		reservedByKind,
		reservationIds: req.reservationIds,
		used: 0,
		byKind: { read: { used: 0 }, write: { used: 0 } },
		projectKey: req.projectKey ?? 'default',
		principalKey: req.principalKey ?? 'default',
	}
}

/** Unused per-kind capacity held by a budget (release-on-exit accounting). */
export function sheetsBudgetRemaining(budget: SheetsCallBudget): Record<SheetsRequestKind, number> {
	return {
		read: Math.max(0, budget.reservedByKind.read - budget.byKind.read.used),
		write: Math.max(0, budget.reservedByKind.write - budget.byKind.write.used),
	}
}

/**
 * Release a budget's unused per-kind capacity back to the shared ledger
 * (harden-sheets-sync-recovery 3.1): operation exit returns what it did
 * not consume, without touching another invocation's reservation. Charged
 * (actually-dispatched) capacity stays consumed.
 */
export function releaseSheetsCallBudget(
	store: SheetsAdmissionStore | null,
	budget: SheetsCallBudget,
	now = Date.now()
): Record<SheetsRequestKind, number> {
	const remaining = sheetsBudgetRemaining(budget)
	// Idempotent: zero the reservation after releasing so a second exit
	// (finally + explicit) cannot double-release.
	budget.reservedByKind.read -= remaining.read
	budget.reservedByKind.write -= remaining.write
	budget.reserved = Math.max(0, budget.reserved - remaining.read - remaining.write)
	if (store && (remaining.read > 0 || remaining.write > 0)) {
		for (const kind of ['read', 'write'] as const) {
			if (remaining[kind] <= 0 || !budget.reservationIds?.[kind]) continue
			store.release({
				reservationId: budget.reservationIds?.[kind],
				kind,
				projectKey: budget.projectKey,
				principalKey: budget.principalKey,
				cost: remaining[kind],
				now,
			})
		}
	}
	return remaining
}

/** Charge one actual Google call against the operation budget, drawing on
 * that KIND's independent reservation (3.1): exhausting reads never
 * consumes write capacity and vice versa. Exhaustion throws QUOTA
 * (definite uncommitted, retryable hint) before any mutation was
 * attempted, or INDETERMINATE once a write call was attempted (the caller
 * must reconcile rather than assume nothing applied). The reservation was
 * already taken from the shared ledger at admission; `store`/`now`/
 * `limits` are retained for API compatibility and are intentionally not
 * used for a nested ledger reservation. */
export function chargeSheetsCall(
	_store: SheetsAdmissionStore | null,
	budget: SheetsCallBudget,
	_now: number,
	_limits?: { perPrincipalPerMinute: number; perProjectPerMinute: number },
	kind: SheetsRequestKind = budget.kind,
	countsAsMutation: boolean = kind === 'write'
): void {
	// Back-compat: budgets minted before per-kind reservations have no
	// reservedByKind — treat the legacy single pool as the operation kind.
	const reservedByKind = budget.reservedByKind ?? {
		read: budget.kind === 'read' ? budget.reserved : 0,
		write: budget.kind === 'write' ? budget.reserved : 0,
	}
	budget.reservedByKind = reservedByKind
	if (budget.byKind[kind].used >= reservedByKind[kind]) {
		const afterMutation = budget.mutationAttempted === true
		if (afterMutation)
			throw new SheetsError(
				'INDETERMINATE',
				`Sheets operation exceeded its reserved ${kind} admission budget after a write was attempted (reserved ${reservedByKind[kind]}); reconcile before retrying.`,
				{ operation: 'admission' },
				'indeterminate'
			)
		throw new SheetsError(
			'QUOTA',
			`Sheets quota admission budget exhausted before mutation (${kind} budget ${reservedByKind[kind]}); exit and retry the whole operation after the delay.`,
			{ operation: 'admission' },
			'safe-retry',
			{
				retryAfterMs: SHEETS_SCHEDULER_DEFAULTS.backoffBaseMs,
				definiteUncommitted: true,
			}
		)
	}
	budget.used++
	budget.byKind[kind].used++
	if (countsAsMutation && kind === 'write') budget.mutationAttempted = true
}

/** Wrap a SheetsTransport so EVERY actual method call (discovery, reads,
 * metadata lifecycle, writes, batch) charges the operation budget via
 * `charge` before dispatch. Used by server handlers inside the critical
 * section (non-waiting) and available to browser custom transports.
 * The wrapper preserves the `sheetsScheduled` marker when the inner
 * transport carries it, so provider helpers never double-retry. */
export function withSheetsCallAdmission<T extends object>(
	transport: T,
	charge: (kind: SheetsRequestKind) => void
): T {
	const READ_METHODS = new Set([
		'getSpreadsheetMetadata',
		'readGridValues',
		'readGridValuesBatch',
		'readByMetadata',
		'findRowMetadata',
	])
	const WRITE_METHODS = new Set([
		'updateByMetadata',
		'appendToTable',
		'createRowMetadata',
		'deleteRowMetadata',
	])
	// Prototype-chain wrapper: class-instance transports keep their prototype
	// properties/getters; only the known transport methods are shadowed with
	// charging wrappers (bound to the inner transport's own `this`).
	const wrapped = Object.create(transport) as Record<string, unknown>
	for (const name of [...READ_METHODS, ...WRITE_METHODS]) {
		const orig = (transport as Record<string, unknown>)[name]
		if (typeof orig !== 'function') continue
		const kind: SheetsRequestKind = READ_METHODS.has(name) ? 'read' : 'write'
		wrapped[name] = async (...args: unknown[]) => {
			charge(kind)
			return (orig as (...a: unknown[]) => Promise<unknown>).apply(transport, args)
		}
	}
	return wrapped as T
}

/** Mark a (custom) transport as scheduler-owned so provider helpers skip
 * their own retry loop — for transports wrapped via `scheduleSheetsCall`
 * or `withSheetsCallAdmission`. Returns the same transport, mutated only
 * by the marker property. */
export function markSheetsTransportScheduled<T extends object>(
	transport: T
): T & { sheetsScheduled: true } {
	;(transport as { sheetsScheduled?: unknown }).sheetsScheduled = true
	return transport as T & { sheetsScheduled: true }
}
