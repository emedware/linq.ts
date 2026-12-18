// `@linq.ts/core/durable-batches` — provider-neutral durable client batch
// executor contracts (add-durable-client-batches, task 1.1).
//
// Persist an immutable serialized submission BEFORE any network dispatch,
// then drive it through prepared -> possibly-sent ->
// acknowledged-awaiting-application -> completed, with
// reconciliation-required for uncertain outcomes that cannot be safely
// replayed. This module's graph is only cache-sync/runtime contracts: it
// imports no IndexedDB, provider, driver, or server code. The IndexedDB
// journal lives in `@linq.ts/idb/durable-batches`; the cached store
// (`@linq.ts/idb/cache`) integrates it internally.
//
// Credentials are NEVER serialized: handlers resolve fresh auth at
// execution time for the envelope's original scope. A scope identity is
// not authorization.

/** Current journal envelope version. Older/unsupported versions are retained as recovery-required. */
export const DURABLE_BATCH_ENVELOPE_VERSION = 1

export type DurableBatchState =
	| 'prepared'
	| 'possibly-sent'
	| 'acknowledged-awaiting-application'
	| 'completed'
	| 'reconciliation-required'

export interface DurableBatchScope {
	/** Endpoint identity (URL or logical endpoint id). Not authorization. */
	endpoint: string
	storeId?: string
	pov?: string
	/** Authenticated identity label (never a credential). */
	principal?: string
	schemaGeneration?: string
	/** Reference cursor the submission was built against, if any. */
	referenceCursor?: string | null
	/** Server-issued replay epoch at preparation, if negotiated. */
	replayEpoch?: number
	replayToken?: string
}

/**
 * Immutable persisted submission. `payloadJson` is the exact serialized
 * operation bytes; replay (when supported) resends them verbatim.
 * `meta` is consumer-owned serializable bookkeeping (e.g. submitted local
 * generations, insertion IDs) frozen at preparation.
 */
export interface DurableBatchEnvelope {
	version: number
	requestId: string
	/** Allowlisted operation kind, resolved against the registry at execution. */
	operationKind: string
	scope: DurableBatchScope
	payloadJson: string
	meta?: unknown
	state: DurableBatchState
	/** Persisted ownership generation (cross-tab stale-owner guard). */
	ownerGeneration: number
	/** Monotonic attempt counter (diagnostics). */
	attempts: number
	/** Terminal result JSON once acknowledged-but-not-yet-applied / completed. */
	resultJson?: string
	/** Set when the outcome is uncertain and cannot be auto-replayed. */
	reconciliationNote?: string
	preparedAt: number
	updatedAt: number
}

export interface DurableBatchPrepareInput {
	requestId: string
	operationKind: string
	scope: DurableBatchScope
	/** Serializable payload. Functions/credentials are rejected by validation. */
	payload: unknown
	meta?: unknown
	now?: number
}

export function serializeDurablePayload(payload: unknown): string {
	if (payload === undefined) throw new Error('durable-batch payload must not be undefined.')
	const seen = new Set<object>()
	const walk = (v: unknown): void => {
		if (v === null) return
		const t = typeof v
		if (t === 'function' || t === 'symbol' || t === 'bigint')
			throw new Error('durable-batch payload must be serializable (no functions).')
		if (t === 'object') {
			const o = v as object
			if (seen.has(o)) throw new Error('durable-batch payload must be acyclic.')
			seen.add(o)
			for (const child of Object.values(v as Record<string, unknown>)) walk(child)
			seen.delete(o)
		}
	}
	walk(payload)
	let json: string | undefined
	try {
		json = JSON.stringify(payload)
	} catch (e) {
		throw new Error(`durable-batch payload must be serializable (${(e as Error).message}).`)
	}
	if (typeof json !== 'string') throw new Error('durable-batch payload must be serializable.')
	if (new TextEncoder().encode(json).byteLength > DURABLE_BATCH_MAX_PAYLOAD_BYTES)
		throw new Error('durable-batch payload exceeds size bound (1 MiB).')
	return json
}

export function createDurableBatchEnvelope(input: DurableBatchPrepareInput): DurableBatchEnvelope {
	if (!input.requestId) throw new Error('durable-batch preparation requires a requestId.')
	if (!input.operationKind) throw new Error('durable-batch preparation requires an operationKind.')
	if (!input.scope?.endpoint) throw new Error('durable-batch preparation requires scope.endpoint.')
	const now = input.now ?? Date.now()
	return {
		version: DURABLE_BATCH_ENVELOPE_VERSION,
		requestId: input.requestId,
		operationKind: input.operationKind,
		scope: { ...input.scope },
		payloadJson: serializeDurablePayload(input.payload),
		meta: input.meta,
		state: 'prepared',
		ownerGeneration: 0,
		attempts: 0,
		preparedAt: now,
		updatedAt: now,
	}
}

/** Maximum persisted payload/result bytes (design risk bound). */
export const DURABLE_BATCH_MAX_PAYLOAD_BYTES = 1_048_576
export const DURABLE_BATCH_MAX_RESULT_BYTES = 1_048_576
const DURABLE_BATCH_STATES: ReadonlySet<string> = new Set([
	'prepared',
	'possibly-sent',
	'acknowledged-awaiting-application',
	'completed',
	'reconciliation-required',
])
/** Envelope fields a transition patch MUST NOT modify (immutable submission). */
export const DURABLE_BATCH_IMMUTABLE_FIELDS: readonly string[] = [
	'version',
	'requestId',
	'operationKind',
	'scope',
	'payloadJson',
	'meta',
	'preparedAt',
]
export function validateDurableBatchEnvelope(e: unknown): asserts e is DurableBatchEnvelope {
	const v = e as DurableBatchEnvelope | null
	if (
		v == null ||
		typeof v !== 'object' ||
		typeof v.requestId !== 'string' ||
		!v.requestId ||
		typeof v.operationKind !== 'string' ||
		!v.operationKind ||
		typeof v.payloadJson !== 'string' ||
		v.scope == null ||
		typeof (v.scope as DurableBatchScope).endpoint !== 'string'
	)
		throw new Error('invalid durable-batch envelope.')
	if (typeof v.state !== 'string' || !DURABLE_BATCH_STATES.has(v.state))
		throw new Error(`invalid durable-batch envelope: unknown state '${String(v.state)}'.`)
	if (typeof v.version !== 'number' || !Number.isInteger(v.version) || v.version < 1)
		throw new Error(
			`invalid durable-batch envelope: version must be a positive integer, found '${String(v.version)}'.`
		)
	if (new TextEncoder().encode(v.payloadJson).byteLength > DURABLE_BATCH_MAX_PAYLOAD_BYTES)
		throw new Error('invalid durable-batch envelope: payload exceeds size bound.')
	if (
		v.resultJson !== undefined &&
		new TextEncoder().encode(v.resultJson).byteLength > DURABLE_BATCH_MAX_RESULT_BYTES
	)
		throw new Error('invalid durable-batch envelope: result exceeds size bound.')
}

export function isSupportedDurableEnvelope(e: DurableBatchEnvelope): boolean {
	return e.version === DURABLE_BATCH_ENVELOPE_VERSION
}

/**
 * Transactional journal storage seam. Implementations (e.g. the IDB
 * journal) must guarantee:
 *  - `prepare` commits atomically and rejects duplicate request IDs;
 *  - `transition` is conditional on the expected state AND owner
 *    generation (stale owners cannot ack after takeover);
 *  - `acknowledge` runs `apply` inside the SAME native transaction as the
 *    journal completion mark, so consumer changes and journal completion
 *    commit or roll back together. Network I/O never runs inside it.
 */
export interface DurableBatchStorage {
	prepare(envelope: DurableBatchEnvelope): Promise<void>
	get(requestId: string): Promise<DurableBatchEnvelope | null>
	list(scope?: Partial<DurableBatchScope>): Promise<DurableBatchEnvelope[]>
	transition(
		requestId: string,
		expect: { state?: DurableBatchState; ownerGeneration?: number },
		patch: Partial<DurableBatchEnvelope>,
		now?: number
	): Promise<DurableBatchEnvelope>
	acknowledge<T>(
		requestId: string,
		expect: { state?: DurableBatchState; ownerGeneration?: number },
		apply: () => Promise<T> | T,
		completion?: Partial<DurableBatchEnvelope>
	): Promise<T>
	cleanup(terminalBefore: number): Promise<number>
	remove(requestId: string): Promise<void>
}

/**
 * Executor supplied by the caller at execution time. `resolveAuth` MUST
 * return fresh credentials for the envelope's original scope (or throw to
 * pause for reauthentication); credentials are never read from the journal.
 */
export interface DurableBatchExecutor<Payload = unknown, Result = unknown> {
	operationKind: string
	/** True only when re-dispatching the exact payload is safe (endpoint dedups). */
	replaySafe: boolean
	resolveAuth(envelope: DurableBatchEnvelope): Promise<unknown> | unknown
	dispatch(payload: Payload, auth: unknown, envelope: DurableBatchEnvelope): Promise<Result>
	/**
	 * Optional outcome query for uncertain submissions. Returning a result
	 * resolves the outcome WITHOUT dispatching. Returning `null` means the
	 * outcome is STILL UNKNOWN (temporary uncertainty): the record stays
	 * possibly-sent for later lookup when this hook exists, and the
	 * executor dispatches ONLY when `replaySafe` is true. Throwing
	 * `DurableOutcomeExpiredError` signals TERMINAL expiry/scope rejection
	 * — only then is the record marked reconciliation-required. Any other
	 * throw is a temporary lookup failure and retains the record. (null
	 * never means "safe to resend".)
	 */
	queryOutcome?(envelope: DurableBatchEnvelope, auth: unknown): Promise<Result | null>
	validate?(payloadJson: string): Payload
	serializeResult?(result: Result): string
	parseResult?(resultJson: string): Result
}

/**
 * Terminal outcome expiry/scope rejection signalled by `queryOutcome`
 * (harden-sheets-sync-recovery 2.1): the executor marks the record
 * reconciliation-required — distinct from a verified result, temporary
 * uncertainty (`null`/other throws retain possibly-sent), and replay.
 */
export class DurableOutcomeExpiredError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'DurableOutcomeExpiredError'
	}
}

/** Allowlisted operation registry; handlers are recreated after reload. */
export class DurableBatchRegistry {
	private readonly byKind = new Map<string, DurableBatchExecutor>()
	register(executor: DurableBatchExecutor): this {
		if (!executor.operationKind)
			throw new Error('durable-batch executor requires an operationKind.')
		this.byKind.set(executor.operationKind, executor)
		return this
	}
	get(kind: string): DurableBatchExecutor | undefined {
		return this.byKind.get(kind)
	}
	kinds(): string[] {
		return [...this.byKind.keys()]
	}
}

export type DurableBatchOutcome<Result = unknown> =
	| { status: 'completed'; envelope: DurableBatchEnvelope; result: Result }
	| { status: 'acknowledged'; envelope: DurableBatchEnvelope; result: Result }
	| {
			status: 'reconciliation-required'
			envelope: DurableBatchEnvelope
			result?: Result
			note: string
	  }
	| { status: 'cancelled'; envelope: DurableBatchEnvelope; note: string }

export interface DurableBatchExecutorOptions {
	storage: DurableBatchStorage
	registry: DurableBatchRegistry
	withLock?: <T>(key: string, fn: () => Promise<T>) => Promise<T>
	now?: () => number
	ownerGeneration?: number
}

const TERMINAL: ReadonlySet<DurableBatchState> = new Set(['completed'])

/**
 * Durable executor state machine: prepare (persist) -> possibly-sent
 * (persist) -> dispatch -> acknowledge. Persistence failure prevents
 * dispatch; a dispatch failure after the possibly-sent mark leaves the
 * outcome uncertain — recovery replays only when the executor declares
 * `replaySafe` (or a queryOutcome resolves it), otherwise
 * reconciliation-required. Cancellation is local only; it never implies
 * remote rollback.
 */
export class DurableBatchExecutorImpl {
	private readonly storage: DurableBatchStorage
	private readonly registry: DurableBatchRegistry
	private readonly withLock: DurableBatchExecutorOptions['withLock']
	private readonly now: () => number
	readonly ownerGeneration: number
	constructor(options: DurableBatchExecutorOptions) {
		this.storage = options.storage
		this.registry = options.registry
		this.withLock = options.withLock
		this.now = options.now ?? Date.now
		this.ownerGeneration = options.ownerGeneration ?? 1
	}
	private lock<T>(envelope: DurableBatchEnvelope, fn: () => Promise<T>): Promise<T> {
		const key = `${envelope.scope.endpoint}\u0000${envelope.scope.storeId ?? ''}\u0000${envelope.scope.pov ?? ''}\u0000${envelope.requestId}`
		return this.withLock ? this.withLock(key, fn) : fn()
	}
	private executorFor(envelope: DurableBatchEnvelope): DurableBatchExecutor {
		const ex = this.registry.get(envelope.operationKind)
		if (!ex)
			throw new Error(
				`durable-batch operation kind '${envelope.operationKind}' is not registered; refusing to dispatch.`
			)
		return ex
	}
	private async markReconciliation(
		envelope: DurableBatchEnvelope,
		note: string
	): Promise<DurableBatchEnvelope> {
		if (envelope.state === 'reconciliation-required') return envelope
		return this.storage.transition(
			envelope.requestId,
			{ state: envelope.state, ownerGeneration: envelope.ownerGeneration },
			{ state: 'reconciliation-required', reconciliationNote: note },
			this.now()
		)
	}
	/**
	 * Take ownership of a record: bump its persisted ownerGeneration to
	 * ours (or +1 beyond the stored value when ours is not ahead). Any
	 * other executor holding the old generation then fails conditional
	 * transitions/acknowledgements as a stale owner.
	 */
	async takeover(requestId: string): Promise<DurableBatchEnvelope> {
		const envelope = await this.storage.get(requestId)
		if (!envelope) throw new Error(`durable-batch '${requestId}' not found.`)
		const gen = Math.max(this.ownerGeneration, envelope.ownerGeneration + 1)
		return this.storage.transition(
			requestId,
			{ state: envelope.state, ownerGeneration: envelope.ownerGeneration },
			{ ownerGeneration: gen },
			this.now()
		)
	}
	/** Persist the frozen submission. Throws (and sends nothing) on storage failure. */
	async prepare(input: DurableBatchPrepareInput): Promise<DurableBatchEnvelope> {
		const envelope = createDurableBatchEnvelope({ ...input, now: input.now ?? this.now() })
		await this.storage.prepare(envelope)
		return envelope
	}
	async execute<Result = unknown>(requestId: string): Promise<DurableBatchOutcome<Result>> {
		const envelope = await this.storage.get(requestId)
		if (!envelope) throw new Error(`durable-batch '${requestId}' not found.`)
		return this.dispatchEnvelope<Result>(envelope)
	}
	private parse<Result>(envelope: DurableBatchEnvelope): Result {
		if (envelope.resultJson === undefined) return undefined as Result
		const executor = this.registry.get(envelope.operationKind)
		return executor?.parseResult
			? (executor.parseResult(envelope.resultJson) as Result)
			: (JSON.parse(envelope.resultJson) as Result)
	}
	private async dispatchEnvelope<Result>(
		envelope: DurableBatchEnvelope
	): Promise<DurableBatchOutcome<Result>> {
		if (TERMINAL.has(envelope.state))
			return { status: 'completed', envelope, result: this.parse<Result>(envelope) }
		if (!isSupportedDurableEnvelope(envelope)) {
			const marked = await this.markReconciliation(
				envelope,
				`unsupported envelope version ${envelope.version}; retained for explicit recovery.`
			)
			return {
				status: 'reconciliation-required',
				envelope: marked,
				note: marked.reconciliationNote ?? '',
			}
		}
		const executor = this.executorFor(envelope)
		return this.lock(envelope, async () => {
			const current = (await this.storage.get(envelope.requestId)) ?? envelope
			if (current.state === 'acknowledged-awaiting-application')
				return {
					status: 'acknowledged' as const,
					envelope: current,
					result: this.parse<Result>(current),
				}
			if (current.state === 'reconciliation-required')
				return {
					status: 'reconciliation-required' as const,
					envelope: current,
					note: current.reconciliationNote ?? 'outcome uncertain.',
				}
			const auth = await executor.resolveAuth(current)
			let sent = current
			if (current.state === 'prepared') {
				sent = await this.storage.transition(
					current.requestId,
					{ state: 'prepared', ownerGeneration: current.ownerGeneration },
					{
						state: 'possibly-sent',
						attempts: current.attempts + 1,
						ownerGeneration: this.ownerGeneration,
					},
					this.now()
				)
			}
			const payload = executor.validate
				? executor.validate(sent.payloadJson)
				: (JSON.parse(sent.payloadJson) as never)
			let result: Result
			try {
				if (current.state === 'possibly-sent' && executor.queryOutcome) {
					// Outcome-only lookup: a verified result acknowledges
					// WITHOUT a second dispatch. `null` (still unknown) or a
					// temporary lookup failure keeps the record possibly-sent
					// for later lookup (2.1) instead of terminally marking it.
					let queried: Result | null = null
					try {
						queried = (await executor.queryOutcome(sent, auth)) as Result | null
					} catch (e) {
						if (e instanceof DurableOutcomeExpiredError) {
							const marked = await this.markReconciliation(sent, e.message)
							return {
								status: 'reconciliation-required' as const,
								envelope: marked,
								note: e.message,
							}
						}
						queried = null
					}
					if (queried != null) result = queried
					else if (executor.replaySafe)
						result = (await executor.dispatch(payload, auth, sent)) as Result
					else {
						const note =
							'outcome query returned no verified result and endpoint offers no safe replay; record retained for later outcome lookup (explicit reconciliation only after terminal expiry).'
						return { status: 'reconciliation-required' as const, envelope: sent, note }
					}
				} else if (current.state === 'possibly-sent' && !executor.replaySafe) {
					const note =
						'outcome uncertain and endpoint offers no safe replay; explicit reconciliation required.'
					const marked = await this.markReconciliation(sent, note)
					return { status: 'reconciliation-required' as const, envelope: marked, note }
				} else result = (await executor.dispatch(payload, auth, sent)) as Result
			} catch (e) {
				const note = `dispatch outcome uncertain (${(e as Error)?.message ?? String(e)}); remote effects may have committed.`
				// Outcome-only recovery (harden-sheets-sync-recovery 2.1): an
				// executor that can resolve the outcome by lookup keeps the
				// record possibly-sent for later lookup instead of terminally
				// marking reconciliation — ambiguous dispatch and temporary
				// lookup failure both land here. Replay-safe executors keep
				// the same live state so recover() can replay verbatim.
				if (executor.replaySafe || executor.queryOutcome)
					return { status: 'reconciliation-required' as const, envelope: sent, note }
				const marked = await this.markReconciliation(sent, note)
				return { status: 'reconciliation-required' as const, envelope: marked, note }
			}
			const resultJson = executor.serializeResult
				? executor.serializeResult(result)
				: JSON.stringify(result)
			if (new TextEncoder().encode(resultJson).byteLength > DURABLE_BATCH_MAX_RESULT_BYTES)
				throw new Error('durable-batch result exceeds size bound (1 MiB).')
			const acknowledged = await this.storage.transition(
				sent.requestId,
				{ state: sent.state, ownerGeneration: sent.ownerGeneration },
				{ state: 'acknowledged-awaiting-application', resultJson },
				this.now()
			)
			return { status: 'acknowledged' as const, envelope: acknowledged, result }
		})
	}
	/** Apply a terminal result inside the consumer transaction + complete the journal atomically. */
	async acknowledge<Result = unknown>(
		requestId: string,
		apply: (result: Result) => Promise<void> | void,
		expectOwnerGeneration?: number
	): Promise<DurableBatchEnvelope> {
		const envelope = await this.storage.get(requestId)
		const expectedOwner = expectOwnerGeneration ?? envelope?.ownerGeneration
		if (!envelope) throw new Error(`durable-batch '${requestId}' not found.`)
		if (envelope.state === 'completed') return envelope
		if (envelope.state !== 'acknowledged-awaiting-application')
			throw new Error(`durable-batch '${requestId}' is '${envelope.state}', not acknowledged.`)
		if (expectOwnerGeneration !== undefined && envelope.ownerGeneration !== expectOwnerGeneration)
			throw new Error(
				`durable-batch '${requestId}' owner mismatch: expected generation ${expectOwnerGeneration}, found ${envelope.ownerGeneration} (stale owner?).`
			)
		const result = this.parse<Result>(envelope)
		await this.storage.acknowledge(
			requestId,
			{ state: envelope.state, ownerGeneration: expectedOwner },
			() => apply(result)
		)
		return (await this.storage.get(requestId)) ?? envelope
	}
	async executeAndApply<Result = unknown>(
		requestId: string,
		apply: (result: Result) => Promise<void> | void
	): Promise<DurableBatchOutcome<Result>> {
		const outcome = await this.execute<Result>(requestId)
		if (outcome.status === 'acknowledged') {
			await this.acknowledge<Result>(requestId, apply)
			const envelope = (await this.storage.get(requestId))!
			return { status: 'completed', envelope, result: outcome.result }
		}
		return outcome
	}
	/** Recover all non-terminal records for a scope; never resends unsafe kinds. */
	async recover<Result = unknown>(
		scope?: Partial<DurableBatchScope>
	): Promise<DurableBatchOutcome<Result>[]> {
		const all = await this.storage.list(scope)
		const out: DurableBatchOutcome<Result>[] = []
		for (const envelope of all) {
			if (TERMINAL.has(envelope.state)) continue
			if (envelope.state === 'reconciliation-required') {
				out.push({
					status: 'reconciliation-required',
					envelope,
					note: envelope.reconciliationNote ?? 'outcome uncertain.',
				})
				continue
			}
			if (!isSupportedDurableEnvelope(envelope)) {
				const marked = await this.markReconciliation(
					envelope,
					`unsupported envelope version ${envelope.version}; retained for explicit recovery.`
				)
				out.push({
					status: 'reconciliation-required',
					envelope: marked,
					note: marked.reconciliationNote ?? '',
				})
				continue
			}
			const executor = this.registry.get(envelope.operationKind)
			if (!executor) {
				const marked = await this.markReconciliation(
					envelope,
					`operation kind '${envelope.operationKind}' is not registered; retained for explicit recovery.`
				)
				out.push({
					status: 'reconciliation-required',
					envelope: marked,
					note: marked.reconciliationNote ?? '',
				})
				continue
			}
			if (envelope.state === 'possibly-sent' && !executor.replaySafe && !executor.queryOutcome) {
				const marked = await this.markReconciliation(
					envelope,
					'outcome uncertain and endpoint offers no safe replay; explicit reconciliation required.'
				)
				out.push({
					status: 'reconciliation-required',
					envelope: marked,
					note: marked.reconciliationNote ?? '',
				})
				continue
			}
			out.push(await this.dispatchEnvelope<Result>(envelope))
		}
		return out
	}
	/**
	 * Local cancellation only: never implies remote rollback. Uncertain ops
	 * stay inspectable as reconciliation-required unless already terminal.
	 */
	async cancel(
		requestId: string,
		note = 'cancelled locally; remote effects are NOT rolled back.'
	): Promise<DurableBatchOutcome> {
		const envelope = await this.storage.get(requestId)
		if (!envelope) throw new Error(`durable-batch '${requestId}' not found.`)
		if (TERMINAL.has(envelope.state))
			return { status: 'completed', envelope, result: this.parse(envelope) }
		if (envelope.state === 'prepared') {
			const done = await this.storage.transition(
				requestId,
				{ state: 'prepared', ownerGeneration: envelope.ownerGeneration },
				{ state: 'completed', reconciliationNote: note },
				this.now()
			)
			return { status: 'cancelled', envelope: done, note }
		}
		const marked = await this.markReconciliation(envelope, note)
		return { status: 'cancelled', envelope: marked, note }
	}
	/** Explicit discard after reconciliation (e.g. user accepted remote state). */
	async discard(
		requestId: string,
		note = 'discarded after explicit reconciliation.'
	): Promise<DurableBatchEnvelope> {
		const envelope = await this.storage.get(requestId)
		if (!envelope) throw new Error(`durable-batch '${requestId}' not found.`)
		return this.storage.transition(
			requestId,
			{ state: envelope.state, ownerGeneration: envelope.ownerGeneration },
			{ state: 'completed', reconciliationNote: note },
			this.now()
		)
	}
	async list(scope?: Partial<DurableBatchScope>): Promise<DurableBatchEnvelope[]> {
		return this.storage.list(scope)
	}
	async cleanupCompleted(olderThanMs: number): Promise<number> {
		return this.storage.cleanup(this.now() - olderThanMs)
	}
}

export function createDurableBatchExecutor(
	options: DurableBatchExecutorOptions
): DurableBatchExecutorImpl {
	return new DurableBatchExecutorImpl(options)
}
