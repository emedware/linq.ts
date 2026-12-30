import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { publicPackages } from './public-packages.mjs'

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const line = v => v.slice(0, v.lastIndexOf('.'))
function compare(a, b) {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

// Use the full version history so a custom dist-tag or partial run cannot
// cause an attempt to republish an immutable npm version.
export function plan(rows, mode) {
  if (!['single', 'line-cut'].includes(mode)) throw new Error('Invalid release mode')
  if (new Set(rows.map(r => line(r.local))).size !== 1) {
    throw new Error('All public packages must share major.minor')
  }
  const publish = []
  for (const { pkg, local, published } of rows) {
    if (!stable.test(local)) throw new Error(pkg + ': expected a stable local version')
    if (published !== null) {
      if (!stable.test(published)) throw new Error(pkg + ': invalid registry version')
      if (compare(local, published) < 0) throw new Error(pkg + ': local version behind npm')
      if (local === published) continue
      if (mode === 'single' && line(local) !== line(published)) {
        throw new Error(pkg + ': major.minor changed, use line-cut')
      }
    }
    publish.push(pkg)
  }
  return publish
}

export async function registryVersion(name, request = fetch) {
  const response = await request('https://registry.npmjs.org/' + name.replace('/', '%2f'), {
    signal: AbortSignal.timeout(30000),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(name + ': npm returned ' + response.status)
  const data = await response.json()
  const versions = Object.keys(data.versions ?? {}).filter(v => stable.test(v))
  if (data.name !== name || !versions.length) throw new Error(name + ': invalid npm metadata or no stable versions')
  return versions.sort(compare).at(-1)
}

async function main() {
  const rows = await Promise.all(publicPackages.map(async pkg => {
    const { name, version, private: hidden } = JSON.parse(readFileSync(
      new URL('../packages/' + pkg + '/package.json', import.meta.url), 'utf8'))
    if (hidden || name !== '@linq.ts/' + pkg) throw new Error('Unexpected public package: ' + pkg)
    return { pkg, local: version, published: await registryVersion(name) }
  }))
  console.table(rows)
  const publish = plan(rows, process.argv[2] ?? 'single')
  console.log('Publish:', publish.join(' ') || '(none)')
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = ['### npm release plan', '| Package | Local | Highest stable on npm | Action |',
      '|---|---|---|---|', ...rows.map(({ pkg, local, published }) =>
        `| @linq.ts/${pkg} | ${local} | ${published ?? 'missing'} | ${publish.includes(pkg) ? 'publish' : 'skip'} |`)]
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n')
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'publish=' + publish.join(' ') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main()
