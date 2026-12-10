// bundle:report - reproducible fluent + referenced compiled bundle measurements.
// Fluent rows concatenate the shipped dist entry + shared chunks, then strip
// comments/whitespace as a documented minification approximation and gzip.
// Compiled lq rows are referenced (not rebuilt): fixtures/lq-sync publishes
// rollup+terser numbers in its README - this script quotes them verbatim with
// the fixture date so claims stay comparable without new build deps here.
// Usage: node scripts/bundle-report.mjs
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const repoRoot = join(root, '..', '..')
const coreDist = join(repoRoot, 'packages', 'core', 'dist')
const pkg = JSON.parse(readFileSync(join(repoRoot, 'packages', 'core', 'package.json'), 'utf8'))

function concatDist(entryFiles) {
  const seen = new Set()
  const chunks = new Set()
  const queue = [...entryFiles]
  let raw = ''
  while (queue.length > 0) {
    const f = queue.shift()
    if (seen.has(f)) continue
    seen.add(f)
    const p = join(coreDist, f)
    if (!existsSync(p)) throw new Error('dist file missing (run pnpm build first): ' + f)
    const src = readFileSync(p, 'utf8')
    raw += src + '\n'
    for (const m of src.matchAll(/from\s+["']\.\/([^"']+\.js)["']/g)) {
      if (!seen.has(m[1])) { queue.push(m[1]); chunks.add(m[1]) }
    }
  }
  return { raw, chunks: [...chunks] }
}
function measure(entryFiles) {
  const { raw, chunks } = concatDist(entryFiles)
  const min = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\n)\s*\/\/[^\n]*/g, '$1').replace(/\s+/g, ' ')
  const rawBuf = Buffer.from(raw)
  const minBuf = Buffer.from(min)
  return { raw: rawBuf.length, min: minBuf.length, gzip: gzipSync(minBuf).length, chunks: chunks.length }
}
const fluent = {
  'fluent-base (sync, no plugin)': ['sync.js'],
  'fluent-narrow (sync + mem-order + mem-set)': ['sync.js', 'mem-order.js', 'mem-set.js'],
  'fluent-full-memory (sync + mem umbrella)': ['sync.js', 'mem-all.js'],
}
const date = new Date().toISOString().slice(0, 10)
console.log('# Bundle report (' + date + ')')
console.log('')
console.log('Package: @linq.ts/core@' + pkg.version + ' (workspace dist, built from this repo via `pnpm build`).')
console.log('Runtime: ' + process.version + '. Entries concatenate the dist entry plus its shared chunks;')
console.log('min* = comment/whitespace-stripped approximation (not terser); gzip = gzip(min*).')
console.log('Reproduce: `pnpm build && pnpm --filter docs-site bundle:report`.')
console.log('')
console.log('| entry | raw (B) | min* (B) | gzip(min) (B) | shared chunks |')
console.log('|---|---|---|---|---|')
for (const [name, files] of Object.entries(fluent)) {
  const m = measure(files)
  console.log('| ' + name + ' | ' + m.raw + ' | ' + m.min + ' | ' + m.gzip + ' | ' + m.chunks + ' |')
}
console.log('')
console.log('Referenced compiled lq (rollup + terser, fixtures/lq-sync README, 2026-12-10):')
console.log('| entry | min (B) | gzip (B) |')
console.log('|---|---|---|')
console.log('| compiled-sync base (filter/project over Set) | 10765 | 3632 |')
console.log('| compiled-sync ordering | 12153 | 4044 |')
console.log('| compiled-sync insert-only | 21028 | 6543 |')
console.log('| compiled-sync full-memory insert | 36298 | 9862 |')
console.log('')
console.log('Reading the table: application bundle bytes for the listed entry - not installed package size.')
