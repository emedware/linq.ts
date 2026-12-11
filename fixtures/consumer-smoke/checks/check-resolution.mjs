// Resolution check: every local @linq.ts/* dependency must resolve to a
// real path inside this fixture directory (no workspace links, no source
// aliases, no registry copies).
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const require = createRequire(join(root, 'package.json'))

const locals = ['@linq.ts/core', '@linq.ts/lq', '@linq.ts/knex']
let failed = false
for (const name of locals) {
  let entry
  try {
    entry = require.resolve(name)
  } catch (err) {
    console.error(`resolution: FAIL ${name} did not resolve: ${err.message}`)
    failed = true
    continue
  }
  const real = realpathSync(entry)
  const rel = relative(root, real)
  const inside = rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'))
  console.log(`resolution: ${name} -> ${real}`)
  if (!inside) {
    console.error(`resolution: FAIL ${name} resolves outside the fixture (${real})`)
    failed = true
  }
  if (real.includes('/packages/')) {
    console.error(`resolution: FAIL ${name} resolves into workspace sources (${real})`)
    failed = true
  }
}
if (failed) {
  console.error('resolution: FAILED')
  process.exit(1)
}
console.log('resolution: all local packages resolve inside the fixture')
