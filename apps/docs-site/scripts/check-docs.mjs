// check:docs - documentation verification for the dual-path consumer guides.
// - Executes every examples/*.ts module in an isolated tsx process (exit 0).
// - Drift: asserts each rendered snippet contains its key markers.
// - Links: every internal href in touched pages/nav/search resolves to a route.
// - Skills: packaged skill references resolve to shipped local resources.
// Usage: node scripts/check-docs.mjs [--stale <key>] to verify a deliberate
// failure mode produces a nonzero, specific error.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const examplesDir = join(root, 'examples')
const snippetsPath = join(root, 'src', 'lib', 'snippets.ts')
const routesDir = join(root, 'src', 'routes')
const skillsDir = join(root, '..', '..', 'packages', 'core', 'skills')

const failures = []
function fail(msg) {
  failures.push(msg)
  console.error('check:docs: ' + msg)
}

// 1. Executable examples
const examples = readdirSync(examplesDir)
  .filter((f) => f.endsWith('.ts') && f !== '_check.ts')
  .sort()
for (const file of examples) {
  const full = join(examplesDir, file)
  try {
    execFileSync('node', ['--import', 'tsx', full], {
      cwd: join(root, '..', '..'),
      stdio: 'pipe',
      timeout: 120000,
    })
    console.log('check:docs: example ok: ' + file)
  } catch (err) {
    const out = [err?.stdout?.toString(), err?.stderr?.toString()].filter(Boolean).join('\n')
    fail('example failed: ' + file + '\n' + out)
  }
}

// Optional deliberate-failure probe: --stale <snippet-key>
const staleIdx = process.argv.indexOf('--stale')
const staleKey = staleIdx >= 0 ? process.argv[staleIdx + 1] : null

// 2. Snippet drift
const snippetsSrc = readFileSync(snippetsPath, 'utf8')
const driftChecks = [
  { key: 'collections-quickstart', markers: ["from '@linq.ts/core/sync'", '.toArray()', "['Alice', 'Cara']"] },
  { key: 'recipe-dedup', markers: ["from '@linq.ts/core/sync'", 'mem-set', 'distinctBy'] },
  { key: 'recipe-dedup-native', markers: ['new Set', 'first-per-key'] },
  { key: 'recipe-join', markers: ['mem-join', '.join(', 'dept'] },
  { key: 'recipe-group', markers: ['mem-group', 'groupBy', 'average'] },
  { key: 'recipe-reconcile', markers: ['mem-merge', 'mergeFrom', 'MUTATES'] },
  { key: 'recipe-flatten', markers: ['mem-sequence', 'selectMany'] },
  { key: 'recipe-flatten-native', markers: ['flatMap'] },
  { key: 'recipe-paging', markers: ['mem-order', 'orderBy', 'skip(1)', 'take(2)'] },
  { key: 'semantics-laziness', markers: ['executed === false', 'pulls the pipeline'] },
  { key: 'semantics-generator', markers: ['one-shot', 'recreate the source'] },
  { key: 'semantics-equality', markers: ['mem-set', 'value equality'] },
  { key: 'imports-base', markers: ["from '@linq.ts/core/sync'", 'no plugin'] },
  { key: 'imports-narrow', markers: ['mem-order', 'mem-set', 'mem-group', 'mem-join', 'mem-aggregate', 'mem-sequence'] },
  { key: 'imports-full', markers: ["@linq.ts/core/mem'", 'umbrella'] },
  { key: 'imports-syncread', markers: ['sync-read', 'read-only'] },
  { key: 'imports-async', markers: ["from '@linq.ts/core'", 'await'] },
  { key: 'core-setops', markers: ["from '@linq.ts/core/sync'", 'sequenceEqual'] },
  { key: 'core-setops-by', markers: ['unionBy', 'intersectBy', 'exceptBy'] },
  { key: 'view-watch', markers: ['@linq.ts/core/watch', 'toArray()', 'toList()', 'toHashSet()', 'toDictionary(', 'toLookup(', 'changes()', 'full ordered baseline'] },
  { key: 'view-subscribe', markers: ['unread differences', 'subscribeDirty', 'invalidate()', 'dispose()', 'coalesce'] },
  { key: 'view-memory', markers: ['Plain Array and Set', 'local-writes', 'Direct in-place edits', 'changed()', 'invalidate()'] },
  { key: 'view-cache', markers: ['Cached tables', 'local writes', 'pull', 'reconciliation', 'resetPartition', 'setPOV', 'subscribeInvalidations', 'host hint', 'Cross-tab limitation'] },
  { key: 'view-coverage', markers: ['coverage', 'local-writes', 'provider-events', 'host-signals', 'manual', 'opaque', 'gaps', 'subscribeInvalidations'] },
  { key: 'imports-lq', markers: ['global tag (compiled)', 'no import'] },
  { key: 'datastore-quickstart', markers: ['KnexStore', 'toQueryPlan', 'beginTransaction', 'Bo'] },
  { key: 'datastore-inspect', markers: ['toSQL()', 'toQueryPlan()'] },
  { key: 'datastore-unsupported', markers: ['reject explicitly', 'pushdown'] },
  { key: 'mongodb-provider', markers: ['MongoProvider', 'toPipeline()', 'client.close()'] },
  { key: 'mongodb-aggregation', markers: ['toPipeline()', 'toQueryPlan()', '$lookup'] },
  { key: 'postgrest-provider', markers: ['PostgrestProvider', 'toRequestPlan()', 'uniqueKeys'] },
  { key: 'postgrest-paging', markers: ['count()', 'single()', 'throws: filter after window'] },
  { key: 'cache-auto-sync', markers: ["from '@linq.ts/idb/cache-auto'", 'startAutoSync', 'subscribeStatus'] },
  { key: 'sheets-cache', markers: ["from '@linq.ts/google-sheets/cache'", 'allowParticipatingAppConsistency', 'maintainSheetsCache'] },
  { key: 'sheets-scheduling', markers: ["from '@linq.ts/google-sheets/scheduling'", 'createSheetsRequestScheduler', 'quotaKeys'] },
  { key: 'home-install', markers: ['@linq.ts/knex', '@linq.ts/idb'] },
  { key: 'install-library', markers: ['@linq.ts/knex', '@linq.ts/idb'] },
]
for (const { key, markers } of driftChecks) {
  const keyTag = "\n\t'" + key + "':"
  const start = snippetsSrc.indexOf(keyTag)
  const codeStart = start >= 0 ? snippetsSrc.indexOf('code: `', start) : -1
  const codeEnd = codeStart >= 0 ? snippetsSrc.indexOf('`,', codeStart + 7) : -1
  const block = codeEnd > codeStart ? [null, snippetsSrc.slice(codeStart + 7, codeEnd)] : null
  if (!block) {
    fail("snippet missing: '" + key + "' not found in src/lib/snippets.ts")
    continue
  }
  const body = block[1]
  const all = staleKey === key ? [...markers, '__deliberate-missing-marker__'] : markers
  for (const marker of all) {
    if (!body.includes(marker)) fail("snippet drift: '" + key + "' missing marker " + JSON.stringify(marker))
  }
  console.log('check:docs: snippet ok: ' + key)
}

// 3. Route/link checks
function collectRoutes(dir, prefix = '') {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const route = prefix + '/' + entry.name
    if (entry.isDirectory()) {
      if (existsSync(join(dir, entry.name, '+page.svelte'))) out.push(route)
      out.push(...collectRoutes(join(dir, entry.name), route))
    }
  }
  return [...new Set(out)].map((r) => r.replace(/\/$/, '') || '/')
}
const _collected = collectRoutes(routesDir)
if (existsSync(join(routesDir, '+page.svelte'))) _collected.push('/')
const routes = new Set(_collected)
const requiredRoutes = [
  '/collections', '/collections/quickstart', '/collections/cookbook',
  '/collections/semantics', '/collections/imports', '/data-stores',
  '/data-stores/quickstart', '/data-stores/execution',
]
for (const r of requiredRoutes) {
  if (!routes.has(r)) fail('route missing: ' + r + ' (no +page.svelte)')
  else console.log('check:docs: route ok: ' + r)
}
const touchedFiles = [
  join(routesDir, '+page.svelte'), join(routesDir, '+route.svelte'),
  join(root, 'src', 'lib', 'search.ts'),
  join(routesDir, 'install', '+page.svelte'), join(routesDir, 'quickstart', '+page.svelte'),
  join(routesDir, 'collections', '+page.svelte'),
  join(routesDir, 'collections', 'quickstart', '+page.svelte'),
  join(routesDir, 'collections', 'cookbook', '+page.svelte'),
  join(routesDir, 'collections', 'semantics', '+page.svelte'),
    join(routesDir, 'collections', 'imports', '+page.svelte'),
  join(routesDir, 'core', 'observation', '+page.svelte'),
  join(routesDir, 'data-stores', '+page.svelte'),
  join(routesDir, 'data-stores', 'quickstart', '+page.svelte'),
  join(routesDir, 'data-stores', 'execution', '+page.svelte'),
]
const hrefRe = /href="(\/[^"#?]*?)"/g
for (const file of touchedFiles) {
  if (!existsSync(file)) { fail('link source missing: ' + file); continue }
  const src = readFileSync(file, 'utf8')
  for (const m of src.matchAll(hrefRe)) {
    const href = (m[1].replace(/\/$/, '') || '/')
    if (!routes.has(href)) fail('broken internal link: ' + href + ' (from ' + file + ')')
  }
  console.log('check:docs: links ok: ' + file)
}
for (const legacy of ['/core/filtering', '/knex/provider', '/install', '/quickstart']) {
  if (!routes.has(legacy)) fail('existing guide unreachable: ' + legacy)
}

// 4. Packaged skill references
if (existsSync(skillsDir)) {
  for (const skill of readdirSync(skillsDir)) {
    const md = join(skillsDir, skill, 'SKILL.md')
    if (!existsSync(md)) { fail('skill missing SKILL.md: ' + skill); continue }
    const body = readFileSync(md, 'utf8')
    if (!/^---\nname:\s*\S+/m.test(body) || !/description:\s*\S+/.test(body)) {
      fail('skill front-matter invalid: ' + skill + ' (needs name + description)')
    }
    for (const m of body.matchAll(/\]\((?!https?:|#|mailto:)([^)]+)\)/g)) {
      const rel = m[1].split('#')[0]
      if (!rel || rel.startsWith('<')) continue
      if (!existsSync(join(skillsDir, skill, rel))) fail('skill resource missing: ' + skill + '/' + rel)
    }
    console.log('check:docs: skill ok: ' + skill)
  }
} else {
  console.log('check:docs: no packaged core skills yet - skipping skill checks')
}

if (failures.length > 0) {
  console.error('\ncheck:docs: ' + failures.length + ' failure(s)')
  process.exit(1)
}
console.log('\ncheck:docs: all checks passed')
