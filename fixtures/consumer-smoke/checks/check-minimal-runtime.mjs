// Minimal-runtime install check: runtime lq succeeds WITHOUT optional
// plugin peers (unplugin/magic-string absent). Run from a bare directory
// with only packed core+lq installed — fails if lq runtime requires
// build tooling.
import { from } from '@linq.ts/core'
import { lq } from '@linq.ts/lq'

const users = [
  { id: 1, name: 'Alice', age: 30 },
  { id: 2, name: 'Bob', age: 22 },
]

const expected = ['Alice']
const actual = await lq`from u in ${from(users)} where u.age > 25 select u.name`.toArray()
console.log(`minimal-runtime: ${JSON.stringify(actual)}`)
if (JSON.stringify(actual) !== JSON.stringify(expected)) {
  console.error(`minimal-runtime MISMATCH expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`)
  process.exit(1)
}
console.log('minimal-runtime: runtime lq succeeds without optional plugin peers')
