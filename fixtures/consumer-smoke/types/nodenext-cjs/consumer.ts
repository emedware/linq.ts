// Representative NodeNext CJS consumer against packed declarations.

import type { SyncQueryable } from '@linq.ts/core'
import { from } from '@linq.ts/core'
import { lq } from '@linq.ts/lq'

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
