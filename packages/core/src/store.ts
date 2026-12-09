import { BoundTable } from './bound-table'
import type { Transaction, WriteCommand, WriteTarget } from './cud'
import { AExecutor } from './cud'
import type { ATable } from './table'
import { isTable } from './table'

export type TableUpdateOptions = Pick<
	Extract<WriteCommand<object>, { kind: 'update' }>,
	'expected' | 'allowFullTable'
>
export type TableDeleteOptions = Pick<
	Extract<WriteCommand<object>, { kind: 'delete' }>,
	'expected' | 'allowFullTable'
>
export type TableMergeActions<Entry, Source> =
	| { whenMatched: (t: Entry, s: Source) => Partial<Entry>; whenNotMatched?: (s: Source) => Entry }
	| { whenMatched?: (t: Entry, s: Source) => Partial<Entry>; whenNotMatched: (s: Source) => Entry }

export abstract class AStore<Handle = unknown> extends AExecutor<Handle> {
	/**
	 * Optional per-store cross-source join policy (transparent-join-across
	 * 2.1). Plain object, no methods — consulted between global defaults and
	 * per-join requests. Transactions snapshot the parent value at
	 * `beginTransaction` (see `BoundTable` overrides); mutating the store
	 * policy mid-transaction does not affect in-flight transactions.
	 */
	joinAcrossPolicy?: import('./join-spec').JoinAcrossPolicy
	abstract beginTransaction(): Promise<Transaction<Handle>>
	abstract beginScopedTransaction(
		targets: readonly WriteTarget<unknown, Handle>[]
	): Promise<Transaction<Handle>>
	transaction<Ts extends Record<string, AnyTable<Handle>>, R>(
		targets: Ts,
		callback: (bound: { [K in keyof Ts]: Ts[K] }) => R | Promise<R>
	): Promise<Awaited<R>> {
		return runTransaction(this, targets, callback)
	}
}
type AnyTable<Handle> = ATable<any, Handle>
function txEntries<Handle>(targets: Record<string, unknown>): [string, AnyTable<Handle>][] {
	if (targets == null || typeof targets !== 'object' || Array.isArray(targets)) {
		throw new Error(
			'transaction() targets must be a record of writable roots, e.g. { users, audit }.'
		)
	}
	const out: [string, AnyTable<Handle>][] = []
	for (const key of Object.keys(targets)) {
		if (key === '__proto__' || key === 'constructor' || key === 'prototype')
			throw new Error(`transaction() target name '${key}' is reserved.`)
		const t: unknown = (targets as Record<string, unknown>)[key]
		if (!isTable(t)) {
			throw new Error(
				`transaction() target '${key}' must be a writable root with a handle (got a read-only or invalid root).`
			)
		}
		out.push([key, t as AnyTable<Handle>])
	}
	return out
}
function settledOf(trx: object): boolean {
	const s = (trx as { isSettled?: unknown }).isSettled
	return typeof s === 'boolean' ? s : false
}
export async function runTransaction<Handle, Ts extends Record<string, AnyTable<Handle>>, R>(
	store: AStore<Handle>,
	targets: Ts,
	callback: (b: { [K in keyof Ts]: Ts[K] }) => R | Promise<R>
): Promise<Awaited<R>> {
	if (typeof callback !== 'function')
		throw new Error('transaction() requires a callback receiving the bound roots.')
	const entries = txEntries(targets as Record<string, unknown>)
	for (const [key, t] of entries) {
		if (t.isTransactionBound)
			throw new Error(
				`transaction() target '${key}' is a transaction-bound root; transactions do not nest.`
			)
		if (t.store !== store)
			throw new Error(
				`transaction() target '${key}' belongs to another CUD executor; pass roots from this store.`
			)
	}
	const trx = await store.beginTransaction()
	let settled = false
	const bound: Record<string, unknown> = {}
	try {
		for (const [key, t] of entries) bound[key] = new BoundTable(t, trx)
		for (const key of Object.keys(bound))
			Object.defineProperty(bound, key, { value: bound[key], enumerable: true })
	} catch (e) {
		try {
			await trx.rollback()
		} catch {
			/* surface binding error */
		}
		settled = true
		throw e
	}
	void settled
	void settledOf
	let result: unknown
	try {
		result = await callback(bound as { [K in keyof Ts]: Ts[K] })
	} catch (cb) {
		try {
			await trx.rollback()
		} catch (rb) {
			settled = true
			throw new AggregateError([cb, rb], 'Transaction callback failed and rollback also failed.')
		}
		settled = true
		throw cb
	}
	try {
		await trx.commit()
	} catch (e) {
		settled = true
		throw e
	}
	settled = true
	return result as Awaited<R>
}
