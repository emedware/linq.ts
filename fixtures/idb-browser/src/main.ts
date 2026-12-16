/// <reference types="vite/client" />
// Fixture entry: renders controls, seeds once, enables the app.

import { deleteAllItems, ensureSeeded, resetFixture, runCacheScenario } from './store'
import { refresh, setError, setStatus, wireControls } from './ui'

function render(): void {
	document.body.innerHTML = `
<h1>IDB browser fixture</h1>
<p id="status">loading…</p>
<p id="error" role="alert" style="color:red"></p>
<fieldset>
	<legend>Filters (provider queries)</legend>
	<label>category
		<select id="f-category-filter">
			<option value="all">all</option>
			<option value="fruit">fruit</option>
			<option value="veg">veg</option>
			<option value="office">office</option>
			<option value="tools">tools</option>
			<option value="zzz-none">zzz-none</option>
		</select>
	</label>
	<label>name contains <input id="f-name-filter" size="12" placeholder="client fallback" /></label>
	<label>max qty <input id="f-maxqty" size="6" placeholder="client fallback" /></label>
	<label>sort <select id="f-sort"><option value="asc">qty ↑ then id</option><option value="desc">qty ↓ then id</option></select></label>
	<button id="apply">Apply</button>
</fieldset>
<fieldset>
	<legend>Rows</legend>
	<table><thead><tr><th>id</th><th>name</th><th>category</th><th>qty</th></tr></thead>
	<tbody id="rows"></tbody></table>
	<p id="empty" style="display:none"></p>
	<p id="count"></p>
	<button id="page-prev">prev</button>
	<button id="page-next">next</button>
</fieldset>
<fieldset>
	<legend>Category summaries (active filters, before paging)</legend>
	<ul id="groups"></ul>
</fieldset>
<fieldset>
	<legend>Mutations (provider writes)</legend>
	<label>id <input id="f-id" size="6" /></label>
	<label>name <input id="f-crud-name" size="12" /></label>
	<label>category <input id="f-crud-category" size="10" /></label>
	<label>qty <input id="f-qty" size="6" /></label>
	<button id="do-insert">insert</button>
	<button id="do-update">update qty</button>
	<button id="do-delete">delete</button>
	<button id="do-delete-all">delete all</button>
	<button id="do-reset">reset fixture</button>
</fieldset>
`
}

render()
wireControls({
	deleteAll: async () => {
		const n = await deleteAllItems()
		setStatus(`deleted all (${n} row(s)); reload stays empty until reset`)
		await refresh()
	},
	reset: async () => {
		await resetFixture()
		setStatus('fixture reset to seed')
		await refresh()
	},
})
void ensureSeeded()
	.then(() =>
		runCacheScenario().then((log) => {
			;(globalThis as unknown as { __cacheLog?: string }).__cacheLog = log
		})
	)
	.then(() => refresh())
	.then(() => setStatus('ready'))
	.catch((e) => setError(`init failed: ${(e as Error).message}`))
