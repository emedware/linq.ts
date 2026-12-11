// Manifest-driven advertised export check: load every declared core + lq
// subpath under its declared ESM (import) and CJS (require) conditions.
// Side-effect feature modules run in isolated child processes so one
// module's global installs cannot mask another's.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
import { existsSync as _exists } from 'node:fs'
const require = createRequire(join(root, 'package.json'))

function loadManifest(name) {
  const entry = require.resolve(name)
  let dir = dirname(entry)
  while (dir !== dirname(dir)) {
    const cand = join(dir, 'package.json')
    try {
      const parsed = JSON.parse(readFileSync(cand, 'utf8'))
      if (parsed.name === name) return { manifest: parsed, pkgDir: dir }
    } catch {}
    dir = dirname(dir)
  }
  throw new Error(name + ' manifest not found above ' + entry)
}

const SIDE_EFFECT_SUBPATHS = new Set([
  './mem', './mem-order', './mem-set', './mem-group', './mem-join',
  './mem-aggregate', './mem-sequence', './mem-insert', './mem-update',
  './mem-delete', './mem-merge', './mem-transaction',
])

const failures = []
const checked = []

function checkIsolated(specifier, condition) {
  const probe = condition === 'import'
    ? `import(${JSON.stringify(specifier)}).then(() => console.log('ok')).catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1) })`
    : `try { require(${JSON.stringify(specifier)}); console.log('ok') } catch (e) { console.error(e && e.message ? e.message : e); process.exit(1) }`
  try {
    execFileSync(process.execPath, ['--input-type', condition === 'import' ? 'module' : 'commonjs', '--eval', probe], {
      cwd: root,
      stdio: 'pipe',
      timeout: 60000,
    })
    checked.push(`${specifier} [${condition}] (isolated)`)
  } catch (err) {
    const out = [(err.stdout && err.stdout.toString()), (err.stderr && err.stderr.toString())].filter(Boolean).join('\n')
    failures.push(`${specifier} [${condition}]: isolated load failed\n${out}`)
  }
}

for (const pkg of ['@linq.ts/core', '@linq.ts/lq', '@linq.ts/knex']) {
  const { manifest, pkgDir } = loadManifest(pkg)
  for (const [subpath, conditions] of Object.entries(manifest.exports || {})) {
    if (typeof conditions === 'string') continue
    if (subpath === './package.json') continue
    const specifier = pkg + (subpath === '.' ? '' : subpath.slice(1))
    const importTarget = conditions.import
    const requireTarget = conditions.require
    if (!importTarget) failures.push(`${pkg}${subpath} [import]: missing import condition in packed manifest`)
    if (!requireTarget) failures.push(`${pkg}${subpath} [require]: missing require condition in packed manifest`)
    if (SIDE_EFFECT_SUBPATHS.has(subpath)) {
      if (importTarget) checkIsolated(specifier, 'import')
      if (requireTarget) checkIsolated(specifier, 'require')
      continue
    }
    if (importTarget) {
      try {
        await import(specifier)
        checked.push(`${specifier} [import]`)
      } catch (err) {
        failures.push(`${specifier} [import]: ${err.message}`)
      }
    }
    if (requireTarget) {
      try {
        require(specifier)
        checked.push(`${specifier} [require]`)
      } catch (err) {
        failures.push(`${specifier} [require]: ${err.message}`)
      }
    }
  }
  const files = manifest.files || []
  for (const expected of [...(pkg === '@linq.ts/knex' ? [] : ['skills']), 'README.md', 'LICENSE.md']) {
    if (!files.includes(expected)) {
      failures.push(`${pkg}: packed files missing ${expected}`)
      continue
    }
    try {
      statSync(join(pkgDir, expected))
      checked.push(`${pkg}/${expected} [metadata]`)
    } catch (err) {
      failures.push(`${pkg}/${expected}: missing from packed tarball`)
    }
  }
}

for (const c of checked) console.log(`exports: ok ${c}`)
if (failures.length > 0) {
  for (const f of failures) console.error(`exports: FAIL ${f}`)
  console.error(`exports: ${failures.length} failure(s)`)
  process.exit(1)
}
console.log(`exports: all ${checked.length} targets loaded`)
