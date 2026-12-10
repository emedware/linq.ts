// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Local Knex/SQLite walkthrough: binding, inspection, commit/rollback.
// Requires the private @linq.ts/knex workspace package + knex + sqlite3.
// Run from the repo root: node --import tsx apps/docs-site/examples/datastore-quickstart.ts

import { KnexStore } from '@linq.ts/knex'
import knex from 'knex'

export interface User {
	id?: number
	name: string
	age: number
}

export async function run(): Promise<{
	rows: { name: string }[]
	plan: { sql: string; bindings: unknown[] }[]
	committed: number
	rolledBack: number
}> {
	const db = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
	})
	try {
		await db.schema.createTable('users', (t) => {
			t.increments('id')
			t.string('name')
			t.integer('age')
		})
		const store = new KnexStore(db)

		// Explicit binding: snapshots the outer value at composition time.
		const minAge = 25
		const bound = store
			.from<User>('users')
			.bind({ minAge })
			.where((u) => u.age > 1)
		void bound

		// Inspect the plan before executing.
		const usersForPlan = store.table<User>('users').where((u) => u.age > 25)
		const plan = (
			usersForPlan as unknown as { toQueryPlan(): { sql: string; bindings: unknown[] }[] }
		).toQueryPlan()

		// Seed once, then commit one insert and roll back another.
		const users = store.table<User>('users')
		await store.execute(users, { kind: 'insert', rows: [{ name: 'Alice', age: 30 }] })
		const trx = await store.beginTransaction()
		try {
			await trx.execute(users, { kind: 'insert', rows: [{ name: 'Bo', age: 41 }] })
			await trx.commit()
		} catch {
			await trx.rollback()
			throw new Error('commit path failed')
		}
		const trx2 = await store.beginTransaction()
		await trx2.execute(users, { kind: 'insert', rows: [{ name: 'Zed', age: 99 }] })
		await trx2.rollback()

		const rows = await store
			.from<User>('users')
			.where((u) => u.age > 25)
			.orderBy((u) => u.age)
			.select((u) => ({ name: u.name }))
			.toArray()
		const committed = await store.from<User>('users').count()
		const rolledBack = await store.from<User>('users').where({ name: 'Zed' }).count()
		return { rows, plan, committed, rolledBack }
	} finally {
		await db.destroy()
	}
}

export const expectedRows = [{ name: 'Alice' }, { name: 'Bo' }]

if (process.argv[1]?.endsWith('datastore-quickstart.ts')) {
	const { rows, plan, committed, rolledBack } = await run()
	console.log(JSON.stringify({ rows, plan, committed, rolledBack }))
	const ok =
		JSON.stringify(rows) === JSON.stringify(expectedRows) &&
		plan.length === 1 &&
		typeof plan[0].sql === 'string' &&
		plan[0].sql.length > 0 &&
		committed === 2 &&
		rolledBack === 0
	if (!ok) {
		console.error('datastore-quickstart MISMATCH')
		process.exit(1)
	}
}
