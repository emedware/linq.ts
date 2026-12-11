// Executable quickstart/examples check against packed tarballs.
// Runtime lq executes directly; the compiled case passes through a real
// bundler plugin (esbuild + lqPlugin compile mode), then the compiled
// bundle is executed for its fixed expected value.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { from } from '@linq.ts/core'
import { lq } from '@linq.ts/lq'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const failures = []
function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  console.log(`${name}: ${a}`)
  if (a !== e) failures.push(`${name} MISMATCH expected ${e} got ${a}`)
}

check('core-quickstart', await from([
  { id: 1, name: 'Alice', age: 30 },
  { id: 2, name: 'Bob', age: 22 },
  { id: 3, name: 'Cara', age: 27 },
]).where((u) => u.age > 25).select((u) => u.name).toArray(), ['Alice', 'Cara'])

check('lq-runtime', await lq`from u in ${from([
  { id: 1, name: 'Alice', age: 30 },
  { id: 2, name: 'Bob', age: 22 },
])} where u.age > 25 select u.name`.toArray(), ['Alice'])

const dir = mkdtempSync(join(root, 'tmp-compiled-'))
try {
  const entry = join(dir, 'entry.ts')
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(entry, [
    `import { from } from '@linq.ts/core'`,
    `import { lq } from '@linq.ts/lq'`,
    `const users = [{ id: 1, name: 'Alice', age: 30 }, { id: 2, name: 'Bob', age: 22 }]`,
    'const out = await lq`from u in ${from(users)} where u.age > 25 select u.name`.toArray()',
    `console.log(JSON.stringify(out))`,
  ].join('\n') + '\n')
  writeFileSync(join(dir, 'compile.mjs'), [
    `import { readFile } from 'node:fs/promises'`,
    `import { build } from 'esbuild'`,
    `import { lqPlugin } from '@linq.ts/lq/plugin'`,
    `const lq = lqPlugin({ mode: 'compile' })`,
    `await build({ entryPoints: [${JSON.stringify(entry)}], bundle: true, format: 'esm', platform: 'node', outfile: ${JSON.stringify(bundle)}, plugins: [{ name: 'lq', setup(b) { b.onLoad({ filter: /entry\.ts$/ }, async (a) => { const c = await readFile(a.path, 'utf8'); const o = lq.transform(c, a.path); if (!o) return null; return { contents: typeof o === 'string' ? o : o.code, loader: 'ts' } }) } }], external: [] })`,
  ].join('\n') + '\n')
  execFileSync(process.execPath, [join(dir, 'compile.mjs')], { cwd: root, stdio: 'pipe', timeout: 120000 })
  const out = execFileSync(process.execPath, [bundle], { cwd: root, encoding: 'utf8', timeout: 120000 }).trim()
  check('lq-compiled', JSON.parse(out), ['Alice'])
} finally {
  rmSync(dir, { recursive: true, force: true })
}

if (failures.length > 0) {
  for (const f of failures) console.error(`examples: FAIL ${f}`)
  process.exit(1)
}
console.log('examples: core quickstarts + runtime/compiled lq produce expected output')
