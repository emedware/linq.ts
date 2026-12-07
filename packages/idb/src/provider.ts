import {
	AExecutor,
	AStore,
	assertReadableSource,
	assertWriteAllowed,
	type IterableRoot,
	MemQuerySource,
	type QueryProvider,
	type QuerySource,
	type Transaction,
	type WriteCommand,
	type WriteTarget,
} from '@linq.ts/core/provide'
import { runIdbCommand } from './cud'
import { IndexedDbTable } from './table'
import type { IndexedDbConfig, IndexedDbDiagnostics } from './types'

function* rangeGen(start: number, count: number): Generator<number> {
	for (let i = 0; i < count; i++) yield start + i
}
function* repeatGen<T>(value: T, count: number): Generator<T> {
	for (let i = 0; i < count; i++) yield value
}

export class IndexedDbStore extends AStore<string> implements QueryProvider {
	get owner(): AExecutor<string> {
		return this
	}
	constructor(
		private readonly config: IndexedDbConfig,
		private readonly diagnostics?: IndexedDbDiagnostics
	) {
		super()
	}
	get __diagnostics(): IndexedDbDiagnostics | undefined {
		return this.diagnostics
	}
	get __config(): IndexedDbConfig {
		return this.config
	}
	from<Entry extends object>(storeName: string): IndexedDbTable<Entry>
	from<Entry>(storeName: never): QuerySource<Entry>
	from<Entry>(storeName: string): IndexedDbTable<Entry & object> {
		return this.store<Entry & object>(storeName)
	}
	store<Entry extends object>(storeName: string): IndexedDbTable<Entry> {
		if (!this.config.stores[storeName])
			throw new Error(
				`IndexedDB store '${storeName}' is not declared in the provider schema (db '${this.config.dbName}'). Declare it under \`stores: { ${storeName}: { ... } }\`.`
			)
		return new IndexedDbTable<Entry>(this, this.config, storeName)
	}
	range(start: number, count: number): QuerySource<number> {
		if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0)
			throw new Error(
				`range(start, count) requires integers with count >= 0, got ${start}, ${count}`
			)
		return MemQuerySource.from(
			{ [Symbol.iterator]: () => rangeGen(start, count) } as IterableRoot<number>,
			this.owner
		)
	}
	repeat<T>(value: T, count: number): QuerySource<T> {
		if (!Number.isInteger(count) || count < 0)
			throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
		return MemQuerySource.from(
			{ [Symbol.iterator]: () => repeatGen(value, count) } as IterableRoot<T>,
			this.owner
		)
	}
	empty<T>(): QuerySource<T> {
		return MemQuerySource.from([] as IterableRoot<T>, this.owner)
	}
	beginTransaction(): Promise<IndexedDbTransaction> {
		return Promise.resolve(new IndexedDbTransaction(this, this.config))
	}
	beginScopedTransaction(
		targets: readonly import('@linq.ts/core/provide').WriteTarget<object, string>[]
	): Promise<IndexedDbTransaction> {
		for (const target of targets) {
			if (target == null || typeof target !== 'object' || !('handle' in target)) {
				throw new Error('Transaction target must be a writable root with a handle.')
			}
			if (target.owner !== this.owner) {
				throw new Error('Write target belongs to another CUD executor.')
			}
		}
		return Promise.resolve(new IndexedDbTransaction(this, this.config))
	}
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Promise<number>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		this.guardTarget(target as import('@linq.ts/core/provide').ATable<Target, string>, command)
		if (command.kind === 'mergeFrom') {
			assertReadableSource(command.source, 'mergeFrom')
			throw new Error(
				'IndexedDB mergeFrom is not supported: multi-store atomic transactions need shared IDBDatabase scope the provider does not coordinate. Stage reads per store and write per-store instead.'
			)
		}
		return runIdbCommand(this.config, target, command, result) as Promise<
			number | readonly Target[]
		>
	}
	override async execute<Target extends object, Source>(
		target: import('@linq.ts/core/provide').ATable<Target, string>,
		command: WriteCommand<Target, Source>
	): Promise<number> {
		this.guardTarget(target, command)
		if (command.kind === 'mergeFrom') {
			assertReadableSource(command.source, 'mergeFrom')
			throw new Error(
				'IndexedDB mergeFrom is not supported: multi-store atomic transactions need shared IDBDatabase scope the provider does not coordinate. Stage reads per store and write per-store instead.'
			)
		}
		return runIdbCommand(this.config, target, command, 'count') as Promise<number>
	}
	private guardTarget<Target extends object, Source>(
		t: import('@linq.ts/core/provide').ATable<Target, string>,
		c: WriteCommand<Target, Source>
	): void {
		const store: AStore<string> = t.store
		if (store !== (this as unknown as AStore<string>) || t.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(c)
	}
}
export class IndexedDbTransaction extends AExecutor<string> implements Transaction<string> {
	private settled = false
	constructor(
		private readonly parent: IndexedDbStore,
		private readonly config: IndexedDbConfig
	) {
		super()
	}
	get owner(): AExecutor<string> {
		return this.parent.owner
	}
	query<Entry extends object>(target: WriteTarget<Entry, string>): QuerySource<Entry> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		if (target.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		return this.parent.store<Entry>(target.handle).toQuery()
	}
	protected doExecute<Target extends object, Source>(
		t: WriteTarget<Target, string>,
		c: WriteCommand<Target, Source>,
		r: 'count'
	): Promise<number>
	protected doExecute<Target extends object, Source>(
		t: WriteTarget<Target, string>,
		c: WriteCommand<Target, Source>,
		r: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		t: WriteTarget<Target, string>,
		c: WriteCommand<Target, Source>,
		r: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		if (this.settled)
			return Promise.reject(new Error('Transaction has already been committed or rolled back.'))
		if (c.kind === 'mergeFrom') {
			assertReadableSource(c.source, 'mergeFrom')
			throw new Error(
				'IndexedDB mergeFrom is not supported: multi-store atomic transactions need shared IDBDatabase scope the provider does not coordinate. Stage reads per store and write per-store instead.'
			)
		}
		return runIdbCommand(this.config, t, c, r)
	}
	async commit(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
	}
	async rollback(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
	}
}
