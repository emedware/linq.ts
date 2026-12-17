;(() => {
	window.__sheetsMock = {
		token: 'synthetic-token',
		requests: [],
		appendCalls: 0,
		uncertainAppend: false,
		forceAuthError: false,
		quotaFailures: 0,
		quotaHits: 0,
		users: [{ id: 1, name: 'Ada', total: 10 }],
		formulaWrites: 0,
		formulaCells: true,
		meta: [],
		nextMeta: 5001,
	}
	const state = window.__sheetsMock
	const metaValue = (row) => {
		return `tbl_users:${JSON.stringify([row.id])}`
	}
	state.meta = state.users.map((row, i) => ({
		id: state.nextMeta + i,
		value: metaValue(row),
		row: i + 2,
	}))
	state.nextMeta += state.users.length
	const json = (body, status) => {
		return new Response(JSON.stringify(body), {
			status: status || 200,
			headers: { 'Content-Type': 'application/json' },
		})
	}
	const record = (op, url) => {
		state.requests.push({ op: op, url: String(url).slice(0, 160) })
	}
	const gisStub = {
		accounts: {
			oauth2: {
				initTokenClient: (opts) => ({
					requestAccessToken: () => {
						opts.callback({ access_token: state.token, expires_in: 3600 })
					},
				}),
			},
		},
	}
	window.__gisStub = gisStub
	window.google = gisStub
	const origCreate = document.createElement.bind(document)
	document.createElement = (tag, opts) => {
		const el = origCreate(tag, opts)
		if (String(tag).toLowerCase() === 'script') {
			const _origSet = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src').set
			Object.defineProperty(el, 'src', {
				configurable: true,
				get: function () {
					return this.getAttribute('src') || ''
				},
				set: function (v) {
					this.setAttribute('src', v)
					if (String(v).indexOf('accounts.google.com/gsi/client') >= 0) {
						window.google = window.__gisStub
						queueMicrotask(() => {
							if (this.onload) this.onload()
						})
					}
				},
			})
		}
		return el
	}
	window.__sheetsSummary = () => {
		const ops = []
		for (let i = 0; i < state.requests.length; i++) ops.push(state.requests[i].op)
		return ops.join(String.fromCharCode(44)) + String.fromCharCode(124) + state.appendCalls
	}
	window.__sheetsUrls = () => {
		const urls = []
		for (let j = 0; j < state.requests.length; j++) urls.push(state.requests[j].url)
		return urls.join(String.fromCharCode(44)).slice(0, 600)
	}
	const origFetch = window.fetch.bind(window)
	const rowCells = (r) => {
		const totalCell = {
			effectiveValue: { numberValue: r.total === undefined ? null : r.total },
			formattedValue: r.total === undefined || r.total === null ? null : String(r.total),
		}
		if (r.id === 1) totalCell.formula = '=A2*2'
		return [
			{ effectiveValue: { numberValue: r.id }, formattedValue: String(r.id) },
			{ effectiveValue: { stringValue: r.name }, formattedValue: r.name },
			totalCell,
		]
	}
	const gridRows = (rows) => {
		return {
			sheets: [{ data: [{ startRow: 1, rowData: rows.map((r) => ({ values: rowCells(r) })) }] }],
		}
	}
	window.fetch = async (url, init) => {
		init = init || {}
		let b2
		let b3
		let b4
		let body
		let cells
		let d
		let did
		let e
		let f
		let found

		let mid
		let mm
		let nid
		let num
		let r
		let replies
		let row
		let str
		let target
		let tot

		let vals
		let want
		const u = String(url)
		const isSheets = u.indexOf('sheets.googleapis.com') >= 0
		const isGis = u.indexOf('accounts.google.com') >= 0
		if (!isSheets && !isGis) return origFetch(url, init)
		if (isGis) return json({})
		if (state.forceAuthError) return json({ error: { message: 'Invalid Credentials' } }, 401)
		record('fetch', u)
		if (state.quotaFailures > 0) {
			state.quotaFailures--
			state.quotaHits++
			return new Response(
				JSON.stringify({
					error: {
						message: 'Quota exceeded for quota metric requests per minute',
						status: 'RESOURCE_EXHAUSTED',
					},
				}),
				{
					status: 429,
					headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
				}
			)
		}
		if (u.indexOf('includeGridData=false') >= 0) {
			return json({
				sheets: [
					{
						properties: { sheetId: 101, title: 'Sheet1' },
						tables: [
							{
								name: 'Users',
								tableId: 'tbl_users',
								range: {
									startRowIndex: 0,
									endRowIndex: 100,
									startColumnIndex: 0,
									endColumnIndex: 3,
								},
								columnProperties: [
									{ columnIndex: 0, columnName: 'id', columnType: 'NUMBER' },
									{ columnIndex: 1, columnName: 'name', columnType: 'TEXT' },
									{ columnIndex: 2, columnName: 'total', columnType: 'NUMBER' },
								],
							},
						],
					},
				],
			})
		}
		if (u.indexOf(':getByDataFilter') >= 0 && u.indexOf('/values/') < 0) {
			body = JSON.parse(String(init?.body || '{}'))
			f = (body.dataFilters || [])[0] || {}
			if (f.gridRange) return json(gridRows(state.users))
			mid = f.developerMetadataLookup?.metadataId
			found = null
			for (let i = 0; i < state.meta.length; i++)
				if (state.meta[i].id === mid) found = state.meta[i]
			if (!found) return json({ sheets: [] })
			row = state.users[found.row - 2]
			if (!row) return json({ sheets: [] })
			return json({
				sheets: [{ data: [{ startRow: found.row - 1, rowData: [{ values: rowCells(row) }] }] }],
				matchedDeveloperMetadata: [
					{
						developerMetadata: {
							metadataId: found.id,
							location: {
								dimensionRange: {
									sheetId: 101,
									dimension: 'ROWS',
									startIndex: found.row - 1,
									endIndex: found.row,
								},
							},
						},
					},
				],
			})
		}
		if (u.indexOf('/developerMetadata:search') >= 0) {
			b2 = JSON.parse(String(init?.body || '{}'))
			want = {}
			;(b2.dataFilters || []).forEach((d) => {
				want[d.developerMetadataLookup.metadataValue] = true
			})
			return json({
				matchedDeveloperMetadata: state.meta
					.filter((m) => want[m.value])
					.map((m) => ({
						developerMetadata: {
							metadataId: m.id,
							metadataValue: m.value,
							location: {
								dimensionRange: {
									sheetId: 101,
									dimension: 'ROWS',
									startIndex: m.row - 1,
									endIndex: m.row,
								},
							},
						},
					})),
			})
		}
		if (u.indexOf(':batchUpdate') >= 0 && u.indexOf('values:batchUpdateByDataFilter') < 0) {
			b3 = JSON.parse(String(init?.body || '{}'))
			replies = []
			for (let k = 0; k < (b3.requests || []).length; k++) {
				r = b3.requests[k]
				if (r.createDeveloperMetadata) {
					nid = state.nextMeta++
					state.meta.push({
						id: nid,
						value: r.createDeveloperMetadata.developerMetadata.metadataValue,
						row: r.createDeveloperMetadata.developerMetadata.location.dimensionRange.startIndex + 1,
					})
					replies.push({ createDeveloperMetadata: { developerMetadata: { metadataId: nid } } })
				} else if (r.deleteDeveloperMetadata) {
					did = r.deleteDeveloperMetadata.dataFilter.developerMetadataLookup.metadataId
					state.meta = state.meta.filter((m) => m.id !== did)
					replies.push({})
				} else if (r.appendCells) {
					state.appendCalls++
					if (state.uncertainAppend) {
						e = new TypeError('socket hang up')
						e.indeterminate = true
						throw e
					}
					cells = (r.appendCells.rows || [])[0]?.values || []
					num = cells[0]?.userEnteredValue
						? cells[0].userEnteredValue.numberValue !== undefined
							? cells[0].userEnteredValue.numberValue
							: cells[0].userEnteredValue.stringValue
						: null
					str = cells[1]?.userEnteredValue
						? cells[1].userEnteredValue.stringValue !== undefined
							? cells[1].userEnteredValue.stringValue
							: cells[1].userEnteredValue.numberValue
						: null
					tot = cells[2]?.userEnteredValue
						? cells[2].userEnteredValue.numberValue !== undefined
							? cells[2].userEnteredValue.numberValue
							: cells[2].userEnteredValue.stringValue
						: null
					state.users.push({
						id: Number(num),
						name: String(str),
						total: tot === null ? null : Number(tot),
					})
					replies.push({
						appendCells: {
							updates: {
								updatedRange: `'Sheet1'!A${state.users.length + 1}:B${state.users.length + 1}`,
							},
						},
					})
				}
			}
			return json({ replies: replies })
		}
		if (u.indexOf('values:batchUpdateByDataFilter') >= 0) {
			state.formulaWrites++
			b4 = JSON.parse(String(init?.body || '{}'))
			for (let j = 0; j < (b4.data || []).length; j++) {
				d = b4.data[j]
				mm = null
				for (let q = 0; q < state.meta.length; q++)
					if (state.meta[q].id === d.dataFilter.developerMetadataLookup.metadataId)
						mm = state.meta[q]
				if (!mm) return json({ error: { message: 'not found' } }, 404)
				target = state.users[mm.row - 2]
				vals = (d.values || [])[0] || []
				if (vals[1] !== null && vals[1] !== undefined) target.name = String(vals[1])
			}
			return json({ totalUpdatedRows: (b4.data || []).length })
		}
		if (u.indexOf('/values/') >= 0) return json({ values: [['id', 'name', 'total']] })
		return json({ error: { message: 'unexpected mock endpoint' } }, 500)
	}
})()
