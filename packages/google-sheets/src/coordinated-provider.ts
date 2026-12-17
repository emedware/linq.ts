// `@linq.ts/google-sheets/coordinated-provider` — coordinator-backed
// direct-LINQ store (add-sheets-write-coordination).
//
// Opted-in CRUD and prepareTable route through the coordinator endpoint
// using the ordinary query/write interfaces: no lock arguments in verbs
// or lq. Reads still use the injected direct transport (discovery + grid
// reads); writes and metadata preparation execute server-side under the
// script lock, reusing shared schema/key/formula validation and safe
// expression evaluation against fresh decoded rows.

import type {
	AStore,
	Match,
	Patch,
	Queryable,
	WriteCommand,
	WriteTarget,
} from '@linq.ts/core/provide'
import type { CoordWriteCommand, SheetsCoordinationClient } from './coordination'
import { SheetsCoordinationError, serializeCoordMatch, serializeCoordPatch } from './coordination'
import { SheetsError } from './errors'
import type { PreparedTableInfo } from './provider'
import { GoogleSheetsStore } from './provider'
import type { GoogleSheetsDiagnostics, GoogleSheetsProviderOptions, SheetsTransport } from './types'

/** Options for the coordinated store. */
export interface CoordinatedGoogleSheetsOptions extends GoogleSheetsProviderOptions {
	/** Injected coordinator client (authenticated transport lives inside it). */
	coordinator: SheetsCoordinationClient
	/** Reserved: indeterminate outcomes always throw INDETERMINATE today. */
	onIndeterminate?: 'throw'
}

/**
 * Coordinator-backed store. Construct exactly like `GoogleSheetsStore`
 * plus a `coordinator` client; reads use the direct transport, writes
 * and `prepareTable` execute through the coordinator endpoint.
 */
export class CoordinatedGoogleSheetsStore extends GoogleSheetsStore {
	private coordKeys = new Map<string, string[]>()
	private coordinatorClient: SheetsCoordinationClient
	constructor(
		opts: CoordinatedGoogleSheetsOptions,
		transport: SheetsTransport,
		diag?: GoogleSheetsDiagnostics
	) {
		super(opts, transport, diag)
		this.coordinatorClient = opts.coordinator
		for (const k of opts.keys ?? []) this.coordKeys.set(k.tableName, [...k.keys])
	}
	private get coordinator(): SheetsCoordinationClient {
		return this.coordinatorClient
	}
	private keysFor(tableName: string): string[] | undefined {
		return this.coordKeys.get(tableName)
	}
	private toCoordCommand<Target extends object, Source>(
		command: WriteCommand<Target, Source>
	): CoordWriteCommand {
		if (command.kind === 'insert')
			return { kind: 'insert', rows: command.rows as unknown as Record<string, unknown>[] }
		if (command.kind === 'update')
			return {
				kind: 'update',
				match: serializeCoordMatch(command.match as Match<Target>),
				patch: serializeCoordPatch(command.patch as Patch<Target>),
				...(command.expected ? { expected: command.expected } : {}),
				...((command as { allowFullTable?: boolean }).allowFullTable
					? { allowFullTable: true }
					: {}),
			}
		if (command.kind === 'delete')
			return {
				kind: 'delete',
				match: serializeCoordMatch(command.match as Match<Target>),
				...(command.expected ? { expected: command.expected } : {}),
				...((command as { allowFullTable?: boolean }).allowFullTable
					? { allowFullTable: true }
					: {}),
			}
		throw new SheetsError(
			'UNSUPPORTED_WRITE',
			`CoordinatedGoogleSheetsStore does not support '${command.kind}': it cannot execute with the advertised guarantees.`,
			{ operation: command.kind }
		)
	}
	private mapCoordError(e: unknown, tableName: string, operation: string): SheetsError {
		// Preserve the coordinator's typed outcome: busy -> QUOTA/safe-retry,
		// indeterminate -> INDETERMINATE, unauthorized -> AUTH, unsupported ->
		// UNSUPPORTED_WRITE. Only genuinely definite business failures map to
		// MISSING_TARGET-adjacent codes; policy/auth failures must not hide.
		if (e instanceof SheetsCoordinationError) {
			const ctx = {
				table: e.context.table ?? tableName,
				operation: e.context.operation ?? operation,
			}
			switch (e.outcome) {
				case 'busy':
					throw new SheetsError(
						'QUOTA',
						`Coordinator busy (${operation} on '${tableName}'): ${e.message}`,
						ctx,
						'safe-retry'
					)
				case 'quota-deferred':
					// Definite-uncommitted quota deferral: retryable quota with
					// the bounded server hint preserved — never MISSING_TARGET.
					throw new SheetsError('QUOTA', e.message, ctx, 'safe-retry', {
						retryAfterMs: e.retryAfterMs,
						definiteUncommitted: true,
					})
				case 'indeterminate':
				case 'reconciliation-required':
					throw new SheetsError(
						'INDETERMINATE',
						`${e.message} Recover via prepareTable / receipt query (do not re-append).`,
						ctx,
						'indeterminate'
					)
				case 'definitely-failed':
					if (e.retryable) throw new SheetsError('QUOTA', e.message, ctx, 'safe-retry')
					throw new SheetsError('MISSING_TARGET', e.message, ctx)
				case 'unauthorized':
					throw new SheetsError('AUTH', e.message, ctx, 'no-retry')
				case 'unsupported':
					throw new SheetsError('UNSUPPORTED_WRITE', e.message, ctx)
				default:
					throw new SheetsError('MISSING_TARGET', e.message, ctx)
			}
		}
		if (e instanceof SheetsError) throw e
		throw e as Error
	}
	override async execute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>
	): Promise<number> {
		const rows = await this.executeReturning(target, command)
		return rows.length
	}
	override async executeReturning<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>
	): Promise<readonly Target[]> {
		const tableName = (target as { handle: string }).handle
		const store = (target as { store?: unknown }).store
		const owner = (target as { owner?: unknown }).owner
		if (store !== (this as unknown as AStore<string>) || owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		const coord = this.toCoordCommand(command)
		try {
			const res = await this.coordinator.executeWrite({
				tableName,
				keys: this.keysFor(tableName),
				command: coord,
			})
			return (res.rows ?? []) as unknown as Target[]
		} catch (e) {
			this.mapCoordError(e, tableName, command.kind)
			throw e
		}
	}
	override async prepareTable(tableName: string): Promise<PreparedTableInfo> {
		const keys = this.keysFor(tableName)
		if (!keys || keys.length === 0)
			throw new SheetsError(
				'MISSING_KEY',
				`Table '${tableName}' declares no logical keys; configure keys for '${tableName}' before preparing.`,
				{ table: tableName, operation: 'prepareTable' }
			)
		try {
			const res = await this.coordinator.prepareTable({ tableName, keys })
			return {
				tableName,
				prepared: res.prepared ?? 0,
				skipped: res.skipped ?? 0,
				reconciled: res.reconciled ?? 0,
			}
		} catch (e) {
			this.mapCoordError(e, tableName, 'prepareTable')
			throw e
		}
	}
}

/** Factory mirroring `new CoordinatedGoogleSheetsStore(...)`. */
export function createCoordinatedGoogleSheetsStore(
	opts: CoordinatedGoogleSheetsOptions,
	transport: SheetsTransport,
	diag?: GoogleSheetsDiagnostics
): CoordinatedGoogleSheetsStore {
	return new CoordinatedGoogleSheetsStore(opts, transport, diag)
}

/** Queryable alias returned by coordinated `from(...)` (inherited). */
export type CoordinatedGoogleSheetsQueryable<Entry> = Queryable<Entry>
