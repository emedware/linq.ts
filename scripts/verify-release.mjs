// pnpm verify:release — one credential-free local release verification.
// Non-mutating orchestrator: every stage runs read-only checks or rebuilds
// from sources; no Biome --write, no publishing, no live credentials.
// Required-stage failure exits nonzero and names the failing stage.
import { execFileSync } from 'node:child_process'

const stages = [
  // Release gates cover libraries and editor artifacts. The docs-site build
  // needs a native V binary; its content checks run in existing-checks.
  ['build', ['pnpm', ['--filter', './packages/*', '-r', 'build']]],
  ['build-editors', ['pnpm', ['--filter', '@linq.ts/lq-editors', 'build']]],
  ['emit-vscode', ['pnpm', ['--filter', '@linq.ts/lq-editors', 'emit:vscode']]],
  ['typecheck', ['pnpm', ['typecheck']]],
  ['tests', ['pnpm', ['test']]],
  ['biome-check', ['npx', ['biome', 'check', '.']]],
  ['existing-checks', ['pnpm', ['check']]],
  ['package-contents', ['node', ['scripts/check-package-contents.mjs']]],
  ['browser', ['pnpm', ['test:browser']]],
  ['consumer-smoke', ['sh', ['fixtures/consumer-smoke/refresh.sh']]],
  ['sheets-fixture-build', ['sh', ['fixtures/sheets-fe/refresh.sh']]],
  ['parity', ['pnpm', ['test:parity']]],
  ['sqlite-cli', ['sh', ['fixtures/sqlite-cli/refresh.sh']]],
]

let failed = null
for (const [name, [cmd, args]] of stages) {
  console.log(`\nverify:release: === stage ${name} ===`)
  try {
    execFileSync(cmd, args, { stdio: 'inherit' })
    console.log(`verify:release: stage ok: ${name}`)
  } catch (err) {
    failed = name
    console.error(`verify:release: FAIL stage ${name} (exit ${err.status ?? '?'})`)
    break
  }
}
if (failed) {
  console.error(`\nverify:release: FAILED at stage ${failed}`)
  process.exit(1)
}
console.log('\nverify:release: all required stages passed (live Sheets checks remain separate — see README release checklist)')
