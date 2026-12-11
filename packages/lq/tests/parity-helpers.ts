import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { from as memFrom } from '@linq.ts/core'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexStore } from '../../knex/src/index'
import * as lqEmitRead from '../src/emit-read'
import lq from '../src/index'
import { compileSource, lqPlugin } from '../src/plugin'

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

export interface PUser {
	id: number
	name: string
	age: number
	department: string
}

export interface PDept {
	id: number
	name: string
}

export function parityUsers(): PUser[] {
	return [
		{ id: 1, name: 'Alice', age: 30, department: 'HR' },
		{ id: 2, name: 'Bob', age: 25, department: 'IT' },
		{ id: 3, name: "O'Brien; DROP TABLE users;--", age: 28, department: 'IT' },
		{ id: 4, name: 'Cara', age: 28, department: 'Finance' },
	]
}

export function parityDepts(): PDept[] {
	return [
		{ id: 1, name: 'HR' },
		{ id: 2, name: 'IT' },
		{ id: 3, name: 'Empty' },
	]
}

export async function makeParitySqlite(): Promise<{ db: Knex; store: KnexStore }> {
	const make = (knex.default ?? knex) as unknown as (cfg: unknown) => Knex
	const db = make({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
	})
	await db.schema.createTable('p_users', (t) => {
		t.integer('id')
		t.string('name')
		t.integer('age')
		t.string('department')
	})
	await db.schema.createTable('p_depts', (t) => {
		t.integer('id')
		t.string('name')
	})
	await db('p_users').insert(parityUsers())
	await db('p_depts').insert(parityDepts())
	return { db, store: new KnexStore(db) }
}

export function sortParityRows<T>(rows: T[]): T[] {
	return [...rows].sort((a, b) => {
		const x = JSON.stringify(a)
		const z = JSON.stringify(b)
		return x < z ? -1 : x > z ? 1 : 0
	})
}

export function compileParityCell(body: string): string {
	const BT = String.fromCharCode(96)
	const file = `const q = lq${BT}${body}${BT}`
	const wrapped = `import lq from '@linq.ts/lq'
${file}
export default q
`
	const plugin = lqPlugin({ mode: 'compile' })
	const out = (plugin.transform as (code: string, id: string) => unknown)(wrapped, 'parity.ts') as {
		code: string
	} | null
	expect(out, `plugin should transform: ${body}`).to.not.equal(null)
	expect((out as { code: string }).code, 'plugin must erase the lq tag').to.not.match(/lq`/)
	const got = compileSource(file, 'parity.ts')
	expect(got.length, `compileSource should compile: ${body}`).to.be.greaterThan(0)
	const code = got[0].code
	const isWrite = /^(insert|update|delete)\b/.test(body.trim())
	if (isWrite) {
		expect(code, `compiled write cell emits a write call: ${body}`).to.match(
			/constructLq(Emit)?Write/
		)
	} else {
		expect(code, `compiled cell emits a method chain: ${body}`).to.match(
			/\.(where|select|join|groupBy|orderBy|bind)\(/
		)
	}
	return code
}

export async function runCompiledWriteCount(
	code: string,
	scope: Record<string, unknown>
): Promise<number> {
	const names = Object.keys(scope)
	const factoryBody = `return (${code}).count()`
	const fn = new Function('__emit', ...names, factoryBody) as (
		...args: unknown[]
	) => Promise<number>
	const emit = await import('../src/emit')
	return fn({ ...emit }, ...names.map((n) => scope[n]))
}

export async function runCompiledParity<T>(
	code: string,
	scope: Record<string, unknown>
): Promise<T[]> {
	const names = Object.keys(scope)
	const factoryBody = `return (${code}).toArray()`
	const fn = new Function('__emit', ...names, factoryBody) as (...args: unknown[]) => Promise<T[]>
	return fn({ ...lqEmitRead, from: memFrom }, ...names.map((n) => scope[n]))
}

export { lq }
