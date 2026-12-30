// Complete optional query methods: plugins own preparation and result construction.

import type { ArrayOp } from './mem-linq'
import type { MemQueryContext } from './mem-query-context'
import type { Ordering, SyncQueryable } from './query'
import { viewSourceOf } from './view-source'

function withOrder<Entry>(
	query: MemQueryContext<Entry>,
	selector: (entry: Entry) => any,
	direction: 'asc' | 'desc',
	append: boolean
): SyncQueryable<Entry> {
	const order: Ordering<Entry> = {
		selector: query.freeze(selector as (row: never) => unknown) as (entry: Entry) => unknown,
		direction,
	}
	const last = query.ops[query.ops.length - 1]
	const ops: ArrayOp<Entry>[] = append
		? last?.kind === 'order'
			? [...query.ops.slice(0, -1), { kind: 'order', orders: [...last.orders, order] }]
			: [...query.ops, { kind: 'order', orders: [order] }]
		: [...query.ops.filter((op) => op.kind !== 'order'), { kind: 'order', orders: [order] }]
	return query.spawn(
		query.root,
		ops,
		query.owner,
		query.bindings,
		viewSourceOf(query)?.dependencies ?? []
	)
}
export function queryOrderBy<Entry>(
	this: MemQueryContext<Entry>,
	selector: (entry: Entry) => any
): SyncQueryable<Entry> {
	return withOrder(this, selector, 'asc', false)
}

export function queryOrderByDescending<Entry>(
	this: MemQueryContext<Entry>,
	selector: (entry: Entry) => any
): SyncQueryable<Entry> {
	return withOrder(this, selector, 'desc', false)
}

export function queryThenBy<Entry>(
	this: MemQueryContext<Entry>,
	selector: (entry: Entry) => any
): SyncQueryable<Entry> {
	return withOrder(this, selector, 'asc', true)
}

export function queryThenByDescending<Entry>(
	this: MemQueryContext<Entry>,
	selector: (entry: Entry) => any
): SyncQueryable<Entry> {
	return withOrder(this, selector, 'desc', true)
}

export function queryOrder<Entry>(this: MemQueryContext<Entry>): SyncQueryable<Entry> {
	return withOrder(this, (x) => x as unknown as any, 'asc', false)
}

export function queryOrderDescending<Entry>(this: MemQueryContext<Entry>): SyncQueryable<Entry> {
	return withOrder(this, (x) => x as unknown as any, 'desc', false)
}
