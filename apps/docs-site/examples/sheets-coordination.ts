// biome-ignore-all lint/suspicious/noConsole: executable example
// Runnable coordination example against the in-memory fake endpoint:
// two application writers serialize through one coordinator authority.

import { CoordinatedGoogleSheetsStore } from '../../../packages/google-sheets/src/coordinated-provider'
import { SheetsCoordinationClient } from '../../../packages/google-sheets/src/coordination'
import { createFakeCoordinator } from '../../../packages/google-sheets/tests/fake-coordinator'
import { FakeSheetsTransport } from '../../../packages/google-sheets/tests/fake-transport'

const fake = new FakeSheetsTransport('ss1', [
	{
		tableId: 'u',
		tableName: 'Users',
		columns: [
			{ name: 'id', type: 'NUMBER' },
			{ name: 'name', type: 'TEXT' },
			{ name: 'total', type: 'NUMBER' },
		],
		rows: [
			[1, 'Ada', 10],
			[2, 'Bob', 20],
		],
	},
])
const { transport } = createFakeCoordinator(fake)
const client = new SheetsCoordinationClient({
	spreadsheetId: 'ss1',
	transport,
	sessionLabel: 'docs-example',
})
const provider = new CoordinatedGoogleSheetsStore(
	{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }], coordinator: client },
	fake
)
await provider.prepareTable('Users')
const users = provider.table<{ id: number; name: string; total: number }>('Users')
await users.insert([{ id: 3, name: 'Cy', total: 30 }])
await users.update(
	(u) => u.total > 15,
	(_u) => ({ name: 'Big' })
)
console.log(
	'rows:',
	await provider
		.from<{ id: number; name: string; total: number }>('Users')
		.orderBy((u) => u.id)
		.toArray()
)
// Durable replay: same requestId never duplicates the insert.
const req = {
	tableName: 'Users',
	keys: ['id'],
	command: { kind: 'insert' as const, rows: [{ id: 4, name: 'Di', total: 40 }] },
	requestId: 'doc-req-1',
}
await client.executeWrite(req)
await client.executeWrite(req)
console.log('rows after replay:', (await provider.from('Users').toArray()).length)
console.log('receipt:', await client.queryReceipt('doc-req-1'))
