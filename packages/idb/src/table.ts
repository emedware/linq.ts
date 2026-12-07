import type { QuerySource } from '@linq.ts/core/provide'
import { type AStore, ATable } from '@linq.ts/core/provide'
import { IndexedDbQuerySource } from './source'
import type { IndexedDbConfig, IndexedDbDiagnostics } from './types'

export class IndexedDbTable<Entry extends object> extends ATable<Entry, string> {
	private readonly query: IndexedDbQuerySource<Entry>
	constructor(
		readonly owner: AStore<string>,
		config: IndexedDbConfig,
		private readonly storeNameValue: string
	) {
		super()
		const diag = (owner as unknown as { __diagnostics?: IndexedDbDiagnostics }).__diagnostics
		this.query = new IndexedDbQuerySource<Entry>(config, storeNameValue, [], this.owner, diag)
	}
	get handle(): string {
		return this.storeNameValue
	}
	get store(): AStore<string> {
		return this.owner
	}
	protected querySource(): QuerySource<Entry> {
		return this.query
	}
}
