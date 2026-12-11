/// <reference types="vite/client" />
// Sheets FE fixture: login -> discover -> query -> prepare -> insert/update/delete.
// Runs against a real spreadsheet with the packed library (not workspace:*).

import { GoogleSheetsStore, type SheetsError } from '@linq.ts/google-sheets'
import {
	clearGoogleAccessToken,
	createFetchSheetsTransport,
	requestGoogleAccessToken,
} from '@linq.ts/google-sheets/auth-browser'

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
		const transport = createFetchSheetsTransport(() => held)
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
