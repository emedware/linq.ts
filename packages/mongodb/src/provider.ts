// MongoProvider: read-only deferred roots over a caller-owned Db handle.

import type { IterableRoot } from '@linq.ts/core/provide'
import { AStore, MemQueryable, type Queryable, type QueryProvider } from '@linq.ts/core/provide'
import type { MongoDbLike } from './mongo-types'
import type { MongoProviderOptions } from './provider-options'
import { type MongoExecCtx, MongoQueryable } from './queryable'

function* rangeGen(start: number, count: number): Generator<number> {
	for (let i = 0; i < count; i++) yield start + i
}
function* repeatGen<T>(value: T, count: number): Generator<T> {
	for (let i = 0; i < count; i++) yield value
}

export class MongoProvider extends AStore<string> implements QueryProvider {
	get owner(): this {
		return this
	}
	private readonly schemas: Record<
		string,
		Record<string, { kind: 'number' | 'string' | 'boolean'; nullable?: boolean }>
	>
	private readonly codecs: import('./provider-options').MongoCodecs | undefined
	constructor(
		private readonly db: MongoDbLike,
		opts: MongoProviderOptions = {}
	) {
		super()
		this.schemas = { ...(opts.schemas ?? {}) }
		this.codecs = opts.codecs
	}
	get __db(): MongoDbLike {
		return this.db
	}
	private ctxFor(collection: string): MongoExecCtx {
		return {
			db: this.db,
			collection,
			schema: this.schemas[collection],
			codecs: this.codecs,
			owner: this.owner,
			dbIdentity: this.db,
		}
	}
	from<Entry>(collection: string): MongoQueryable<Entry>
	from<Entry>(collection: never): Queryable<Entry>
	from<Entry>(collection: string): MongoQueryable<Entry> {
		if (typeof collection !== 'string' || collection.length === 0) {
			throw new Error('from(collection) requires a non-empty collection name string.')
		}
		return new MongoQueryable<Entry>(this.ctxFor(collection), [], {}, this.owner)
	}
	range(start: number, count: number): Queryable<number> {
		if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0) {
			throw new Error(
				`range(start, count) requires integers with count >= 0, got ${start}, ${count}`
			)
		}
		return MemQueryable.from(
			{ [Symbol.iterator]: () => rangeGen(start, count) } as unknown as IterableRoot<number>,
			this.owner
		)
	}
	repeat<T>(value: T, count: number): Queryable<T> {
		if (!Number.isInteger(count) || count < 0)
			throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
		return MemQueryable.from(
			{ [Symbol.iterator]: () => repeatGen(value, count) } as unknown as IterableRoot<T>,
			this.owner
		)
	}
	empty<T>(): Queryable<T> {
		return MemQueryable.from([] as unknown as IterableRoot<T>, this.owner)
	}
	beginTransaction(): Promise<never> {
		return Promise.reject(
			new Error('MongoDB provider is read-only: transactions are not supported.')
		)
	}
	beginScopedTransaction(
		_targets: readonly import('@linq.ts/core/provide').WriteTarget<object, string>[]
	): Promise<never> {
		return Promise.reject(
			new Error('MongoDB provider is read-only: transactions are not supported.')
		)
	}
	protected doExecute<Target extends object, Source>(
		_t: import('@linq.ts/core/provide').WriteTarget<Target, string>,
		_c: import('@linq.ts/core/provide').WriteCommand<Target, Source>,
		_r: 'count'
	): Promise<number>
	protected doExecute<Target extends object, Source>(
		_t: import('@linq.ts/core/provide').WriteTarget<Target, string>,
		_c: import('@linq.ts/core/provide').WriteCommand<Target, Source>,
		_r: 'rows'
	): Promise<readonly Target[]>
	protected doExecute<Target extends object, Source>(
		_t: import('@linq.ts/core/provide').WriteTarget<Target, string>,
		_c: import('@linq.ts/core/provide').WriteCommand<Target, Source>,
		_r: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		throw new Error('MongoDB provider is read-only: writes are not supported.')
	}
	// Read-only provider: never expose writable roots.
	declare table: never
}
