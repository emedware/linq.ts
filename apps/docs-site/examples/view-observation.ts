import assert from 'node:assert/strict'
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-update'
import { watch } from '@linq.ts/core/watch'

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

async function main() {
	const users = [
		{ id: 1, name: 'Ada', age: 36 },
		{ id: 2, name: 'Bo', age: 24 },
	]
	const table = from(users)
	const query = table.where((u) => u.age >= 18).select((u) => ({ id: u.id, name: u.name }))

	let tornDown = 0
	const observed = watch(query, {
		key: (r) => r.id,
		subscribeInvalidations(_signal) {
			return () => {
				tornDown++
			}
		},
	})
	assert.deepEqual(observed.coverage.sources.includes('host-signals'), true)
	assert.deepEqual(observed.toArray(), [
		{ id: 1, name: 'Ada' },
		{ id: 2, name: 'Bo' },
	])
	assert.deepEqual(observed.toList(), observed.toArray())
	assert.equal(observed.toHashSet().size, 2)
	assert.equal(observed.toDictionary((r) => r.id).get(2)?.name, 'Bo')
	assert.equal(observed.toLookup((r) => r.id).get(1)?.length, 1)

	const delivered: string[][] = []
	const unsubscribe = observed.subscribe((rows) => {
		delivered.push(rows.map((r) => r.name))
	})
	await tick()
	assert.deepEqual(delivered, [['Ada', 'Bo']])

	// Library writes publish and exact subscribers receive the visible change.
	table.update({ id: 2 }, { name: 'Bo B' })
	await tick()
	assert.equal(observed.dirty, true)
	assert.deepEqual(delivered.at(-1), ['Ada', 'Bo B'])
	assert.deepEqual(observed.changes().updated, [
		{ before: { id: 2, name: 'Bo' }, after: { id: 2, name: 'Bo B' } },
	])

	// Direct in-place edits are not signalled; changed() still detects them.
	users[0].name = 'Edited directly'
	assert.equal(observed.dirty, false)
	assert.equal(observed.changed(), true)
	observed.invalidate()
	await tick()
	assert.equal(observed.dirty, true)
	assert.deepEqual(delivered.at(-1), ['Edited directly', 'Bo B'])

	unsubscribe()
	observed.dispose()
	assert.equal(tornDown, 1)
}

main().catch((error) => {
	process.exitCode = 1
	throw error
})
