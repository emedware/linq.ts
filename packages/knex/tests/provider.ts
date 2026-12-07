import knex, { type Knex } from 'knex'
import { KnexStore } from '../src/index'

export interface User {
	id: number
	name: string
	age: number
	department: string
}

export interface Department {
	id: number
	name: string
}

export interface SalaryUser extends User {
	salary: number
	managerId: number | null
}

export interface RecordedQuery {
	sql: string
	bindings: unknown[]
}

/** Exhaustive log of every statement actually sent to sqlite, in order. */
export const executedQueries: RecordedQuery[] = []

export function clearQueries(): void {
	executedQueries.length = 0
}

let db: Knex
export let provider: KnexStore
export function getDb(): Knex {
	return db
}

before(async () => {
	// Create an in-memory SQLite database for testing
	db = knex({
		client: 'sqlite3',
		connection: {
			filename: ':memory:',
		},
		useNullAsDefault: true,
	})

	// Record every statement actually executed against sqlite, in order.
	// Knex emits `query` right before running each statement (DDL, inserts,
	// and every linq query). We keep the raw sql + bindings so tests can
	// assert the exhaustive list with `executedQueries`.
	db.on('query', (event: { sql: string; bindings: unknown[] }) => {
		executedQueries.push({ sql: event.sql, bindings: [...event.bindings] })
	})

	// Create a test table
	await db.schema.createTable('users', (table: Knex.TableBuilder) => {
		table.increments('id')
		table.string('name')
		table.integer('age')
		table.string('department')
	})

	// Second table for join parity tests (departments by name).
	await db.schema.createTable('departments', (table: Knex.TableBuilder) => {
		table.increments('id')
		table.string('name')
	})

	// Wider users table (salary for aggregates, nullable manager for left join).
	await db.schema.createTable('staff', (table: Knex.TableBuilder) => {
		table.increments('id')
		table.string('name')
		table.integer('age')
		table.string('department')
		table.integer('salary')
		table.integer('managerId').nullable()
	})

	// Insert some test data
	await db('users').insert([
		{ name: 'Alice', age: 25, department: 'HR' },
		{ name: 'Bob', age: 30, department: 'IT' },
		{ name: 'Charlie', age: 35, department: 'HR' },
		{ name: 'David', age: 28, department: 'IT' },
	])

	await db('departments').insert([{ name: 'HR' }, { name: 'IT' }, { name: 'Finance' }])

	await db('staff').insert([
		{ name: 'Alice', age: 25, department: 'HR', salary: 50000, managerId: null },
		{ name: 'Bob', age: 30, department: 'IT', salary: 60000, managerId: 1 },
		{ name: 'Charlie', age: 35, department: 'HR', salary: 55000, managerId: 1 },
		{ name: 'David', age: 28, department: 'IT', salary: 65000, managerId: 2 },
	])

	provider = new KnexStore(db)
})

after(async () => {
	await db.destroy()
})
