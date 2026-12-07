import { type IndexedDbDiagnostics, IndexedDbStore } from '../src/index'

export interface User {
	id: number
	name: string
	age: number
	department: string
}
export const SEED: User[] = [
	{ id: 1, name: 'Alice', age: 25, department: 'HR' },
	{ id: 2, name: 'Bob', age: 30, department: 'IT' },
	{ id: 3, name: 'Charlie', age: 35, department: 'HR' },
	{ id: 4, name: 'David', age: 28, department: 'IT' },
]
let n = 0
export function freshDb() {
	return `idb-test-${Date.now()}-${n++}-${Math.random().toString(36).slice(2)}`
}
export function makeProvider(
	dbName = freshDb(),
	diagnostics?: IndexedDbDiagnostics
): IndexedDbStore {
	return new IndexedDbStore(
		{
			dbName,
			version: 1,
			stores: { users: { keyPath: 'id', indexes: [{ name: 'by-age', keyPath: 'age' }] } },
		},
		diagnostics
	)
}
export async function seed(provider: IndexedDbStore, rows: User[] = SEED): Promise<void> {
	const t = provider.store<User>('users')
	await provider.execute(t, { kind: 'insert', rows })
}
