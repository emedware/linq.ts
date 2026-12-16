// Representative NodeNext CJS consumer against packed declarations.

import type { SyncQueryable } from '@linq.ts/core'
import { from } from '@linq.ts/core'
import { KnexStore } from '@linq.ts/knex'
import { lq } from '@linq.ts/lq'
import knex from 'knex'

interface User {
	id: number
	name: string
	age: number
}

const users: User[] = [
	{ id: 1, name: 'Alice', age: 30 },
	{ id: 2, name: 'Bob', age: 22 },
]

export async function run(): Promise<string[]> {
	return from(users)
		.where((u) => u.age > 25)
		.select((u) => u.name)
		.toArray()
}

export function syncShape(q: SyncQueryable<User>): SyncQueryable<string> {
	return q.select((u) => u.name)
}

export async function runLq(): Promise<string[]> {
	return lq<string>`from u in ${from(users)} where u.age > 25 select u.name`.toArray()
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

import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
import type { CacheSyncTransport } from '@linq.ts/core/cache-sync'
export const syncClientCjs: CacheSyncTransport = createFetchCacheTransport(
	'https://sync.example/api'
)
