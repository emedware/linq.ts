import { FakeDb } from '../src/fake'
import { MongoProvider } from '../src/index'

export interface User {
	id: number
	name: string
	age: number
	dept: string
	nickname?: string | null
}
export const SEED: User[] = [
	{ id: 1, name: 'Alice', age: 25, dept: 'HR' },
	{ id: 2, name: 'Bob', age: 30, dept: 'IT' },
	{ id: 3, name: 'Charlie', age: 35, dept: 'HR' },
	{ id: 4, name: 'David', age: 28, dept: 'IT' },
]
export const SCHEMA = {
	users: {
		id: { kind: 'number' as const },
		name: { kind: 'string' as const },
		age: { kind: 'number' as const },
		dept: { kind: 'string' as const },
		nickname: { kind: 'string' as const, nullable: true },
	},
	departments: {
		id: { kind: 'number' as const },
		name: { kind: 'string' as const },
	},
}
export function makeDb(
	seedUsers: Record<string, unknown>[] = SEED as unknown as Record<string, unknown>[]
): FakeDb {
	return new FakeDb({ users: seedUsers.map((r) => ({ ...r })) })
}
export function makeProvider(db: FakeDb): MongoProvider {
	return new MongoProvider(db as never, { schemas: SCHEMA })
}
