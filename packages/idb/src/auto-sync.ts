// `@linq.ts/idb/cache-auto` — optional automatic synchronization for the
// browser cached store (add-auto-cache-sync). A thin orchestrator over the
// store's explicit pull()/push()/sync()/recoverDurable(): it never touches a
// transport directly, inherits the partition lock/generation/candidate
// rules unchanged, never resolves conflicts implicitly, and runs only in
// the cross-tab leader (reusing the store's `CacheCoordination`).

import type {
	BrowserCachedStore,
	CacheCoordination,
	CacheStatusSnapshot,
	PullOutcome,
	PushOutcome,
} from './cache-store'

export interface AutoSyncOptions {
	/** Run a sync on start (default true). */
	startup?: boolean
	/** Interval polling period in ms; disabled by default. */
	intervalMs?: number
	/** Debounce delay (ms) for a push scheduled after local writes via the status subscription. */
	debounceMs?: number
	/** Host-supplied invalidation hints (SSE/WebSocket/EventSource-shaped). */
	subscribeInvalidations?: (signal: () => void) => (() => void) | undefined
	/** Event target for online/offline/visibilitychange (defaults to globalThis when it has addEventListener). */
	events?: {
		addEventListener(type: string, fn: () => void): void
		removeEventListener(type: string, fn: () => void): void
	}
	/** Visibility predicate (defaults to `navigator.visibilityState !== 'hidden'` when present). */
	isVisible?: () => boolean
	/** Online predicate (defaults to `navigator.onLine !== false` when present). */
	isOnline?: () => boolean
	/** Backoff base delay in ms (default 1000). */
	backoffBaseMs?: number
	/** Backoff cap in ms (default 30000). */
	backoffCapMs?: number
	/** Injectable randomness in [0,1) for backoff jitter. */
	random?: () => number
	/** Injectable timers (defaults to global setTimeout/clearTimeout). */
	setTimeout?: (fn: () => void, ms: number) => unknown
	clearTimeout?: (handle: unknown) => void
	setInterval?: (fn: () => void, ms: number) => unknown
	clearInterval?: (handle: unknown) => void
	/** Injectable coordination seam override (tests); defaults to the store's. */
	coordination?: CacheCoordination
	/** Called with the last sync error after a failure (status also records it). */
	onError?: (error: unknown) => void
}

export interface AutoSyncHandle {
	/** Idempotent: stopping cancels timers/listeners; an in-flight sync settles. */
	stop(): void
	/** Alias of stop(). */
	dispose(): void
	readonly stopped: boolean
	readonly isLeader: boolean
	/** Current RAM backoff attempt counter (0 after success). */
	readonly backoffAttempt: number
	/** Coalesced trigger: schedule a sync for the active partition now. */
	trigger(): void
	/** Await the in-flight sync (if any) incl. one coalesced follow-up. */
	whenIdle(): Promise<void>
}

interface SyncResult {
	pull?: PullOutcome
	push?: PushOutcome
	error?: unknown
	reconciliationRequired?: boolean
	barrier?: boolean
}

function defaultEvents(): AutoSyncOptions['events'] | undefined {
	const g = globalThis as { addEventListener?: unknown; removeEventListener?: unknown }
	return typeof g.addEventListener === 'function' && typeof g.removeEventListener === 'function'
		? (globalThis as unknown as NonNullable<AutoSyncOptions['events']>)
		: undefined
}
function defaultVisible(): boolean {
	const nav = (globalThis as { navigator?: { visibilityState?: string } }).navigator
	return nav?.visibilityState !== 'hidden'
}
function defaultOnline(): boolean {
	const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator
	return nav?.onLine !== false
}
function unref(handle: unknown): void {
	;(handle as { unref?: () => void } | null)?.unref?.()
}
/** Backoff delay for an attempt: min(cap, base*2^attempt) with jitter in [0.5,1). */
export function autoSyncBackoffDelay(attempt: number, options: AutoSyncOptions = {}): number {
	const baseMs = Math.max(0, options.backoffBaseMs ?? 1000)
	const capMs = Math.max(baseMs, options.backoffCapMs ?? 30000)
	const random = options.random ?? (() => Math.random())
	const exp = Math.min(capMs, baseMs * 2 ** attempt)
	return exp === 0 ? 0 : Math.round(exp * (0.5 + random() * 0.5))
}

const liveByStore = new WeakMap<object, AutoSyncHandle>()
/**
 * Start automatic sync for `store`. Starting twice on the same store returns
 * the same handle (no duplicate subscriptions).
 */
export function startAutoSync(
	store: BrowserCachedStore,
	options: AutoSyncOptions = {}
): AutoSyncHandle {
	const existing = liveByStore.get(store)
	if (existing && !existing.stopped) return existing
	const coordination: CacheCoordination = options.coordination ?? store.__coordination
	const events = options.events ?? defaultEvents()
	const isVisible = options.isVisible ?? defaultVisible
	const isOnline = options.isOnline ?? defaultOnline
	const random = options.random ?? (() => Math.random())
	const setTimeoutFn = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
	const clearTimeoutFn = options.clearTimeout ?? ((h) => clearTimeout(h as never))
	const setIntervalFn = options.setInterval ?? ((fn, ms) => setInterval(fn, ms))
	const clearIntervalFn = options.clearInterval ?? ((h) => clearInterval(h as never))
	const baseMs = Math.max(0, options.backoffBaseMs ?? 1000)
	const capMs = Math.max(baseMs, options.backoffCapMs ?? 30000)
	const delayFor = (a: number) =>
		autoSyncBackoffDelay(a, { backoffBaseMs: baseMs, backoffCapMs: capMs, random })

	let stopped = false
	let leader = false
	let leaderPartition: string | null = null
	let leaderToken = 0
	let inFlight: Promise<void> | null = null
	let dirty = false
	let attempt = 0
	let backoffTimer: unknown = null
	let debounceTimer: unknown = null
	let intervalTimer: unknown = null
	let releaseLeader: (() => void) | null = null
	let unsubInvalidations: (() => void) | undefined
	let unsubStatus: (() => void) | undefined
	const paused = () => stopped || !isVisible() || !isOnline()
	const leaderKeyFor = (partition: string) => `linq-cache-sync-leader:${partition}`

	/**
	 * Retry state is bound to the (partition, leadership generation) that
	 * produced the failure (4.1): a late failure after a POV switch or
	 * leadership loss schedules NO retry for the newly active partition,
	 * and a late success never resets the new partition's attempt counter.
	 */
	function scheduleBackoffFor(binding: { partition: string; token: number }): void {
		if (stopped || backoffTimer != null) return
		if (binding.partition !== store.partition || binding.token !== leaderToken) return
		if (!leader || leaderPartition !== binding.partition) return
		const delay = delayFor(attempt)
		attempt++
		const boundPartition = binding.partition
		const boundToken = binding.token
		backoffTimer = setTimeoutFn(() => {
			backoffTimer = null
			// The timer fires only for its originating partition/generation;
			// otherwise it is a stale retry and settles silently.
			if (boundPartition !== store.partition || boundToken !== leaderToken) return
			trigger()
		}, delay)
		unref(backoffTimer)
	}
	function scheduleBackoff(): void {
		scheduleBackoffFor({ partition: store.partition, token: leaderToken })
	}
	async function runOnce(partition: string): Promise<SyncResult> {
		if (store.partition !== partition) return {}
		// Durable recovery first (task 0.2): startup/takeover recover the
		// journaled submission (exact request ID/payload/cursor) before work.
		let recovered: PushOutcome | null = null
		try {
			recovered = await store.recoverDurable(partition)
		} catch (e) {
			return { error: e }
		}
		if (recovered?.status === 'reconciliation-required')
			return { push: recovered, reconciliationRequired: true }
		if (store.partition !== partition) return {}
		const status = await store.getStatus(partition).catch(() => undefined)
		if (status?.durableState === 'reconciliation-required') return { reconciliationRequired: true }
		if (status?.conflictPending || status?.resetRequired) return { barrier: true }
		try {
			const r = await store.sync(partition)
			if (
				r.pull.status === 'conflicted' ||
				r.pull.status === 'reset-required' ||
				r.push.status === 'refused' ||
				r.push.status === 'reconciliation-required'
			)
				return {
					pull: r.pull,
					push: r.push,
					reconciliationRequired: r.push.status === 'reconciliation-required',
				}
			if (r.push.status === 'noop') {
				const pend = await store.pendingChanges(partition).catch(() => [])
				if (pend.length > 0) {
					const p2 = await store.push(partition)
					return {
						pull: r.pull,
						push: p2,
						reconciliationRequired: p2.status === 'reconciliation-required',
					}
				}
			}
			return { pull: r.pull, push: r.push }
		} catch (e) {
			return { error: e }
		}
	}
	function finishRun(result: SyncResult, binding?: { partition: string; token: number }): void {
		// A completion from a superseded partition/leadership generation
		// settles against its ORIGINAL partition: it must not schedule a
		// retry, reset the attempt counter, or clear timers belonging to
		// the currently active partition (4.1).
		if (binding) {
			if (binding.partition !== store.partition || binding.token !== leaderToken) {
				if (result.error != null) options.onError?.(result.error)
				return
			}
			if (!leader || leaderPartition !== binding.partition) {
				if (result.error != null) options.onError?.(result.error)
				return
			}
		}
		if (result.error != null) {
			options.onError?.(result.error)
			if (binding) scheduleBackoffFor(binding)
			else scheduleBackoff()
		} else if (
			result.barrier ||
			result.reconciliationRequired ||
			result.pull?.status === 'reset-required'
		) {
			// NO backoff timer: conflict/reset/reconciliation are terminal barriers.
			// Automation resumes only on a new trigger after explicit resolution
			// (resolve()/redownload()/discardDurableSubmission() + status clear).
			attempt = 0
			if (backoffTimer != null) {
				clearTimeoutFn(backoffTimer)
				backoffTimer = null
			}
		} else {
			attempt = 0
			if (backoffTimer != null) {
				clearTimeoutFn(backoffTimer)
				backoffTimer = null
			}
		}
	}
	function launch(): void {
		if (
			stopped ||
			inFlight ||
			!leader ||
			leaderPartition !== store.partition ||
			paused() ||
			store.syncInFlight(store.partition)
		)
			return
		const partition = store.partition
		const binding = { partition, token: leaderToken }
		inFlight = (async () => {
			const result = await runOnce(partition)
			inFlight = null
			finishRun(result, binding)
			if (
				!stopped &&
				dirty &&
				leader &&
				leaderPartition === store.partition &&
				!paused() &&
				!store.syncInFlight(store.partition)
			) {
				dirty = false
				launch()
				return
			}
			dirty = false
		})()
	}
	function trigger(): void {
		if (stopped) return
		if (leaderPartition !== store.partition) {
			// POV switched: re-elect for the new partition; this trigger applies
			// to the new active partition once leadership is acquired.
			electForActivePartition()
			dirty = true
			return
		}
		if (inFlight) {
			dirty = true
			return
		}
		if (!leader || leaderPartition !== store.partition) {
			dirty = true
			return
		}
		// A manual pull()/push()/sync() in progress satisfies this trigger:
		// do not queue a duplicate run behind it.
		if (store.syncInFlight(store.partition)) return
		if (paused()) return
		launch()
	}

	function acquireLeadership(): void {
		if (stopped) return
		const partition = store.partition
		const token = ++leaderToken
		let release!: () => void
		const gate = new Promise<void>((r) => {
			release = r
		})
		releaseLeader = release
		leaderPartition = partition
		// Long-held lock on the leader key FOR THIS PARTITION: first tab wins;
		// close/crash (or stop/POV-switch release) lets the next tab take over.
		const held = coordination.withLock(leaderKeyFor(partition), async () => {
			if (token !== leaderToken || leaderPartition !== partition || stopped) return
			// Takeover-only durable ownership bump, under the store partition
			// lock and bound to this partition (never on every run). Leadership
			// is not advertised until the bump settles so a trigger cannot race
			// recovery/takeover.
			await store.takeoverDurable(partition).catch(() => undefined)
			if (token !== leaderToken || leaderPartition !== partition || stopped) return
			leader = true
			if (dirty) trigger()
			try {
				await gate
			} finally {
				if (token === leaderToken) leader = false
			}
		})
		held.catch(() => undefined)
	}
	function releaseLeadership(): void {
		leaderToken++
		releaseLeader?.()
		releaseLeader = null
		leader = false
		leaderPartition = null
	}
	function electForActivePartition(): void {
		if (stopped) return
		if (leaderPartition === store.partition) return
		releaseLeadership()
		// Drop timers bound to the previous partition.
		if (backoffTimer != null) {
			clearTimeoutFn(backoffTimer)
			backoffTimer = null
		}
		if (debounceTimer != null) {
			clearTimeoutFn(debounceTimer)
			debounceTimer = null
		}
		attempt = 0
		// No auto-trigger on POV switch: subsequent real triggers target the new
		// partition; an in-flight run for the old partition settles on its own.
		dirty = false
		acquireLeadership()
	}
	function onOnline(): void {
		trigger()
	}
	function onOffline(): void {
		if (debounceTimer != null) {
			clearTimeoutFn(debounceTimer)
			debounceTimer = null
		}
	}
	function onVisibility(): void {
		if (isVisible()) trigger()
	}
	const lastPendingRevisionByPart = new Map<string, number>()
	function onStatusChanged(status: CacheStatusSnapshot): void {
		// POV binding: leadership follows the active partition. A status
		// notification for the active partition whose identity differs from
		// the leadership partition means setPOV happened — re-elect.
		if (
			status.partition === store.partition &&
			leaderPartition !== null &&
			leaderPartition !== status.partition
		) {
			electForActivePartition()
			return
		}
		if (status.partition !== store.partition) return
		// Debounce only on a genuine local write (pendingRevision advanced),
		// never on pull/status-only notifications, while backoff is pending, or
		// right after a recorded error — backoff keeps retrying itself.
		const rev = status.pendingRevision ?? 0
		const seen = lastPendingRevisionByPart.get(status.partition) ?? 0
		if (rev <= seen) return
		lastPendingRevisionByPart.set(status.partition, rev)
		if (
			status.conflictPending ||
			status.resetRequired ||
			status.durableState === 'reconciliation-required'
		)
			return
		if (options.debounceMs == null) return
		if (backoffTimer != null) return
		if (status.lastError != null && status.lastSyncAt != null) return
		if (status.pendingCount <= 0) return
		if (debounceTimer != null) clearTimeoutFn(debounceTimer)
		debounceTimer = setTimeoutFn(
			() => {
				debounceTimer = null
				trigger()
			},
			Math.max(0, options.debounceMs)
		)
		unref(debounceTimer)
	}
	function onInvalidate(): void {
		trigger()
	}
	const handle: AutoSyncHandle = {
		get stopped() {
			return stopped
		},
		get isLeader() {
			return leader && leaderPartition === store.partition
		},
		get backoffAttempt() {
			return attempt
		},
		trigger,
		async whenIdle() {
			while (inFlight) await inFlight.catch(() => undefined)
		},
		stop() {
			if (stopped) return
			stopped = true
			events?.removeEventListener('online', onOnline)
			events?.removeEventListener('offline', onOffline)
			events?.removeEventListener('visibilitychange', onVisibility)
			unsubInvalidations?.()
			unsubStatus?.()
			if (intervalTimer != null) clearIntervalFn(intervalTimer)
			if (debounceTimer != null) clearTimeoutFn(debounceTimer)
			if (backoffTimer != null) clearTimeoutFn(backoffTimer)
			intervalTimer = debounceTimer = backoffTimer = null
			releaseLeadership()
			liveByStore.delete(store)
		},
		dispose() {
			this.stop()
		},
	}
	liveByStore.set(store, handle)
	events?.addEventListener('online', onOnline)
	events?.addEventListener('offline', onOffline)
	events?.addEventListener('visibilitychange', onVisibility)
	unsubStatus = store.subscribeStatus(onStatusChanged)
	if (options.subscribeInvalidations) {
		const unsub = options.subscribeInvalidations(onInvalidate)
		unsubInvalidations = typeof unsub === 'function' ? unsub : undefined
	}
	if (options.intervalMs != null && options.intervalMs > 0) {
		intervalTimer = setIntervalFn(() => trigger(), options.intervalMs)
		unref(intervalTimer)
	}
	if (options.startup !== false) dirty = true
	acquireLeadership()
	return handle
}
