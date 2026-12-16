// Packed entrypoint boundary check (add-provider-entrypoint-separation 3.2/3.3).
// Bundles real uses of each canonical entry with browser settings against
// the PACKED tarballs, loads ESM/CJS without tree shaking, and asserts
// per-graph boundaries:
//  - every library input must come from this fixture's installed packages
//    (workspace `paths` mappings are disabled, see tsconfigRaw below — a
//    packed export that resolves into repo sources FAILS here);
//  - the sync-client graph may contain ONLY the packed core cache-http /
//    cache-sync modules (allowlist: no query/compiler/parser modules, no
//    provider barrels, no drivers, no server handlers);
//  - negative fixtures (server re-export, query re-export) must be caught.
import { build } from 'esbuild' // fixture devDependency; a failed resolve aborts loudly
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const require = createRequire(join(root, 'package.json'))
const failures = []
const fail = (m) => { failures.push(m); console.error(`boundary: FAIL ${m}`) }
const ok = (m) => console.log(`boundary: ok ${m}`)

const INSTALLED = join(root, 'node_modules') + sep
const isEntry = (p, name) => p.startsWith(`tmp-boundary-${name}-`)
const isInstalled = (p) => join(root, p).startsWith(INSTALLED)
// Inputs that did not come from the packed install (workspace sources,
// repo tsconfig path mappings, absolute escapes) — always a failure.
const unpackedInputs = (inputs, name) => inputs.filter((p) => !isEntry(p, name) && !isInstalled(p))

// Sync-client allowlist: ONLY these packed modules may appear in the graph.
// Everything else installed (core index/query/parse/mem chunks, acorn,
// knex/mongodb/pg drivers, knex/sheets/mongo packages, server handlers)
// is a leak, as is any unpacked workspace source.
const CLIENT_ALLOWED = /@linq\.ts[\\/]core[\\/]dist[\\/]cache-(http|sync)\.js$/
const CLIENT_FORBIDDEN = [
  /cache-server/, /cache-setup/, /cache-http-server/, /@linq\.ts[\\/]knex/,
  /node_modules[\\/]+(knex|mongodb|pg|mysql2|sqlite3|googleapis)[\\/]/,
  /google-sheets/, /[\\/]acorn[\\/]/,
  // query/compiler/parser/provider implementation modules from core dist
  /@linq\.ts[\\/]core[\\/]dist[\\/](index|provide|sync|query|parse|nodes|operations|mem-|cud|direct)/,
]
const clientLeaks = (inputs, name) =>
  inputs.filter((p) => {
    if (isEntry(p, name)) return false
    if (!isInstalled(p)) return true
    if (CLIENT_ALLOWED.test(p)) return false
    return true
  })
const describeLeaks = (leaks) =>
  leaks.map((p) => (CLIENT_FORBIDDEN.some((re) => re.test(p)) ? `${p} (forbidden)` : p)).join(', ')

async function bundleInputs(entrySource, name) {
  const dir = mkdtempSync(join(root, `tmp-boundary-${name}-`))
  try {
    const entry = join(dir, 'entry.ts')
    writeFileSync(entry, entrySource)
    // Nearest tsconfig to the entry is empty, and tsconfigRaw replaces any
    // inherited config wholesale: the repo root tsconfig `paths` (which map
    // @linq.ts/* to packages/*/src) must never influence packed resolution.
    writeFileSync(join(dir, 'tsconfig.json'), '{ "compilerOptions": {} }\n')
    const r = await build({
      entryPoints: [entry],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      metafile: true,
      absWorkingDir: root,
      outfile: join(dir, 'b.mjs'),
      tsconfigRaw: { compilerOptions: { paths: {} } },
    })
    return Object.keys(r.metafile.inputs)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
function assertPacked(inputs, name, label) {
  const unpacked = unpackedInputs(inputs, name)
  if (unpacked.length) {
    fail(`${label} graph resolved outside the packed install (workspace source leak): ${unpacked.join(', ')}`)
    return false
  }
  return true
}

{ // 1. sync-client-only graph: packed install + strict allowlist
  const inputs = await bundleInputs(`
import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
const t = createFetchCacheTransport('https://sync.example/api')
console.log(typeof t.describe, typeof t.pull, typeof t.push)`, 'client')
  const title = 'sync-client'
  if (assertPacked(inputs, 'client', title)) {
    const leaks = clientLeaks(inputs, 'client')
    if (leaks.length) fail(`${title} graph exceeds the cache-http/cache-sync allowlist: ${describeLeaks(leaks)}`)
    else ok(`sync-client graph clean (${inputs.length} modules, packed allowlist)`)
  }
  if (!inputs.some((p) => CLIENT_ALLOWED.test(p) && p.includes('cache-http'))) fail('sync-client graph missing packed cache-http module')
  if (!inputs.some((p) => CLIENT_ALLOWED.test(p) && p.includes('cache-sync'))) fail('sync-client graph missing packed cache-sync module')
}
{ // 2. direct-only graph: packed install, excludes sync modules
  const inputs = await bundleInputs(`
import { from } from '@linq.ts/core'
console.log(from([1, 2, 3]).toArray())`, 'direct')
  if (assertPacked(inputs, 'direct', 'direct-only')) {
    const sync = inputs.filter((p) => /cache-sync|cache-http/.test(p))
    if (sync.length) fail(`direct-only graph leaks sync modules: ${sync.join(', ')}`)
    else ok('direct-only graph excludes synchronization modules')
  }
}
// 3. ESM + CJS load, no tree shaking
for (const spec of ['@linq.ts/core/cache-http', '@linq.ts/knex/cache-server', '@linq.ts/knex/cache']) {
  for (const [kind, probe] of [
    ['import', `import(${JSON.stringify(spec)}).then(m=>console.log(Object.keys(m).length)).catch(e=>{console.error(e.message);process.exit(1)})`],
    ['require', `try{console.log(Object.keys(require(${JSON.stringify(spec)})).length)}catch(e){console.error(e.message);process.exit(1)}`],
  ]) {
    try {
      execFileSync(process.execPath, ['--input-type', kind === 'import' ? 'module' : 'commonjs', '--eval', probe], { cwd: root, stdio: 'pipe', timeout: 60000 })
      ok(`${spec} [${kind}] loads`)
    } catch (e) { fail(`${spec} [${kind}] load failed: ${e.stderr?.toString() ?? e.message}`) }
  }
}
try { // alias == canonical, server API only, no fetch client
  const alias = require('@linq.ts/knex/cache')
  const canonical = require('@linq.ts/knex/cache-server')
  let bad = false
  for (const n of ['setupCacheTracking', 'KnexCacheServer', 'createCacheHttpHandlers', 'handleCacheHttpRequest']) {
    if (typeof canonical[n] !== 'function') { fail(`knex/cache-server missing ${n}`); bad = true }
    if (alias[n] !== canonical[n]) { fail(`knex/cache alias ${n} differs`); bad = true }
  }
  if ('createFetchCacheTransport' in canonical) { fail('cache-server must not export fetch client'); bad = true }
  if ('createFetchCacheTransport' in alias) { fail('cache alias must not export fetch client'); bad = true }
  if (!bad) ok('knex/cache alias == cache-server (no client export)')
} catch (e) { fail(`knex cache entries load failed: ${e.message}`) }

try { // 4. runnable sync-client-only example
  const example = join(root, 'examples', 'sync-client-only.mjs')
  if (!existsSync(example)) fail('missing examples/sync-client-only.mjs')
  else {
    const out = execFileSync(process.execPath, [example], { cwd: root, encoding: 'utf8', timeout: 60000 }).trim()
    if (out.includes('sync-client-only ok')) ok('sync-client-only example runs')
    else fail(`sync-client example unexpected output: ${out}`)
  }
} catch (e) { fail(`sync-client example failed: ${e.stderr?.toString() ?? e.message}`) }

{ // 5. negative fixtures must be caught (server re-export + query re-export)
  for (const [file, name, label] of [
    ['leaky-client.ts', 'negative', 'server-re-export fixture'],
    ['leaky-client-query.ts', 'negquery', 'query-re-export fixture'],
  ]) {
    const inputs = await bundleInputs(readFileSync(join(root, 'fixtures-negative', file), 'utf8'), name)
    assertPacked(inputs, name, label)
    const leaks = clientLeaks(inputs, name)
    if (!leaks.length) fail(`${label} NOT caught — check is vacuous (graph: ${inputs.join(', ')})`)
    else ok(`${label} correctly rejected (${describeLeaks(leaks.slice(0, 2))})`)
  }
}

if (failures.length) { console.error(`boundary: ${failures.length} failure(s)`); process.exit(1) }
console.log('boundary: all entrypoint graphs verified against packed tarballs')
