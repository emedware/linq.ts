/// <reference types="vite/client" />
// Sheets FE fixture: login -> discover -> query -> prepare -> insert/update/delete.
// Runs against a real spreadsheet with the packed library (not workspace:*).

import { createDurableBatchExecutor, DurableBatchRegistry } from '@linq.ts/core/durable-batches'
import { GoogleSheetsStore, type SheetsError } from '@linq.ts/google-sheets'
import {
	clearGoogleAccessToken,
	createFetchSheetsTransport,
	requestGoogleAccessToken,
} from '@linq.ts/google-sheets/auth-browser'
import { createSheetsRequestScheduler } from '@linq.ts/google-sheets/scheduling'
import { createIdbDurableBatchStorage, durableJournalDbConfig } from '@linq.ts/idb/durable-batches'

type Row = Record<string, unknown>

const el = (id: string) => document.getElementById(id) as HTMLElement
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const btn = (id: string) => document.getElementById(id) as HTMLButtonElement

function log(msg: string) {
	const box = el('out')
	const line = document.createElement('div')
	line.textContent = msg
	box.prepend(line)
}

function errText(e: unknown): string {
	const s = e as Partial<SheetsError> & Error & { context?: unknown; retryability?: unknown }
	const extra =
		s.context != null || s.retryability != null
			? ` | context=${JSON.stringify(s.context ?? null)} retry=${String(s.retryability ?? '')}`
			: ''
	// Full object in devtools for debugging (message alone hides context/stack).
	try {
		// biome-ignore lint/suspicious/noConsole: fixture debug surface
		console.error('[sheets-fe]', e)
	} catch {
		/* ignore */
	}
	return `${s.name ?? 'Error'}(${(s as { code?: string }).code ?? 'UNKNOWN'}): ${s.message}${extra}`
}

let token: string | null = null
let provider: GoogleSheetsStore | null = null
let requestCount = 0

function spreadsheetId(): string {
	return input('spreadsheet').value.trim()
}

function saveSpreadsheet(id: string) {
	try {
		localStorage.setItem('sheets-fe:spreadsheetId', id)
	} catch {
		// spreadsheet id convenience only; tokens never persisted
	}
	const url = new URL(location.href)
	url.searchParams.set('spreadsheetId', id)
	history.replaceState(null, '', url)
}

function providerOrThrow(): GoogleSheetsStore {
	if (!provider) throw new Error('Log in first.')
	return provider
}

let transportRef:
	| ({ getSpreadsheetMetadata(sid: string): Promise<any> } & Record<string, any>)
	| null = null
// One shared scheduler for the whole fixture session (task 5.2): the abort,
// shared-transport and deferral scenarios below all coordinate through it.
const fixtureScheduler = createSheetsRequestScheduler({ backoffBaseMs: 25, maxAttempts: 8 })
;(window as any).__fixtureScheduler = fixtureScheduler
let lastMeta: { tableName: string; columns: { columnName: string }[] }[] | null = null

function currentTable(): string {
	return input('table').value.trim() || 'Users'
}

function currentKeys(): string[] {
	return input('keys')
		.value.split(',')
		.map((s) => s.trim())
		.filter((s) => s.length > 0)
}

function rebuildProvider(id: string): void {
	if (!transportRef) throw new Error('Log in first.')
	const table = currentTable()
	const keys = currentKeys()
	provider = new GoogleSheetsStore(
		{ spreadsheetId: id, keys: keys.length > 0 ? [{ tableName: table, keys }] : [] },
		transportRef as any
	)
}

function ensureProvider(): GoogleSheetsStore {
	rebuildProvider(spreadsheetId())
	return providerOrThrow()
}
async function refreshTables() {
	const p = providerOrThrow()
	let meta: {
		tables: {
			tableName: string
			tableId: string
			columns: { columnName: string; columnType: string }[]
		}[]
	}
	try {
		meta = await p.sheetsTransport.getSpreadsheetMetadata(spreadsheetId())
	} catch (e) {
		log(`discovery failed: ${errText(e)}`)
		return
	}
	try {
		const parsed = JSON.stringify(meta).slice(0, 2000)
		log(`discovery parsed: ${parsed}`)
	} catch {
		/* ignore */
	}
	const list = el('tables')
	list.innerHTML = ''
	for (const t of meta.tables) {
		const li = document.createElement('li')
		li.textContent = `${t.tableName} [${t.tableId}] cols: ${t.columns.map((c: { columnName: string; columnType: string }) => `${c.columnName}:${c.columnType}`).join(', ')}`
		const use = document.createElement('button')
		use.textContent = 'use'
		use.onclick = () => {
			input('table').value = t.tableName
			const cols = t.columns.map((c: { columnName: string }) => c.columnName)
			const cur = input('keys')
				.value.split(',')
				.map((s: string) => s.trim())
				.filter((s: string) => s.length > 0)
			const ok = cur.length > 0 && cur.every((k: string) => cols.includes(k))
			if (!ok) input('keys').value = cols[0] ?? 'id'
			void runQuery()
		}
		li.append(' ', use)
		list.append(li)
	}
	lastMeta = meta.tables
	log(`discovered ${meta.tables.length} table(s)`)
}

async function runQuery() {
	const p = ensureProvider()
	const table = currentTable()
	try {
		const rows = await p.from<Row>(table).take(20).toArray()
		log(`query ${table}: ${rows.length} row(s)`)
		el('rows').textContent = JSON.stringify(rows.slice(0, 20), null, 2)
	} catch (e) {
		log(`query failed: ${errText(e)}`)
	}
}

async function prepare() {
	const keys = currentKeys()
	if (keys.length === 0) {
		log(
			'prepare needs keys: fill the keys box with comma-separated native column names (see List tables), e.g. the first column shown'
		)
		return
	}
	const p = ensureProvider()
	const table = currentTable()
	try {
		const res = await p.prepareTable(table)
		const seen = await p.from<Row>(table).take(20).toArray()
		const diag = await p.sheetsTransport.findRowMetadata(spreadsheetId(), 'linq.ts/row-id', [
			`1888020018:${JSON.stringify([3])}`,
			`1888020018:${JSON.stringify([1])}`,
			`1888020018:${JSON.stringify(['3'])}`,
		])
		log(`metadata scan: ${JSON.stringify(diag).slice(0, 600)}`)
		log(
			`prepareTable ${table}: prepared=${res.prepared} skipped=${res.skipped} reconciled=${(res as { reconciled?: number }).reconciled ?? 0} visible=${JSON.stringify(seen).slice(0, 500)}`
		)
	} catch (e) {
		const known =
			lastMeta?.find((m) => m.tableName === table)?.columns.map((c) => c.columnName) ?? []
		const hint =
			known.length > 0
				? ` native columns=[${known.join(', ')}] keys=[${currentKeys().join(', ')}]`
				: ''
		log(`prepare failed: ${errText(e)}${hint}`)
	}
}
async function insertRow() {
	const p = ensureProvider()
	const table = currentTable()
	try {
		const row = JSON.parse(input('rowjson').value || '{}') as Row
		const n = await p.execute(p.table<Row>(table), { kind: 'insert', rows: [row] })
		log(`insert: affected=${n}`)
	} catch (e) {
		log(`insert failed: ${errText(e)}`)
	}
}

async function updateRow() {
	const p = ensureProvider()
	const table = currentTable()
	try {
		const match = JSON.parse(input('matchjson').value || '{}') as Row
		const patch = JSON.parse(input('rowjson').value || '{}') as Row
		log(`update match=${JSON.stringify(match)} patch=${JSON.stringify(patch)}`)
		const origRBM = p.sheetsTransport.readByMetadata.bind(p.sheetsTransport)
		const seen: unknown[] = []
		p.sheetsTransport.readByMetadata = (async (sid: string, mids: readonly number[]) => {
			seen.push([...mids])
			const r = await origRBM(sid, mids)
			log(`verify read mids=${JSON.stringify(mids)} rows=${JSON.stringify(r).slice(0, 900)}`)
			return r
		}) as typeof p.sheetsTransport.readByMetadata
		const n = await p.execute(p.table<Row>(table), { kind: 'update', match, patch })
		log(`update: affected=${n}`)
	} catch (e) {
		log(`update failed: ${errText(e)}`)
	}
}

async function deleteRow() {
	const p = ensureProvider()
	const table = currentTable()
	try {
		const match = JSON.parse(input('matchjson').value || '{}') as Row
		const n = await p.execute(p.table<Row>(table), { kind: 'delete', match })
		log(`delete: affected=${n}`)
	} catch (e) {
		log(`delete failed: ${errText(e)}`)
	}
}

async function login() {
	const gisStub = (window as any).__gisStub as
		| { accounts?: { oauth2?: { initTokenClient?: unknown } } }
		| undefined
	const clientId =
		typeof gisStub?.accounts?.oauth2?.initTokenClient === 'function'
			? 'mocked-harness-client-id'
			: ((import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ?? '')
	if (!clientId) {
		log('missing VITE_GOOGLE_CLIENT_ID (see .env.example)')
		return
	}
	const id = spreadsheetId()
	if (!id) {
		log('paste a spreadsheetId first')
		return
	}
	try {
		token = await requestGoogleAccessToken({ clientId })
		const held = token
		const transport = createFetchSheetsTransport(() => held, { scheduler: fixtureScheduler })
		const origAppend = transport.appendToTable.bind(transport)
		transport.appendToTable = async (sid: string, tableId: string, values: (unknown | null)[]) => {
			const res = await origAppend(sid, tableId, values)
			log(`append reply: tableId=${tableId} rowIndex=${res.appendedRowIndex}`)
			return res
		}
		requestCount = 0
		const orig = transport.getSpreadsheetMetadata.bind(transport)
		transport.getSpreadsheetMetadata = async (sid: string) => {
			requestCount++
			return orig(sid)
		}
		transportRef = transport
		rebuildProvider(id)
		saveSpreadsheet(id)
		el('status').textContent = `logged in (token in memory only; requests=${requestCount})`
		log('login ok; listing tables...')
		await refreshTables()
	} catch (e) {
		log(`login failed: ${errText(e)}`)
	}
}

/**
 * Scheduling scenarios (task 5.2), driven by check-part2 via window hooks:
 *  - queued abort: a call cancelled while waiting never dispatches;
 *  - two transports sharing one explicitly configured scheduler coordinate;
 *  - server quota-deferral: a quota-deferred response keeps the caller
 *    pending and re-sends the identical frozen request (same requestId);
 *  - journal recovery: a durable envelope prepared before a simulated
 *    close/reopen (fresh executor + storage over the same IDB) replays
 *    with its exact ID/payload intact.
 */
async function runSchedulingScenarios(): Promise<string> {
	const out: Record<string, unknown> = {}
	const sched = fixtureScheduler

	// (a) Queued abort: exhaust the read budget, queue a call, abort it.
	const abortStore = createSheetsRequestScheduler({
		backoffBaseMs: 25,
		perPrincipalPerMinute: 1,
		perProjectPerMinute: 1000,
	})
	let dispatched = 0
	await abortStore.schedule(async () => ++dispatched, { kind: 'read', principal: 'abort-probe' })
	const ac = new AbortController()
	const queued = abortStore.schedule(
		async () => {
			dispatched += 100
			return 'should-not-run'
		},
		{ kind: 'read', principal: 'abort-probe', signal: ac.signal }
	)
	ac.abort()
	let abortOutcome = 'pending'
	try {
		await queued
		abortOutcome = 'resolved'
	} catch (e) {
		abortOutcome = (e as Error).name
	}
	out.abortOutcome = abortOutcome
	out.abortDispatched = dispatched

	// (b) Two transports, one shared scheduler: a quota burst on transport A
	// is absorbed by the shared retry owner; transport B reads through it.
	const mock = (window as any).__sheetsMock as { quotaFailures: number; quotaHits: number }
	if (mock && transportRef) {
		mock.quotaFailures = 1
		const t2 = createFetchSheetsTransport(() => 'synthetic-token', { scheduler: sched })
		const probe = await sched.schedule(() => (t2 as any).getSpreadsheetMetadata(spreadsheetId()), {
			kind: 'read',
			operation: 'shared-probe',
		})
		out.sharedProbeTables = (probe as any)?.tables?.length ?? -1
		out.quotaHits = mock.quotaHits
	}

	// (c) Server deferral: fake endpoint defers once with retryAfterMs, then
	// accepts the SAME CoordRequest (identical requestId + payload).
	const { SheetsCoordinationClient } = await import('@linq.ts/google-sheets/coordination')
	const seenIds: string[] = []
	let deferrals = 1
	const endpoint = {
		async call(req: any) {
			seenIds.push(req.requestId)
			if (deferrals > 0) {
				deferrals--
				return {
					version: 1,
					requestId: req.requestId,
					outcome: 'quota-deferred',
					message: 'quota deferred',
					retryable: true,
					retryAfterMs: 30,
					quotaScope: 'write-quota',
				}
			}
			return { version: 1, requestId: req.requestId, outcome: 'ok', affected: 1 }
		},
	}
	const client = new SheetsCoordinationClient({
		spreadsheetId: spreadsheetId(),
		transport: endpoint as any,
		scheduler: sched,
	})
	const res = await client.executeWrite({
		tableName: 'Users',
		keys: ['id'],
		command: { kind: 'insert', rows: [{ id: 77 }] },
		requestId: 'browser-defer-1',
	})
	out.deferOutcome = res.outcome
	out.deferIds = seenIds

	// (d) Journal recovery across close/reopen: prepare + dispatch against a
	// deferring endpoint, then a FRESH executor/storage over the same IDB
	// recovers the unresolved envelope with identity/payload intact.
	const storage1 = createIdbDurableBatchStorage(durableJournalDbConfig('sheets-fe-journal'))
	const registry = new DurableBatchRegistry()
	const dispatchIds: string[] = []
	let journalDeferrals = 1
	registry.register({
		operationKind: 'sheets.coordinated',
		replaySafe: true,
		resolveAuth: () => null,
		dispatch: async (payload: any) => {
			dispatchIds.push(payload.requestId)
			if (journalDeferrals > 0) {
				journalDeferrals--
				const err = new Error('quota deferred') as Error & {
					quotaDeferred?: boolean
					retryAfterMs?: number
				}
				err.name = 'SheetsCoordinationError'
				err.quotaDeferred = true
				err.retryAfterMs = 30
				throw err
			}
			return { outcome: 'ok' }
		},
		queryOutcome: async () => null,
	})
	const exec1 = createDurableBatchExecutor({ storage: storage1, registry, ownerGeneration: 1 })
	const envelope = await exec1.prepare({
		requestId: 'browser-journal-1',
		operationKind: 'sheets.coordinated',
		scope: { endpoint: 'sheets-coordination', storeId: spreadsheetId() },
		payload: {
			version: 1,
			requestId: 'browser-journal-1',
			operation: 'sheets.write',
			spreadsheetId: spreadsheetId(),
			tableName: 'Users',
			command: { kind: 'insert', rows: [{ id: 88 }] },
		},
	})
	const first = await exec1
		.execute(envelope.requestId)
		.catch((e: unknown) => ({ status: 'threw', note: String(e) }))
	out.journalFirst = (first as any).status
	// Simulate close/reopen: brand-new storage + executor, same database.
	const storage2 = createIdbDurableBatchStorage(durableJournalDbConfig('sheets-fe-journal'))
	const recovered = await storage2.get('browser-journal-1')
	out.journalRecovered = recovered
		? { requestId: recovered.requestId, state: recovered.state, payloadJson: recovered.payloadJson }
		: null
	const exec2 = createDurableBatchExecutor({ storage: storage2, registry, ownerGeneration: 2 })
	const second = await exec2
		.takeover('browser-journal-1')
		.then((env) => exec2.execute(env.requestId))
	out.journalSecond = second.status
	out.journalDispatchIds = dispatchIds
	return JSON.stringify(out)
}
;(window as any).__runSchedulingScenarios = runSchedulingScenarios

function logout() {
	token = null
	provider = null
	clearGoogleAccessToken()
	el('status').textContent = 'logged out'
	log('logged out; in-memory token cleared')
}
function init() {
	const params = new URLSearchParams(location.search)
	const fromUrl = params.get('spreadsheetId') ?? ''
	let fromStore = ''
	try {
		fromStore = localStorage.getItem('sheets-fe:spreadsheetId') ?? ''
	} catch {
		fromStore = ''
	}
	const envDefault = (import.meta.env.VITE_SPREADSHEET_ID as string | undefined) ?? ''
	input('spreadsheet').value = fromUrl || fromStore || envDefault
	input('table').value = 'Users'
	input('keys').value = (import.meta.env.VITE_SHEETS_KEYS as string | undefined) ?? 'id'
	input('rowjson').value = JSON.stringify({ id: 3, name: 'Cy' })
	input('matchjson').value = JSON.stringify({ id: 3 })
	btn('login').onclick = () => void login()
	btn('logout').onclick = () => logout()
	btn('tables-btn').onclick = () => void refreshTables()
	btn('query').onclick = () => void runQuery()
	btn('prepare').onclick = () => void prepare()
	btn('insert').onclick = () => void insertRow()
	btn('update').onclick = () => void updateRow()
	btn('delete').onclick = () => void deleteRow()
}

document.body.innerHTML = `
<h1>Sheets FE fixture</h1>
<p id="status">logged out</p>
<label>spreadsheetId <input id="spreadsheet" size="60" /></label>
<button id="login">Login with Google</button>
<button id="logout">Logout</button>
<hr />
<button id="tables-btn">List tables</button>
<ul id="tables"></ul>
<label>table <input id="table" /></label>
<label>keys (comma-separated) <input id="keys" size="30" /></label>
<button id="query">Run from(table).take(20)</button>
<button id="prepare">prepareTable</button>
<pre id="rows"></pre>
<label>row/patch JSON <input id="rowjson" size="60" /></label>
<label>match JSON <input id="matchjson" size="40" /></label>
<button id="insert">insert</button>
<button id="update">update</button>
<button id="delete">delete</button>
<h2>log (diagnostics + AUTH/INDETERMINATE/FORMULA_CELL surface here)</h2>
<div id="out"></div>
`
init()
