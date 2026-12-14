import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const NL = String.fromCharCode(10)
const pkgs = execSync('git ls-files "packages/*/package.json" "apps/*/package.json" || true', { encoding: 'utf8' }).split(NL).map((l) => l.trim()).filter((l) => l.length > 0)
const bad = []
// Only these package names may ever publish to npm. Everything else
// (including any future non-private packages/* addition) must be added
// here deliberately.
const PUBLISH_ALLOW = new Set(['@linq.ts/core', '@linq.ts/lq', '@linq.ts/knex', '@linq.ts/idb', '@linq.ts/google-sheets', '@linq.ts/mongodb'])
for (const p of pkgs) {
  const j = JSON.parse(readFileSync(p, 'utf8'))
  const underApps = p.startsWith('apps/')
  if (underApps && j.private !== true) bad.push(p + ' (apps/* must be "private": true)')
  if (j.private !== true && !PUBLISH_ALLOW.has(j.name)) bad.push(p + ' (' + j.name + ' is not in the publish allow-list)')
}
if (bad.length > 0) {
  console.error('publish fence: non-private packages outside packages/*:' + NL + bad.join(NL))
  process.exit(1)
}
console.log('publish fence ok: ' + pkgs.length + ' package(s) checked')
