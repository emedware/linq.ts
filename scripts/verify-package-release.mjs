// Package-local publish gate. Core builds all libraries but checks only itself.
import { publicPackages } from './public-packages.mjs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const name = process.argv[2]
if (!publicPackages.includes(name)) {
  console.error('usage: node scripts/verify-package-release.mjs <' + publicPackages.join('|') + '>')
  process.exit(1)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = `@linq.ts/${name}`
const stages = [
  ['build', 'pnpm', (name === 'core' ? ['--filter', './packages/*', '-r', 'build'] : ['--filter', `${pkg}...`, 'build'])],
  ['typecheck', 'pnpm', ['--filter', pkg, 'exec', 'tsc', '--noEmit', '-p', 'tsconfig.json']],
  ['tests', process.execPath, ['--import=tsx', 'node_modules/mocha/bin/mocha.js', '--no-config', '--extension', 'ts', `packages/${name}/tests/**/*.test.ts`]],
  ['lint', 'pnpm', ['exec', 'biome', 'check', `packages/${name}`]],
  ['package-contents', process.execPath, ['scripts/check-package-contents.mjs', name]],
]
for (const [stage, command, args] of stages) {
  console.log(`verify-package-release: ${pkg}: ${stage}`)
  try {
    execFileSync(command, args, { cwd: root, stdio: 'inherit' })
  } catch (error) {
    console.error(`verify-package-release: ${pkg}: FAIL ${stage}`)
    process.exit(error.status ?? 1)
  }
}
console.log(`verify-package-release: ${pkg}: all checks passed`)
