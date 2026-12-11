// Dual-path skill/example verification inside the packed consumer.
// Runs without workspace sources. See README for stage list.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, writeFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const repoRoot = join(root, '..', '..')
const require = createRequire(join(root, 'package.json'))
const failures = []

// 1. Skill resource check: references inside packed core skills resolve.
try {
  const pkgPath = require.resolve('@linq.ts/core/package.json')
  const pkgDir = dirname(pkgPath)
  for (const skill of ['collection-recipes', 'data-store-queries']) {
    const skillDir = join(pkgDir, 'skills', skill)
    const mdPath = join(skillDir, 'SKILL.md')
    if (!existsSync(mdPath)) {
      failures.push(`skill ${skill}: SKILL.md missing from packed tarball`)
      continue
    }
    const body = readFileSync(mdPath, 'utf8')
    if (!/^---\nname:\s*\S+/m.test(body) || !/description:\s*\S+/.test(body)) {
      failures.push(`skill ${skill}: front-matter invalid in packed tarball`)
    }
    for (const m of body.matchAll(/\]\((?!https?:|#|mailto:)([^)]+)\)/g)) {
      const rel = m[1].split('#')[0]
      if (!rel || rel.startsWith('<')) continue
      if (!existsSync(join(skillDir, rel))) failures.push(`skill ${skill}: resource missing ${rel}`)
    }
    console.log(`dual-path: skill ok ${skill}`)
  }
} catch (err) {
  failures.push(`skill check failed: ${err.message}`)
}

// 2. Recipe examples: run each recipe-*.ts in an isolated process against
// packed tarballs (temp dir; fixture node_modules on the lookup path).
{
  const examplesDir = join(repoRoot, 'apps', 'docs-site', 'examples')
  const recipes = readdirSync(examplesDir).filter((f) => f.startsWith('recipe-') && f.endsWith('.ts')).sort()
  if (recipes.length === 0) failures.push('no recipe-*.ts examples found')
  for (const file of recipes) {
    const dir = mkdtempSync(join(tmpdir(), 'consumer-smoke-recipe-'))
    try {
      copyFileSync(join(examplesDir, file), join(dir, file))
      copyFileSync(join(examplesDir, '_check.ts'), join(dir, '_check.ts'))
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
      execFileSync(process.execPath, ['--import', 'tsx', join(dir, file)], {
        cwd: root,
        stdio: 'pipe',
        timeout: 120000,
        env: { ...process.env, NODE_PATH: join(root, 'node_modules') },
      })
      console.log(`dual-path: recipe ok ${file}`)
    } catch (err) {
      const out = [err.stdout?.toString(), err.stderr?.toString()].filter(Boolean).join('\n')
      failures.push(`recipe ${file} failed\n${out}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

// 3. docs-site check:docs (repo-local behavior check, required stage).
try {
  execFileSync('node', [join(repoRoot, 'apps', 'docs-site', 'scripts', 'check-docs.mjs')], {
    cwd: repoRoot,
    stdio: 'pipe',
    timeout: 300000,
  })
  console.log('dual-path: check:docs ok')
} catch (err) {
  const out = [err.stdout?.toString(), err.stderr?.toString()].filter(Boolean).join('\n')
  failures.push(`check:docs failed\n${out}`)
}

// 4. Clean-tarball verification: bare temp dir installs ONLY the two
// packed tarballs, then imports the advertised roots (no devDeps).
{
  const dir = mkdtempSync(join(tmpdir(), 'consumer-smoke-clean-'))
  try {
    const coreTgz = join(root, 'vendor', 'linq.ts-core-0.1.0.tgz')
    const lqTgz = join(root, 'vendor', 'linq.ts-lq-0.1.0.tgz')
    if (!existsSync(coreTgz) || !existsSync(lqTgz)) {
      failures.push('clean-tarball: vendor tarballs missing (run refresh.sh first)')
    } else {
      execFileSync('npm', ['install', '--no-audit', '--no-fund', coreTgz, lqTgz], {
        cwd: dir,
        stdio: 'pipe',
        timeout: 300000,
      })
      const probe = [
        `const core = await import('@linq.ts/core')`,
        `const { lq } = await import('@linq.ts/lq')`,
        `const rows = await lq\`from u in \${core.from([{ n: 1 }])} select u.n\`.toArray()`,
        `if (JSON.stringify(rows) !== '[1]') { console.error('clean-tarball MISMATCH ' + JSON.stringify(rows)); process.exit(1) }`,
        `console.log('clean-tarball: ok ' + JSON.stringify(rows))`,
      ].join('; ')
      execFileSync(process.execPath, ['--input-type', 'module', '--eval', probe], {
        cwd: dir,
        stdio: 'pipe',
        timeout: 60000,
      })
      console.log('dual-path: clean-tarball ok')
    }
  } catch (err) {
    const out = [err.stdout?.toString(), err.stderr?.toString()].filter(Boolean).join('\n')
    failures.push(`clean-tarball failed\n${out}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 5. Packed lq-sync bundle assertions (task 3.1 shared stage): run the lq-sync
// fixture build + bundle + size + test assertions WITHOUT repacking (the
// refresh script repacks + reinstalls; the packed tarballs are already
// fresh from this fixture's own refresh). Size-ceiling failures are
// reported by the lq-sync fixture itself and propagate here.
{
  const syncDir = join(repoRoot, 'fixtures', 'lq-sync')
  if (existsSync(join(syncDir, 'refresh.sh'))) {
    try {
      execFileSync('npm', ['run', 'build'], { cwd: syncDir, stdio: 'pipe', timeout: 300000 })
      execFileSync('npm', ['run', 'bundle'], { cwd: syncDir, stdio: 'pipe', timeout: 300000 })
      execFileSync('npm', ['run', 'sizes', '--', '--check'], { cwd: syncDir, stdio: 'pipe', timeout: 120000 })
      execFileSync('npm', ['test'], { cwd: syncDir, stdio: 'pipe', timeout: 300000 })
      console.log('dual-path: lq-sync assertions ok')
    } catch (err) {
      const out = [err.stdout?.toString(), err.stderr?.toString()].filter(Boolean).join('\n')
      failures.push(`lq-sync assertions failed\n${out}`)
    }
  }
}

if (failures.length > 0) {
  for (const f of failures) console.error(`dual-path: FAIL ${f}`)
  console.error(`dual-path: ${failures.length} failure(s)`)
  process.exit(1)
}
console.log('dual-path: collection-recipes + data-store-queries + check:docs + clean-tarball all pass')
