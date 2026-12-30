import assert from 'node:assert/strict'
import test from 'node:test'
import { plan, registryVersion } from './publish-plan.mjs'

const core = { pkg: 'core', local: '0.1.10', published: '0.1.9' }
const idb = { pkg: 'idb', local: '0.1.3', published: '0.1.3' }

test('independent patches, first publishes and retries preserve dependency order', () => {
  assert.deepEqual(plan([core, idb, { ...idb, pkg: 'lq', published: null }], 'single'), ['core', 'lq'])
  assert.deepEqual(plan([idb], 'single'), [])
  assert.throws(() => plan([{ ...core, local: '0.1.8' }], 'single'), /behind/)
  assert.throws(() => plan([{ ...core, local: '0.1.10-beta' }], 'single'), /stable/)
})

test('line changes require coordinated versions and explicit mode', () => {
  const next = { ...core, local: '0.2.0' }
  assert.throws(() => plan([next], 'single'), /line-cut/)
  assert.throws(() => plan([next, idb], 'line-cut'), /major.minor/)
  assert.deepEqual(plan([next, { ...idb, local: '0.2.0' }], 'line-cut'), ['core', 'idb'])
  assert.throws(() => plan([core], 'invalid'), /mode/)
})

test('use highest stable version across tags and fail on registry errors', async () => {
  const read = response => registryVersion('@linq.ts/core', async () => response)
  const versions = { '0.1.10': {}, '0.1.9': {}, '0.2.0-beta': {} }
  assert.equal(await read(Response.json({ name: '@linq.ts/core', versions })), '0.1.10')
  assert.equal(await read(new Response(null, { status: 404 })), null)
  await assert.rejects(read(new Response(null, { status: 503 })), /503/)
  await assert.rejects(read(Response.json({})), /metadata/)
})
