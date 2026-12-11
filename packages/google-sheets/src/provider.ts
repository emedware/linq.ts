// Provider: spreadsheet-as-database, from(tableName) deferred roots + table() writable roots.

import type {
	IterableRoot,
	Match,
	Patch,
	Queryable,
	QueryProvider,
	Transaction,
	WriteCommand,
	WriteTarget,
} from '@linq.ts/core/provide'
import { AExecutor, AStore, ATable, assertWriteAllowed, MemQueryable } from '@linq.ts/core/provide'
import type { WriteCtx } from './cud'
import { buildSparseUpdate, resolveTargets, verifyKeyStillMatches } from './cud'
import type { DiscoveryCache } from './discovery'
import { createDiscoveryCache, resolveTable } from './discovery'
import { mapTransportError, SheetsError } from './errors'
import { keyString, prepareTable, validateKeys, validateRowKeys } from './keys'
import type { SourceCtx } from './source'
import { fetchTableRows, SheetsQueryable } from './source'
import type {
	GoogleSheetsDiagnostics,
	GoogleSheetsProviderOptions,
	SheetsTableMeta,
	SheetsTransport,
} from './types'

export interface PreparedTableInfo {
	tableName: string
	prepared: number
	skipped: number
	reconciled?: number
}

export class GoogleSheetsQueryable<Entry> extends SheetsQueryable<Entry> {}

/** ATable over a `SheetsQueryable` delegate; verbs route to the owning store. */
class SheetsTable<Entry extends object> extends ATable<Entry, string> {
	private readonly query: SheetsQueryable<Entry>
	constructor(
		readonly owner: AStore<string>,
		ctx: SourceCtx,
		private readonly tableNameValue: string
	) {
		super()
		this.query = new SheetsQueryable<Entry>({ ...ctx, owner: this.owner }, tableNameValue)
	}
	get handle(): string {
		return this.tableNameValue
	}
	get store(): AStore<string> {
		return this.owner
	}
	protected queryable(): Queryable<Entry> {
		return this.query
	}
}

export class GoogleSheetsTable<Entry extends object> extends SheetsTable<Entry> {}

export class GoogleSheetsStore extends AStore<string> implements QueryProvider {
	private cache: DiscoveryCache = createDiscoveryCache()
	private keyDecls = new Map<string, string[]>()
	constructor(
		private opts: GoogleSheetsProviderOptions,
		private transport: SheetsTransport,
		private diag?: GoogleSheetsDiagnostics
	) {
		super()
		for (const k of opts.keys ?? []) this.keyDecls.set(k.tableName, [...k.keys])
	}
	get owner(): AExecutor<string> {
		return this
	}
	get __diagnostics(): GoogleSheetsDiagnostics | undefined {
		return this.diag
	}
	get spreadsheetId(): string {
		return this.opts.spreadsheetId
	}
	get sheetsTransport(): SheetsTransport {
		return this.transport
	}
	private invalidateTable(tableName: string): void {
		this.cache.tables.delete(tableName)
	}

	private ctx(): SourceCtx {
		return {
			spreadsheetId: this.opts.spreadsheetId,
			transport: this.transport,
			cache: this.cache,
			diag: this.diag,
			owner: this.owner,
			dateCodec: this.opts.dateCodec,
		}
	}
	from<Entry>(tableName: string): GoogleSheetsQueryable<Entry> {
		if (typeof tableName !== 'string' || tableName.length === 0)
			throw new SheetsError(
				'TABLE_NOT_FOUND',
				'from(tableName) requires a native table name string.',
				{ operation: 'from' }
			)
		return new GoogleSheetsQueryable<Entry>(this.ctx(), tableName)
	}
	table<Entry extends object>(tableName: string): GoogleSheetsTable<Entry> {
		if (typeof tableName !== 'string' || tableName.length === 0)
			throw new SheetsError('TABLE_NOT_FOUND', 'table(name) requires a native table name string.', {
				operation: 'table',
			})
		return new GoogleSheetsTable<Entry>(this, this.ctx(), tableName)
	}
	range(start: number, count: number): Queryable<number> {
		if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0)
			throw new Error(
				`range(start, count) requires integers with count >= 0, got ${start}, ${count}`
			)
		function* gen(): Generator<number> {
			for (let i = 0; i < count; i++) yield start + i
		}
		return MemQueryable.from(gen() as unknown as IterableRoot<number>, this.owner)
	}
	repeat<T>(value: T, count: number): Queryable<T> {
		if (!Number.isInteger(count) || count < 0)
			throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
		function* gen(): Generator<T> {
			for (let i = 0; i < count; i++) yield value
		}
		return MemQueryable.from(gen() as unknown as IterableRoot<T>, this.owner)
	}
	empty<T>(): Queryable<T> {
		return MemQueryable.from([] as unknown as IterableRoot<T>, this.owner)
	}
	async prepareTable(tableName: string): Promise<PreparedTableInfo> {
		await resolveTable({
			spreadsheetId: this.opts.spreadsheetId,
			tableName,
			transport: this.transport,
			cache: this.cache,
			diag: this.diag,
		})
		const keys = this.keyDecls.get(tableName)
		if (!keys || keys.length === 0)
			throw new SheetsError(
				'MISSING_KEY',
				`Table '${tableName}' declares no logical keys; configure keys for '${tableName}' before preparing.`,
				{ table: tableName, operation: 'prepareTable' }
			)
		const ctx = this.ctx()
		const res = await prepareTable({
			spreadsheetId: this.opts.spreadsheetId,
			transport: this.transport,
			cache: this.cache,
			tableName,
			keys,
			readRows: (t) => fetchTableRows(ctx, t),
		})
		return { tableName, ...res }
	}
	private async tableMeta(tableName: string): Promise<SheetsTableMeta> {
		return resolveTable({
			spreadsheetId: this.opts.spreadsheetId,
			tableName,
			transport: this.transport,
			cache: this.cache,
			diag: this.diag,
		})
	}
	private async writeCtx(tableName: string, op: string): Promise<WriteCtx> {
		const table = await this.tableMeta(tableName)
		const keys = validateKeys(table, this.keyDecls.get(tableName), op)
		return { spreadsheetId: this.opts.spreadsheetId, transport: this.transport, table, keys }
	}
	beginScopedTransaction(
		_targets: readonly WriteTarget<object, string>[]
	): Promise<GoogleSheetsTransaction> {
		return Promise.reject(
			new SheetsError(
				'UNSUPPORTED_TRANSACTION',
				'GoogleSheetsProvider does not support transactions: Sheets has no multi-row atomic commit.',
				{ operation: 'beginScopedTransaction' }
			)
		)
	}
	beginTransaction(): Promise<GoogleSheetsTransaction> {
		return Promise.reject(
			new SheetsError(
				'UNSUPPORTED_TRANSACTION',
				'GoogleSheetsProvider does not support transactions: Sheets has no multi-row atomic commit.',
				{ operation: 'beginTransaction' }
			)
		)
	}
	supportsWriteReturning(): boolean {
		return true
	}
	override async execute<Target extends object, Source>(
		target: ATable<Target, string>,
		command: WriteCommand<Target, Source>
	): Promise<number> {
		return (await this.doExecute(target, command, 'rows')).length
	}
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Promise<number>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		this.guardTarget(target as ATable<Target, string>, command)
		if (command.kind === 'upsert' || command.kind === 'mergeFrom')
			throw new SheetsError(
				'UNSUPPORTED_WRITE',
				`GoogleSheetsProvider does not support '${command.kind}': remote key checks cannot guarantee atomicity.`,
				{ operation: command.kind }
			)
		if ((command as { kind: string }).kind === 'deleteFrom')
			throw new SheetsError(
				'UNSUPPORTED_WRITE',
				"GoogleSheetsProvider does not support 'deleteFrom'.",
				{ operation: 'deleteFrom' }
			)
		if (command.kind === 'update' || command.kind === 'delete') {
			if (
				typeof command.match !== 'object' ||
				command.match === null ||
				Array.isArray(command.match)
			) {
				/* function match allowed */
			} else {
				const supplied = Object.values(command.match as Record<string, unknown>).some(
					(v) => v !== undefined
				)
				if (!supplied && !(command as { allowFullTable?: boolean }).allowFullTable)
					throw new Error(
						'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
					)
			}
		}
		const tableName = (target as ATable<Target, string>).handle
		if (command.kind === 'insert')
			return this.runInsert(tableName, command.rows as Target[], result) as Promise<
				number | readonly Target[]
			>
		if (command.kind === 'update')
			return this.runUpdate(tableName, command, result) as Promise<number | readonly Target[]>
		return this.runDelete(tableName, command, result) as Promise<number | readonly Target[]>
	}
	private guardTarget<Target extends object, Source>(
		t: ATable<Target, string>,
		c: WriteCommand<Target, Source>
	): void {
		const store: AStore<string> = t.store
		if (store !== (this as unknown as AStore<string>) || t.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(c)
	}
	private matchRows<Target extends object>(
		rows: Record<string, unknown>[],
		match: Match<Target>
	): Record<string, unknown>[] {
		if (typeof match === 'function')
			return rows.filter((r) => (match as (row: Target) => boolean)(structuredCloneOf(r) as Target))
		const entries = Object.entries(match as Record<string, unknown>).filter(
			(entry) => entry[1] !== undefined
		)
		if (entries.length === 0) return [...rows]
		return rows.filter((r) =>
			entries.every((kv) =>
				kv[1] === null ? r[kv[0]] === null : JSON.stringify(r[kv[0]]) === JSON.stringify(kv[1])
			)
		)
	}
	private currentDecoded(table: SheetsTableMeta): Promise<Record<string, unknown>[]> {
		return fetchTableRows(this.ctx(), table)
	}
	private patchFor<Target extends object>(
		patch: Patch<Target>,
		row: Record<string, unknown>
	): Record<string, unknown> {
		const src =
			typeof patch === 'function'
				? (patch as (c: Target) => Partial<Target>)(structuredCloneOf(row) as Target)
				: patch
		const out: Record<string, unknown> = {}
		for (const kv of Object.entries(src as Record<string, unknown>))
			if (kv[1] !== undefined) out[kv[0]] = kv[1]
		return out
	}

	private async formulaColumns(ctx: WriteCtx): Promise<Set<string>> {
		const grid = await ctx.transport.readGridValues(ctx.spreadsheetId, ctx.table.gridRange)
		const out = new Set<string>()
		for (const row of grid.values)
			row.forEach((cell, i) => {
				if (cell.formula) out.add(ctx.table.columns[i].columnName)
			})
		return out
	}
	private async runInsert<Target extends object>(
		tableName: string,
		rows: Target[],
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		const ctx = await this.writeCtx(tableName, 'insert')
		const decoded = rows as unknown as Record<string, unknown>[]
		for (const r of decoded) validateRowKeys(r, ctx.keys, { table: ctx.table.tableName })
		const seen = new Map<string, number>()
		for (const r of decoded)
			seen.set(keyString(r, ctx.keys), (seen.get(keyString(r, ctx.keys)) ?? 0) + 1)
		for (const kv of seen)
			if (kv[1] > 1)
				throw new SheetsError('DUPLICATE_KEY', `Duplicate key ${kv[0]} in insert batch.`, {
					table: ctx.table.tableName,
					operation: 'insert',
				})
		const current = await this.currentDecoded(ctx.table)
		const have = new Set(current.map((r) => keyString(r, ctx.keys)))
		for (const r of decoded)
			if (have.has(keyString(r, ctx.keys)))
				throw new SheetsError(
					'DUPLICATE_KEY',
					`Duplicate key ${keyString(r, ctx.keys)} in insert.`,
					{ table: ctx.table.tableName, operation: 'insert' }
				)
		const grid = await ctx.transport.readGridValues(ctx.spreadsheetId, ctx.table.gridRange)
		const formulaCols = new Set<string>()
		for (const row of grid.values)
			row.forEach((cell, i) => {
				if (cell.formula) formulaCols.add(ctx.table.columns[i].columnName)
			})
		const affected: Target[] = []
		const failed: { message: string }[] = []
		let indeterminate = false
		for (const r of decoded) {
			const sparse = ctx.table.columns.map((c) => {
				if (formulaCols.has(c.columnName)) return null
				const v = r[c.columnName]
				if (v === undefined || v === null) return null
				return v
			})
			try {
				const app = await ctx.transport.appendToTable(
					ctx.spreadsheetId,
					ctx.table.tableId,
					sparse,
					ctx.table.sheetId
				)
				let appendedRowIndex = app.appendedRowIndex
				if (appendedRowIndex == null) {
					// Table appends (AppendCellsRequest.tableId) report no usable range in
					// the reply (replies:[{}]). Refresh discovery so the grown grid
					// range is visible, then resolve by re-reading and matching the
					// just-appended key — deterministic, no blind re-append.
					this.invalidateTable(tableName)
					const fresh = await this.tableMeta(tableName)
					const after = await fetchTableRows(this.ctx(), fresh)
					const want = keyString(r, ctx.keys)
					const matches: number[] = []
					for (let i = 0; i < after.length; i++) {
						if (keyString(after[i], ctx.keys) === want) matches.push(i)
					}
					if (matches.length !== 1) {
						throw new SheetsError(
							'INDETERMINATE',
							`Append may have completed but the new row for key ${want} cannot be located unambiguously (${matches.length} matches). Recover with prepareTable (do not re-append).`,
							{ table: ctx.table.tableName, operation: 'insert' }
						)
					}
					appendedRowIndex = fresh.gridRange.startRowIndex + matches[0] + 1
				}
				try {
					await ctx.transport.createRowMetadata(ctx.spreadsheetId, [
						{
							rowIndex: appendedRowIndex,
							sheetId: ctx.table.sheetId,
							value: `${ctx.table.tableId}:${keyString(r, ctx.keys)}`,
						},
					])
				} catch (e) {
					const err2 =
						e instanceof SheetsError
							? e
							: mapTransportError(e, { table: ctx.table.tableName, operation: 'insert' })
					throw new SheetsError(
						'INDETERMINATE',
						`Append may have completed but metadata attachment failed for key ${keyString(r, ctx.keys)}: ${err2.message} Recover with prepareTable (do not re-append).`,
						{ table: ctx.table.tableName, operation: 'insert' }
					)
				}
				affected.push(structuredCloneOf(r) as unknown as Target)
			} catch (e) {
				const mapped =
					e instanceof SheetsError
						? e
						: mapTransportError(e, { table: ctx.table.tableName, operation: 'insert' })
				if (mapped.code === 'INDETERMINATE') {
					indeterminate = true
				}
				if ((e as { indeterminate?: boolean }).indeterminate === true) indeterminate = true
				failed.push({ message: mapped.message })
				if (mapped.code === 'INDETERMINATE') break
			}
		}
		if (failed.length > 0 && affected.length === 0 && indeterminate)
			throw new SheetsError('INDETERMINATE', failed[0].message, {
				table: ctx.table.tableName,
				operation: 'insert',
			})
		if (failed.length > 0 && affected.length === 0)
			throw new SheetsError('MISSING_TARGET', failed[0].message, {
				table: ctx.table.tableName,
				operation: 'insert',
			})
		const out = result === 'count' ? affected.length : affected.map((r) => structuredCloneOf(r))
		return out as number | readonly Target[]
	}

	private async runUpdate<Target extends object, Source>(
		tableName: string,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		const ctx = await this.writeCtx(tableName, 'update')
		if (command.kind !== 'update') throw new Error('runUpdate requires update')
		const current = await this.currentDecoded(ctx.table)
		const matched = this.matchRows(current, command.match)
		if (matched.length === 0 && command.expected === 'one')
			throw new Error('Expected exactly one row for update, but no rows matched.')
		if (command.expected === 'one' && matched.length > 1)
			throw new Error(`Expected exactly one row for update, but ${matched.length} rows matched.`)
		if (matched.length === 0) return (result === 'count' ? 0 : []) as number | readonly Target[]
		const targets = await resolveTargets(ctx, matched)
		await verifyKeyStillMatches(ctx, targets, ctx.table)
		const formulas = await this.formulaColumns(ctx)
		const outcome = { completed: [] as Target[], failed: [] as string[] }
		for (let i = 0; i < targets.length; i++) {
			const patch = this.patchFor(command.patch, matched[i])
			const touched = Object.keys(patch).filter((k) => patch[k] !== undefined)
			for (const k of touched)
				if (formulas.has(k))
					throw new SheetsError('FORMULA_CELL', `Refusing to overwrite formula column '${k}'.`, {
						table: ctx.table.tableName,
						column: k,
						operation: 'update',
					})
			if (touched.length === 0) {
				outcome.completed.push(structuredCloneOf(matched[i]) as unknown as Target)
				continue
			}
			const sparse = buildSparseUpdate(ctx.table, patch)
			try {
				await ctx.transport.updateByMetadata(ctx.spreadsheetId, [
					{
						metadataId: targets[i].metadataId,
						values: [...Array(ctx.table.gridRange.startColumnIndex).fill(null), ...sparse],
					},
				])
				const merged = { ...matched[i], ...patch }
				outcome.completed.push(structuredCloneOf(merged) as unknown as Target)
			} catch (e) {
				const m =
					e instanceof SheetsError
						? e
						: mapTransportError(e, { table: ctx.table.tableName, operation: 'update' })
				outcome.failed.push(m.message)
			}
		}
		if (outcome.failed.length > 0 && outcome.completed.length === 0)
			throw new SheetsError('MISSING_TARGET', outcome.failed[0], {
				table: ctx.table.tableName,
				operation: 'update',
			})
		return (
			result === 'count'
				? outcome.completed.length
				: outcome.completed.map((r) => structuredCloneOf(r))
		) as number | readonly Target[]
	}
	private async runDelete<Target extends object, Source>(
		tableName: string,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		const ctx = await this.writeCtx(tableName, 'delete')
		if (command.kind !== 'delete') throw new Error('runDelete requires delete')
		const current = await this.currentDecoded(ctx.table)
		const matched = this.matchRows(current, command.match)
		if (matched.length === 0 && command.expected === 'one')
			throw new Error('Expected exactly one row for delete, but no rows matched.')
		if (command.expected === 'one' && matched.length > 1)
			throw new Error(`Expected exactly one row for delete, but ${matched.length} rows matched.`)
		if (matched.length === 0) return (result === 'count' ? 0 : []) as number | readonly Target[]
		const targets = await resolveTargets(ctx, matched)
		await verifyKeyStillMatches(ctx, targets, ctx.table)
		const cleared = ctx.table.columns.map(() => '' as unknown)
		const completed: Target[] = []
		for (let i = 0; i < targets.length; i++) {
			try {
				await ctx.transport.updateByMetadata(ctx.spreadsheetId, [
					{
						metadataId: targets[i].metadataId,
						values: [...Array(ctx.table.gridRange.startColumnIndex).fill(null), ...cleared],
					},
				])
				completed.push(structuredCloneOf(matched[i]) as unknown as Target)
			} catch (e) {
				const m =
					e instanceof SheetsError
						? e
						: mapTransportError(e, { table: ctx.table.tableName, operation: 'delete' })
				throw new SheetsError('MISSING_TARGET', m.message, {
					table: ctx.table.tableName,
					operation: 'delete',
				})
			}
		}
		return (result === 'count' ? completed.length : completed.map((r) => structuredCloneOf(r))) as
			| number
			| readonly Target[]
	}
}

function structuredCloneOf<T>(v: T): T {
	const sc = (globalThis as { structuredClone?: <X>(x: X) => X }).structuredClone
	if (typeof sc === 'function') return sc(v)
	return JSON.parse(JSON.stringify(v)) as T
}

export class GoogleSheetsTransaction extends AExecutor<string> implements Transaction<string> {
	private settled = false
	constructor(private parent: GoogleSheetsStore) {
		super()
	}
	get owner(): AExecutor<string> {
		return this.parent.owner
	}
	query<Entry extends object>(_target: WriteTarget<Entry, string>): Queryable<Entry> {
		throw new SheetsError(
			'UNSUPPORTED_TRANSACTION',
			'Scoped reads are unavailable: transactions are unsupported.',
			{ operation: 'query' }
		)
	}
	protected doExecute<Target extends object, Source>(
		_t: WriteTarget<Target, string>,
		_c: WriteCommand<Target, Source>,
		_r: 'count'
	): Promise<number>
	protected doExecute<Target extends object, Source>(
		_t: WriteTarget<Target, string>,
		_c: WriteCommand<Target, Source>,
		_r: 'rows'
	): Promise<readonly Target[]>
	protected doExecute<Target extends object, Source>(
		_t: WriteTarget<Target, string>,
		_c: WriteCommand<Target, Source>,
		_r: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		return Promise.reject(
			new SheetsError('UNSUPPORTED_TRANSACTION', 'Transactions are unsupported.', {
				operation: 'execute',
			})
		)
	}
	async commit(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
	}
	async rollback(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
	}
}
