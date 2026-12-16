import { PostgrestProvider } from '../src/index'
import { FakePostgrest } from './fake-transport'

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
	{ id: 5, name: 'NoNick', age: 22, dept: 'HR' },
	{ id: 6, name: 'NullNick', age: 24, dept: 'IT', nickname: null },
]

export interface MakeProviderOpts {
	pageSize?: number
	maxPages?: number
	headers?: () => Record<string, string>
	signal?: AbortSignal
	uniqueKeys?: readonly string[]
}

export function makeProvider(
	seedUsers: Record<string, unknown>[] = SEED as unknown as Record<string, unknown>[],
	opts: MakeProviderOpts = {}
): { provider: PostgrestProvider; fake: FakePostgrest } {
	const fake = new FakePostgrest({
		users: seedUsers.map((r) => ({ ...r })),
		departments: [
			{ id: 10, name: 'HR' },
			{ id: 20, name: 'IT' },
		],
	})
	const provider = new PostgrestProvider({
		baseUrl: 'https://db.example.test/rest/v1',
		fetch: fake.fetch,
		pageSize: opts.pageSize,
		maxPages: opts.maxPages,
		headers: opts.headers,
		signal: opts.signal,
		resources: {
			users: { uniqueKeys: opts.uniqueKeys === undefined ? ['id'] : opts.uniqueKeys },
			departments: { uniqueKeys: ['id'] },
		},
	})
	return { provider, fake }
}
