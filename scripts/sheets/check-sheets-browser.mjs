// Root Sheets browser check (task 4.1): refresh the packed fixture, then run
// its credential-free Chromium coverage. Nonzero exit on any failure.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const fixture = join(root, 'fixtures', 'sheets-fe')

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: false })
  if (r.status !== 0) process.exit(r.status ?? 1)
}

run('sh', [join(fixture, 'refresh.sh')], root)
run('npm', ['run', 'test:browser'], fixture)
console.log('browser-check: sheets-fe fixture passed')
