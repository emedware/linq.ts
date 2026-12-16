// Executable PostgREST setup example (runs against the offline fake shape).
// check:docs executes this module; keep the postgrest-provider snippet in sync.

import { PostgrestProvider } from '@linq.ts/postgrest'
import { FakePostgrest } from '../../../packages/postgrest/tests/fake-transport'
import { runIsolatedCheck } from './_check'

interface User {
	id: number
	name: string
	age: number
	dept: string
}
const fake = new FakePostgrest({
	users: [
		{ id: 1, name: 'Ada', age: 36, dept: 'IT' },
		{ id: 2, name: 'Bo', age: 41, dept: 'HR' },
	],
})
fake.serverCap = 1
const provider = new PostgrestProvider({
	baseUrl: 'https://db.example.test/rest/v1',
	fetch: fake.fetch,
	pageSize: 100,
	resources: { users: { uniqueKeys: ['id'] } },
})
const rows = await provider
	.from<User>('users')
	.where((u) => u.age > 25)
	.orderBy((u) => u.age)
	.select((u) => ({ name: u.name, age: u.age }))
	.toArray()
runIsolatedCheck('postgrest-quickstart', rows, [
	{ name: 'Ada', age: 36 },
	{ name: 'Bo', age: 41 },
])
// Deferred inspection: no requests until a terminal.
const q = provider
	.from<User>('users')
	.where((u) => u.age > 25)
	.take(10) as unknown as import('@linq.ts/postgrest').PostgrestQueryable<User>
const before = fake.requests.length
void q.toRequestPlan()
runIsolatedCheck('postgrest-quickstart-inspection', fake.requests.length, before)
