import type { AExecutor, Transaction } from './cud'
import type { Queryable } from './query'
import type { AStore } from './store'
import { ATable } from './table'

export class BoundTable<Entry extends object, Handle = unknown> extends ATable<Entry, Handle> {
	readonly isTransactionBound = true as const
	/**
	 * Store policy snapshot taken at construction (i.e. at
	 * `beginTransaction`): later mutations of the parent store policy do not
	 * affect this transaction-bound root.
	 */
	readonly joinAcrossPolicySnapshot: import('./join-spec').JoinAcrossPolicy | undefined
	constructor(
		private base: ATable<Entry, Handle>,
		private trx: Transaction<Handle>
	) {
		super()
		this.joinAcrossPolicySnapshot = base.store.joinAcrossPolicy
			? { ...base.store.joinAcrossPolicy }
			: undefined
	}
	get handle(): Handle {
		return this.base.handle
	}
	get owner(): AExecutor<Handle> {
		return this.base.owner
	}
	get store(): AStore<Handle> {
		return this.base.store as AStore<Handle>
	}
	/**
	 * Dispatch executor: the live scoped transaction. The single cast is
	 * structural: `Transaction` exposes the same `execute` surface
	 * with legacy `WriteTarget` roots, which every `ATable` satisfies.
	 */
	get executor(): AExecutor<Handle> {
		return this.trx
	}
	protected queryable(): Queryable<Entry> {
		return this.trx.query(this.base)
	}
}
