// PostgrestProvider: read-only deferred roots over a caller-owned transport.
//
// Composition and inspection perform no network requests. Every terminal
// re-reads the service with fresh headers. Writable roots and transactions
// are never exposed (`table` is declared `never`; transaction hooks reject).

import type { IterableRoot } from '@linq.ts/core/provide'
import { AStore, MemQueryable, type Queryable, type QueryProvider } from '@linq.ts/core/provide'
import { type ExecutorConfig, PostgrestExecutor } from './executor'
import { PostgrestQueryable } from './queryable'
import type { PostgrestFetch, PostgrestProviderOptions, PostgrestResource } from './types'

function* rangeGen(start: number, count: number): Generator<number> {
	for (let i = 0; i < count; i++) yield start + i
}
function* repeatGen<T>(value: T, count: number): Generator<T> {
	for (let i = 0; i < count; i++) yield value
}

const DEFAULT_PAGE_SIZE = 100
const DEFAULT_MAX_PAGES = 1000

export class PostgrestProvider extends AStore<string> implements QueryProvider {
	get owner(): this {
		return this
	}
	private readonly executor: PostgrestExecutor
	private readonly resources: Record<string, PostgrestResource>
	private readonly pageSize: number
	private readonly maxPages: number
	constructor(opts: PostgrestProviderOptions) {
		super()
		if (!opts || typeof opts.baseUrl !== 'string' || opts.baseUrl.length === 0) {
			throw new Error(
				'PostgrestProvider requires { baseUrl }: the PostgREST endpoint base URL (e.g. https://db.example.com/rest/v1).'
			)
		}
		this.pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE
		this.maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES
		if (!Number.isInteger(this.pageSize) || this.pageSize < 1) {
			throw new Error(`pageSize must be a positive integer, got ${opts.pageSize}.`)
		}
		if (!Number.isInteger(this.maxPages) || this.maxPages < 1) {
			throw new Error(`maxPages must be a positive integer, got ${opts.maxPages}.`)
		}
		this.resources = { ...(opts.resources ?? {}) }
		const fetchFn: PostgrestFetch =
			opts.fetch ??
			(globalThis.fetch as PostgrestFetch | undefined) ??
			(() => {
				throw new Error(
					'PostgrestProvider requires an injected fetch or a global fetch implementation.'
				)
			})
		const cfg: ExecutorConfig = {
			baseUrl: opts.baseUrl,
			fetch: fetchFn,
			headers: opts.headers ?? (() => ({})),
			pageSize: this.pageSize,
			maxPages: this.maxPages,
			signal: opts.signal,
		}
		this.executor = new PostgrestExecutor(cfg)
	}
	/** @internal Executor shared by roots from this provider. */
	get __executor(): PostgrestExecutor {
		return this.executor
	}
	/** @internal Declared resources (unique pagination keys). */
	get __resources(): Record<string, PostgrestResource> {
		return this.resources
	}
	get __pageSize(): number {
		return this.pageSize
	}
	get __maxPages(): number {
		return this.maxPages
	}
	from<Entry>(resource: string): PostgrestQueryable<Entry>
	from<Entry>(resource: never): Queryable<Entry>
	from<Entry>(resource: string): PostgrestQueryable<Entry> {
		if (typeof resource !== 'string' || resource.length === 0) {
			throw new Error('from(resource) requires a non-empty resource name string.')
		}
		if (resource.includes('/') || resource.includes('?') || resource.includes('#')) {
			throw new Error(
				`from('${resource}') requires a plain exposed resource name (no path separators or query fragments).`
			)
		}
		return new PostgrestQueryable<Entry>(
			this.executor,
			resource,
			this.resources[resource],
			[],
			{},
			this.owner,
			this.pageSize,
			this.maxPages
		)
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
			new Error('PostgREST provider is read-only: transactions are not supported.')
		)
	}
	beginScopedTransaction(
		_targets: readonly import('@linq.ts/core/provide').WriteTarget<object, string>[]
	): Promise<never> {
		return Promise.reject(
			new Error('PostgREST provider is read-only: transactions are not supported.')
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
		throw new Error('PostgREST provider is read-only: writes are not supported.')
	}
	// Read-only provider: never expose writable roots.
	declare table: never
}
