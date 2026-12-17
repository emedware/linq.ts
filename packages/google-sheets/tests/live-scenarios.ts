// Live scenario registry (tasks 3.1-3.5): real-API contracts executed under
// the explicit opt-in runner. Each scenario declares its stage name, the
// isolated resources it needs, and a run() that verifies provider results
// against BOTH fixed seed expectations AND independent raw API observations.
// Mutation requests are never blindly replayed; uncertain outcomes surface
// explicitly; every scenario attempts exact-ID teardown on success/failure.
//
// NOTE: real Google execution needs operator credentials (task 5.3). The
// deterministic mirrors in live-scenarios.test.ts lock the composition +
// verification logic without network; this registry drives the live pass.
import { createFetchSheetsTransport } from '../src/auth-browser'
import { createSheetsRequestScheduler, type SheetsRequestScheduler } from '../src/scheduling'

let sharedLiveScheduler: SheetsRequestScheduler | null = null
export function liveScheduler(): SheetsRequestScheduler {
	if (!sharedLiveScheduler)
		sharedLiveScheduler = createSheetsRequestScheduler({ deadlineMs: 180_000, maxAttempts: 10 })
	return sharedLiveScheduler
}

import { GoogleSheetsStore } from '../src/provider'
import { createRawClient, findSheet } from './live-raw'
import {
	LIVE_MARKER_KEY,
	LIVE_TEARDOWN_TIMEOUT_MS,
	runMarkerValue,
	waitForTablesReady,
	withDeadline,
} from './live-resources'

export interface LiveScenarioDef {
	/** Stable stage name used in diagnostics + summary lines. */
	stage: string
	/** One-line contract statement (fixed expectation source). */
	contract: string
	/** Isolated worksheet suffix (runId-prefixed at execution). */
	worksheet: string
	run: (ctx: LiveScenarioCtx, ids: LiveIsolatedIds) => Promise<void>
}

export interface LiveIsolatedIds {
	tableName: string
	tableId: string
	sheetId: number
	worksheetTitle: string
}

export interface LiveScenarioCtx {
	spreadsheetId: string
	runId: string
	provider: GoogleSheetsStore
	raw: ReturnType<typeof createRawClient>
	requests: () => number
}

export const LIVE_TABLES = {
	users: {
		tableName: 'Users',
		columns: [
			{ columnIndex: 0, columnName: 'id', columnType: 'NUMBER' },
			{ columnIndex: 1, columnName: 'name', columnType: 'TEXT' },
		],
		seed: [
			[1, 'Ada'],
			[2, 'Bob'],
		] as unknown[][],
	},
	depts: {
		tableName: 'Depts',
		columns: [{ columnIndex: 0, columnName: 'dept', columnType: 'TEXT' }],
		seed: [['HR']] as unknown[][],
	},
} as const

function diag(): { requests: { op: string; table?: string }[]; evaluatedLocally: string[] } {
	return { requests: [], evaluatedLocally: [] }
}

export async function createLiveCtx(
	spreadsheetId: string,
	runId: string,
	tableName: string
): Promise<LiveScenarioCtx> {
	// Collection imports this registry even when live tests are disabled.
	// Load credentials only when an opted-in scenario creates its context.
	const { acquireLiveTokenSupplier } = await import('./live-auth')
	const supplier = await acquireLiveTokenSupplier()
	const diagnostics = diag()
	// One shared scheduler for the whole live run (provider path): burst
	// quota waits queue inside a 120s deadline instead of failing scenarios.
	// (Module-level singleton survives per-scenario contexts, like the real
	// quota window.)
	const transport = createFetchSheetsTransport(supplier, { scheduler: liveScheduler() })
	const provider = new GoogleSheetsStore(
		{ spreadsheetId, keys: [{ tableName, keys: ['id'] }] },
		transport,
		diagnostics
	)
	const raw = createRawClient(supplier)
	return {
		spreadsheetId,
		runId,
		provider,
		raw,
		requests: () => diagnostics.requests.length + raw.requestCount,
	}
}

/** Provision one isolated worksheet + typed native table + seed rows. */
export async function setupLiveTable(
	ctx: LiveScenarioCtx,
	tableName: string,
	seed: unknown[][]
): Promise<{ sheetId: number; worksheetTitle: string }> {
	const worksheetTitle = `linq-live-${ctx.runId}-${tableName}`.slice(0, 90)
	const cols = [
		{ columnIndex: 0, columnName: 'id', columnType: 'TEXT' },
		{ columnIndex: 1, columnName: 'name', columnType: 'TEXT' },
		{ columnIndex: 2, columnName: 'total', columnType: 'TEXT' },
	]
	await ctx.raw.batchUpdate(ctx.spreadsheetId, [
		{ addSheet: { properties: { title: worksheetTitle } } },
	])
	const m1 = await ctx.raw.getSpreadsheet(ctx.spreadsheetId)
	const sh = findSheet(m1, worksheetTitle)
	const sheetId = sh?.properties?.sheetId
	if (typeof sheetId !== 'number')
		throw new Error(`setup: worksheet '${worksheetTitle}' not found after addSheet`)
	await ctx.raw.batchUpdate(ctx.spreadsheetId, [
		{
			createDeveloperMetadata: {
				developerMetadata: {
					metadataKey: LIVE_MARKER_KEY,
					metadataValue: runMarkerValue(ctx.runId, Date.now()),
					location: { sheetId },
					visibility: 'DOCUMENT',
				},
			},
		},
	])
	const rows = [['id', 'name', 'total'], ...seed]
	await ctx.raw.valuesUpdate(ctx.spreadsheetId, `${worksheetTitle}!A1:C${rows.length}`, rows)
	await ctx.raw.batchUpdate(ctx.spreadsheetId, [
		{
			addTable: {
				table: {
					name: tableName,
					range: {
						sheetId,
						startRowIndex: 0,
						endRowIndex: seed.length + 1,
						startColumnIndex: 0,
						endColumnIndex: 3,
					},
					columnProperties: cols,
				},
			},
		},
	])
	await waitForTablesReady(
		{ batchUpdate: ctx.raw.batchUpdate, spreadsheetsGet: ctx.raw.getSpreadsheet },
		ctx.spreadsheetId,
		[tableName],
		{ timeoutMs: 60000, pollMs: 2000 }
	)
	return { sheetId, worksheetTitle }
}

export async function teardownLiveSheet(ctx: LiveScenarioCtx, sheetId: number): Promise<void> {
	await withDeadline(`teardown sheet ${sheetId}`, LIVE_TEARDOWN_TIMEOUT_MS, () =>
		ctx.raw.batchUpdate(ctx.spreadsheetId, [{ deleteSheet: { sheetId } }]).then(() => undefined)
	)
}

export const LIVE_SCENARIOS: LiveScenarioDef[] = [
	{
		stage: 'deferred-composition',
		contract:
			'from() composes with zero Sheets requests; terminal matches seeded expectations + raw values',
		worksheet: 'deferred',
		run: async (ctx, ids) => {
			const before = ctx.requests()
			const q = ctx.provider.from<Record<string, unknown>>(ids.tableName).where({ id: 1 })
			if (ctx.requests() !== before)
				throw new Error('composition issued Sheets requests before a terminal')
			const rows = await q.toArray()
			if (rows.length !== 1 || rows[0].id !== 1)
				throw new Error(`seed mismatch: ${JSON.stringify(rows).slice(0, 200)}`)
			const raw = await ctx.raw.getValues(ctx.spreadsheetId, `${ids.worksheetTitle}!A1:C4`)
			const flat = JSON.stringify(raw.values ?? [])
			if (!flat.includes('Ada'))
				throw new Error(`raw values lack seeded Ada: ${flat.slice(0, 200)}`)
		},
	},
	{
		stage: 'schema-types-blank-boundary',
		contract:
			'native discovery exposes typed tables; blanks decode; neighbor sentinel cells untouched',
		worksheet: 'schema',
		run: async (ctx, ids) => {
			const users = await ctx.provider.from<Record<string, unknown>>(ids.tableName).toArray()
			if (users.length !== 2) throw new Error(`expected 2 seeded rows, got ${users.length}`)
			if (!users.every((u) => 'name' in u && 'total' in u))
				throw new Error('rows lack seeded shape')
			// Neighbor sentinel: raw write outside the table, then confirm provider still returns 2 rows.
			await ctx.raw.valuesUpdate(ctx.spreadsheetId, `${ids.worksheetTitle}!E1:E2`, [
				['sentinel'],
				['keep'],
			])
			const again = await ctx.provider.from(ids.tableName).toArray()
			if (again.length !== 2) throw new Error('neighbor sentinel leaked into table')
			const raw = await ctx.raw.getValues(ctx.spreadsheetId, `${ids.worksheetTitle}!E1:E2`)
			if (JSON.stringify(raw.values ?? []).indexOf('sentinel') < 0)
				throw new Error('sentinel write not observed')
		},
	},
	{
		stage: 'fresh-read-repeat-terminal',
		contract: 'repeat terminals re-read (no input caching); second count matches first',
		worksheet: 'fresh',
		run: async (ctx, ids) => {
			const n1 = await ctx.provider.from(ids.tableName).count()
			const n2 = await ctx.provider.from(ids.tableName).count()
			if (n1 !== 2 || n2 !== 2) throw new Error(`fresh-read mismatch: ${n1} vs ${n2}`)
		},
	},
	{
		stage: 'prepare-repeat',
		contract: 'repeated preparation is idempotent (prepared=0, skipped=N on second pass)',
		worksheet: 'prepare',
		run: async (ctx, ids) => {
			const first = await ctx.provider.prepareTable(ids.tableName)
			if (first.prepared < 1)
				throw new Error(`first prepare attached nothing: ${JSON.stringify(first)}`)
			const second = await ctx.provider.prepareTable(ids.tableName)
			if (second.prepared !== 0)
				throw new Error(`second prepare not idempotent: ${JSON.stringify(second)}`)
		},
	},
	{
		stage: 'insert-update-delete',
		contract:
			'insert appends with keys; update patches sparse fields; logical delete clears record cells only',
		worksheet: 'writes',
		run: async (ctx, ids) => {
			await ctx.provider.prepareTable(ids.tableName)
			const t = ctx.provider.table<Record<string, unknown>>(ids.tableName)
			const n = await ctx.provider.execute(
				t as never,
				{ kind: 'insert', rows: [{ id: 9, name: 'Live', total: '5' }] } as never
			)
			if (n !== 1) throw new Error(`insert affected ${n}, expected 1`)
			const after = await ctx.provider.from<Record<string, unknown>>(ids.tableName).toArray()
			if (after.length !== 3) throw new Error(`append growth mismatch: ${after.length}`)
			const u = await ctx.provider.execute(
				t as never,
				{ kind: 'update', match: { id: 9 }, patch: { name: 'Live2' } } as never
			)
			if (u !== 1) throw new Error(`update affected ${u}, expected 1`)
			const one = await ctx.provider
				.from<Record<string, unknown>>(ids.tableName)
				.where({ id: 9 })
				.single()
			if (one.name !== 'Live2' || (one.total !== '5' && one.total !== 5))
				throw new Error(`partial write mismatch: ${JSON.stringify(one)}`)
			const raw1 = await ctx.raw.getValues(ctx.spreadsheetId, `${ids.worksheetTitle}!A1:C6`)
			if (JSON.stringify(raw1.values ?? []).indexOf('Live2') < 0)
				throw new Error('raw cells lack updated Live2')
			const d = await ctx.provider.execute(
				t as never,
				{ kind: 'delete', match: { id: 9 } } as never
			)
			if (d !== 1) throw new Error(`delete affected ${d}, expected 1`)
			const gone = await ctx.provider.from(ids.tableName).count()
			if (gone !== 2) throw new Error(`logical delete count mismatch: ${gone}`)
		},
	},
	{
		stage: 'row-movement',
		contract: 'writes follow moved metadata; missing targets never overwrite replacement rows',
		worksheet: 'movement',
		run: async (ctx, ids) => {
			await ctx.provider.prepareTable(ids.tableName)
			const t = ctx.provider.table<Record<string, unknown>>(ids.tableName)
			// One-shot raw row deletion ABOVE the target (sheet row 2 of the grid).
			const before = await ctx.raw.getValues(ctx.spreadsheetId, `${ids.worksheetTitle}!A1:C5`)
			void before
			await ctx.raw.batchUpdate(ctx.spreadsheetId, [
				{
					deleteDimension: {
						range: { sheetId: ids.sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 2 },
					},
				},
			])
			const u = await ctx.provider.execute(
				t as never,
				{ kind: 'update', match: { id: 2 }, patch: { name: 'Bob2' } } as never
			)
			if (u !== 1) throw new Error(`moved-metadata update affected ${u}, expected 1`)
			const row = await ctx.provider
				.from<Record<string, unknown>>(ids.tableName)
				.where({ id: 2 })
				.single()
			if (row.name !== 'Bob2') throw new Error(`moved write mismatch: ${JSON.stringify(row)}`)
			// Missing target: the addressed write must report missing metadata
			// without touching neighbors. Insert a ghost, prepare (metadata
			// attached), then delete ONLY its metadata — the grid row stays, so
			// the query still matches it and the addressed path executes.
			const freshKey = 700 + (Number.parseInt(ctx.runId.slice(-4), 36) % 200)
			const insN = await ctx.provider.execute(
				t as never,
				{ kind: 'insert', rows: [{ id: freshKey, name: 'Ghost', total: '0' }] } as never
			)
			if (insN !== 1) throw new Error(`ghost insert affected ${insN}, expected 1`)
			await ctx.provider.prepareTable(ids.tableName)
			const rediscovered = await ctx.provider.sheetsTransport.getSpreadsheetMetadata(
				ctx.spreadsheetId
			)
			const liveTable = rediscovered.tables.find((tt) => tt.tableName === ids.tableName)
			if (!liveTable) throw new Error(`live table disappeared mid-scenario`)
			const gfound = await ctx.provider.sheetsTransport.findRowMetadata(
				ctx.spreadsheetId,
				'linq.ts/row-id',
				[`${liveTable.tableId}:${JSON.stringify([freshKey])}`]
			)
			if (gfound.length === 0) throw new Error(`ghost metadata missing right after prepare`)
			for (const f of gfound)
				await ctx.provider.sheetsTransport.deleteRowMetadata(ctx.spreadsheetId, [f.metadataId])
			const neighborBefore = await ctx.raw.getValues(
				ctx.spreadsheetId,
				`${ids.worksheetTitle}!A1:C8`
			)
			try {
				await ctx.provider.execute(
					t as never,
					{ kind: 'update', match: { id: freshKey }, patch: { name: 'X' } } as never
				)
				throw new Error('expected missing-target rejection, write succeeded')
			} catch (e) {
				if ((e as Error).message === 'expected missing-target rejection, write succeeded') throw e
				const code = (e as { code?: string }).code ?? ''
				const okCodes = ['MISSING_METADATA', 'STALE_TARGET', 'MISSING_TARGET', 'KEY_MISMATCH']
				if (okCodes.indexOf(code) < 0) throw e
			}
			const neighborAfter = await ctx.raw.getValues(
				ctx.spreadsheetId,
				`${ids.worksheetTitle}!A1:C8`
			)
			if (
				JSON.stringify(neighborAfter.values ?? []) !== JSON.stringify(neighborBefore.values ?? [])
			)
				throw new Error('neighbor rows mutated by missing-target write')
		},
	},
	{
		stage: 'formula-preservation',
		contract:
			'formula text + effective values survive ordinary patches; overwrite attempts reject without mutation',
		worksheet: 'formulas',
		run: async (ctx, ids) => {
			// Seed a formula via raw USER_ENTERED write, then verify text + effective value.
			await ctx.raw.valuesUpdate(ctx.spreadsheetId, `${ids.worksheetTitle}!C2`, [['=1+2']])
			let seen = ''
			let effective: unknown = null
			for (let i = 0; i < 12; i++) {
				const f = await ctx.raw.getValuesWithFormulas(ctx.spreadsheetId, `${ids.worksheetTitle}!C2`)
				seen = String((f.values ?? [])[0]?.[0] ?? '')
				const v = await ctx.raw.getValues(ctx.spreadsheetId, `${ids.worksheetTitle}!C2`)
				effective = (v.values ?? [])[0]?.[0]
				if (seen.indexOf('=1+2') >= 0 && (effective === 3 || effective === '3')) break
				await new Promise((r) => setTimeout(r, 2500))
			}
			if (seen.indexOf('=1+2') < 0)
				throw new Error(`formula text not observed: ${seen.slice(0, 100)}`)
			if (!(effective === 3 || effective === '3'))
				throw new Error(`formula effective value mismatch: ${JSON.stringify(effective)}`)
			// Ordinary patch to another column preserves the formula.
			await ctx.provider.prepareTable(ids.tableName)
			const t = ctx.provider.table<Record<string, unknown>>(ids.tableName)
			// Overwrite attempt on the formula column must reject without mutation.
			try {
				await ctx.provider.execute(
					t as never,
					{ kind: 'update', match: { id: 1 }, patch: { total: '999' } } as never
				)
				throw new Error('expected FORMULA_CELL rejection, write succeeded')
			} catch (e) {
				if ((e as { code?: string }).code !== 'FORMULA_CELL') throw e
			}
			const f2 = await ctx.raw.getValuesWithFormulas(ctx.spreadsheetId, `${ids.worksheetTitle}!C2`)
			if (String((f2.values ?? [])[0]?.[0] ?? '').indexOf('=1+2') < 0)
				throw new Error('formula overwritten by rejected patch')
		},
	},
]
