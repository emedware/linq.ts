// Representative Bundler-resolution consumer: feature plugin narrow
// imports + provider-facing re-exports + lq runtime/plugin types.
// No path mappings, no skipLibCheck (enforced by tsconfig).

import type { Queryable } from '@linq.ts/core'
import { from } from '@linq.ts/core'
import { KnexStore } from '@linq.ts/knex'
import knex from 'knex'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-set'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'
import '@linq.ts/core/mem-aggregate'
import '@linq.ts/core/mem-sequence'
import { writeOptions } from '@linq.ts/core'
import { MemStore } from '@linq.ts/core/provide'
import type { LqTag } from '@linq.ts/lq'
import { lq } from '@linq.ts/lq'
import { getTextMateGrammar } from '@linq.ts/lq/grammars'
import { lqPlugin } from '@linq.ts/lq/plugin'

interface User {
	id: number
	name: string
	age: number
}

const users: User[] = [{ id: 1, name: 'Alice', age: 30 }]

export const tag: LqTag = lq
export const plugin = lqPlugin({ mode: 'validate-only' })
export const grammar = getTextMateGrammar()

export function shapes(q: Queryable<User>): Queryable<string> {
	void MemStore
	void writeOptions
	return q.orderBy((u) => u.age).select((u) => u.name)
}

export async function run(): Promise<string[]> {
	return from(users)
		.where((u) => u.age > 25)
		.select((u) => u.name)
		.toArray()
}

export async function sqlConsumer(): Promise<string[]> {
	const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' } })
	try {
		return await new KnexStore(db)
			.from<User>('users')
			.where((u) => u.age > 25)
			.select((u) => u.name)
			.toArray()
	} finally {
		await db.destroy()
	}
}

// Provider-entrypoint separation: browser sync client types must resolve
// without server-only declarations (no skipLibCheck in this tsconfig).
import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
import type { CacheSyncTransport } from '@linq.ts/core/cache-sync'
export const syncClient: CacheSyncTransport = createFetchCacheTransport('https://sync.example/api')
