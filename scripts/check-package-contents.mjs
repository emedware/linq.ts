// Inspect both packing tools: exports must be usable regardless of ignore rules.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const selected = process.argv.slice(2)
const packages = readdirSync(join(root, 'packages'))
for (const name of selected) assert(packages.includes(name), `unknown package: ${name}`)

const destination = mkdtempSync(join(tmpdir(), 'linq-pack-check-'))
try {
  for (const name of selected.length ? selected : packages) {
    const cwd = join(root, 'packages', name)
    const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
    if (manifest.private) continue
    assert(typeof manifest.description === 'string' && manifest.description.trim().length > 0 && !/<[^>]+>/.test(manifest.description), `${manifest.name}: provide a plain-text description`)
    assert(Array.isArray(manifest.keywords) && manifest.keywords.length > 0 && manifest.keywords.every(k => typeof k === 'string' && k.trim().length > 0), `${manifest.name}: provide nonempty search keywords`)
    const npm = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))[0]
    execFileSync('pnpm', ['pack', '--pack-destination', destination], { cwd, stdio: 'pipe' })
    const archive = join(destination, `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`)
    const paths = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n').map(p => p.replace(/^package\//, ''))
    for (const [tool, files] of [['npm', npm.files.map(f => f.path)], ['pnpm', paths]]) {
      for (const required of ['README.md', 'LICENSE.md', ...Object.values(manifest.exports).flatMap(e => typeof e === 'string' ? [e] : Object.values(e)).map(p => p.replace(/^\.\//, ''))]) {
        assert(files.includes(required), `${manifest.name}: ${tool} package missing ${required}`)
      }
      assert(!files.some(p => /^(src|tests)\//.test(p)), `${manifest.name}: ${tool} includes sources/tests`)
    }
    const packed = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8' }))
    assert.equal(packed.description, manifest.description, `${manifest.name}: packed description differs`)
    assert.deepEqual(packed.keywords, manifest.keywords, `${manifest.name}: packed keywords differ`)
    const readme = readFileSync(join(cwd, 'README.md'), 'utf8')
    assert(readme.trim().length > 0, `${manifest.name}: README must not be empty`)
    assert.equal(execFileSync('tar', ['-xOf', archive, 'package/README.md'], { encoding: 'utf8' }), readme, `${manifest.name}: packed README differs`)
    for (const version of Object.values(packed.dependencies ?? {})) assert(!version.startsWith('workspace:'), `${manifest.name}: unresolved workspace dependency`)
    assert.equal(execFileSync('tar', ['-xOf', archive, 'package/LICENSE.md'], { encoding: 'utf8' }), readFileSync(join(root, 'LICENSE.md'), 'utf8'))
    console.log(`package-contents: ${manifest.name} npm/pnpm exports, README, description, keywords, license and dependencies ok`)
  }
} finally {
  rmSync(destination, { recursive: true, force: true })
}
