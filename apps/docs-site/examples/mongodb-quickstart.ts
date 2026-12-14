// Executable MongoDB setup example (runs against the offline fake shape).
// check:docs executes this module; keep the mongodb-provider snippet in sync.

import { MongoProvider } from '@linq.ts/mongodb'
import { FakeDb } from '../../../packages/mongodb/src/fake'
import { runIsolatedCheck } from './_check'

interface User {
	id: number
	name: string
	age: number
	dept: string
}
const db = new FakeDb({
	users: [
		{ id: 1, name: 'Ada', age: 36, dept: 'IT' },
		{ id: 2, name: 'Bo', age: 41, dept: 'HR' },
	],
})
const provider = new MongoProvider(db as never, {
	schemas: {
		users: {
			id: { kind: 'number' },
			name: { kind: 'string' },
			age: { kind: 'number' },
			dept: { kind: 'string' },
		},
	},
})
const rows = await provider
	.from<User>('users')
	.where((u) => u.age > 25)
	.orderBy((u) => u.age)
	.select((u) => ({ name: u.name, age: u.age }))
	.toArray()
runIsolatedCheck('mongodb-quickstart', rows, [
	{ name: 'Ada', age: 36 },
	{ name: 'Bo', age: 41 },
])
// Deferred inspection: no commands until a terminal.
const q = provider
	.from<User>('users')
	.where((u) => u.age > 25)
	.take(10) as unknown as import('@linq.ts/mongodb').MongoQueryable<User>
const before = db.seen.length
void q.toPipeline()
runIsolatedCheck('mongodb-quickstart-inspection', db.seen.length, before)
