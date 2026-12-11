/// <reference types="vite/client" />
// IDB browser fixture UI: filter/sort/page/group over provider queries plus
// validated insert/update/delete forms with visible success + error feedback.

import type { Item } from './store'
import { inventory, items, PAGE_SIZE, provider } from './store'

const el = (id: string) => document.getElementById(id) as HTMLElement
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const select = (id: string) => document.getElementById(id) as HTMLSelectElement
const btn = (id: string) => document.getElementById(id) as HTMLButtonElement

let categoryFilter = 'all'
let nameFilter = ''
let maxQty: number | null = null
let sortDesc = false
let page = 0

export function setStatus(msg: string): void {
	el('status').textContent = msg
}

export function setError(msg: string): void {
	el('error').textContent = msg
}

function filteredBase() {
	let q = inventory()
	if (categoryFilter !== 'all') q = q.where({ category: categoryFilter })
	return q
}

export async function currentRows(): Promise<Item[]> {
	let q = filteredBase()
	if (nameFilter.trim() !== '') {
		const needle = nameFilter.trim().toLowerCase()
		q = q.where((r) => r.name.toLowerCase().includes(needle))
	}
	if (maxQty !== null) {
		const cap: number = maxQty
		q = q.where((r) => r.quantity <= cap)
	}
	q = sortDesc
		? q.orderByDescending((r) => r.quantity).thenBy((r) => r.id)
		: q.orderBy((r) => r.quantity).thenBy((r) => r.id)
	return q.toArray()
}

export async function refresh(): Promise<void> {
	setError('')
	const rows = await currentRows()
	const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
	if (page >= pages) page = pages - 1
	const slice = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
	const tbody = el('rows')
	tbody.innerHTML = ''
	for (const r of slice) {
		const tr = document.createElement('tr')
		tr.dataset.id = String(r.id)
		tr.dataset.name = r.name
		tr.dataset.category = r.category
		tr.dataset.quantity = String(r.quantity)
		tr.innerHTML = `<td>${r.id}</td><td>${r.name}</td><td>${r.category}</td><td>${r.quantity}</td>`
		tbody.append(tr)
	}
	const empty = el('empty')
	empty.style.display = rows.length === 0 ? '' : 'none'
	empty.textContent = rows.length === 0 ? 'No items match the current filters.' : ''
	el('count').textContent =
		`showing ${slice.length} of ${rows.length} item(s) — page ${page + 1} of ${pages}`
	el('page-prev').toggleAttribute('disabled', page === 0)
	el('page-next').toggleAttribute('disabled', page >= pages - 1)

	const groups = await filteredBase()
		.groupBy(
			(r) => r.category,
			(key, entries) => ({ key, count: entries.count(), total: entries.sum((e) => e.quantity) })
		)
		.toArray()
	const glist = el('groups')
	glist.innerHTML = ''
	for (const g of groups.sort((a, b) => (a.key < b.key ? -1 : 1))) {
		const li = document.createElement('li')
		li.dataset.group = String(g.key)
		li.textContent = `${g.key}: ${g.count} item(s), qty ${g.total}`
		glist.append(li)
	}
}

async function insertItem(): Promise<void> {
	const id = Number(input('f-id').value)
	const name = input('f-crud-name').value.trim()
	const category = input('f-crud-category').value.trim() || 'misc'
	const quantity = Number(input('f-qty').value)
	if (!Number.isInteger(id) || !Number.isInteger(quantity) || quantity < 0 || name === '') {
		setError('Insert needs an integer id, a name, and a non-negative integer quantity.')
		return
	}
	try {
		await provider.execute(items, { kind: 'insert', rows: [{ id, name, category, quantity }] })
		setStatus(`inserted #${id}`)
		await refresh()
	} catch (e) {
		setError(`insert failed: ${(e as Error).message}`)
	}
}

async function updateQty(): Promise<void> {
	const id = Number(input('f-id').value)
	const quantity = Number(input('f-qty').value)
	if (!Number.isInteger(id) || !Number.isInteger(quantity) || quantity < 0) {
		setError('Update needs an integer id and a non-negative integer quantity.')
		return
	}
	try {
		const n = await provider.execute(items, { kind: 'update', match: { id }, patch: { quantity } })
		if (n === 0) {
			setError(`update failed: no item with id ${id}`)
			return
		}
		setStatus(`updated #${id} → qty ${quantity}`)
		await refresh()
	} catch (e) {
		setError(`update failed: ${(e as Error).message}`)
	}
}

async function deleteItem(): Promise<void> {
	const id = Number(input('f-id').value)
	if (!Number.isInteger(id)) {
		setError('Delete needs an integer id.')
		return
	}
	try {
		const n = await provider.execute(items, { kind: 'delete', match: { id } })
		if (n === 0) {
			setError(`delete failed: no item with id ${id}`)
			return
		}
		setStatus(`deleted #${id}`)
		await refresh()
	} catch (e) {
		setError(`delete failed: ${(e as Error).message}`)
	}
}

export function wireControls(hooks: {
	deleteAll: () => Promise<void>
	reset: () => Promise<void>
}): void {
	select('f-category-filter').onchange = () => {
		categoryFilter = select('f-category-filter').value
		page = 0
		void refresh()
	}
	btn('apply').onclick = () => {
		nameFilter = input('f-name-filter').value
		const raw = input('f-maxqty').value.trim()
		maxQty = raw === '' ? null : Number(raw)
		if (maxQty !== null && (!Number.isInteger(maxQty) || maxQty < 0)) {
			setError('Max qty must be a non-negative integer or empty.')
			return
		}
		sortDesc = select('f-sort').value === 'desc'
		page = 0
		void refresh()
	}
	btn('page-prev').onclick = () => {
		page = Math.max(0, page - 1)
		void refresh()
	}
	btn('page-next').onclick = () => {
		page += 1
		void refresh()
	}
	btn('do-insert').onclick = () => void insertItem()
	btn('do-update').onclick = () => void updateQty()
	btn('do-delete').onclick = () => void deleteItem()
	btn('do-delete-all').onclick = () => void hooks.deleteAll()
	btn('do-reset').onclick = () => void hooks.reset()
}
