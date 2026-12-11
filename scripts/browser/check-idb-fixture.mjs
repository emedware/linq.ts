// Root browser check: rebuild the idb-browser fixture from packed tarballs
// and run its production-build Chromium checks. Nonzero exit on any failure.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const fixture = join(root, 'fixtures', 'idb-browser')

const run = (cmd, args, cwd) => {
	const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: false })
	if (r.status !== 0) process.exit(r.status ?? 1)
}

run('sh', [join(fixture, 'refresh.sh')], root)
run('npm', ['run', 'test:browser'], fixture)
console.log('browser-check: idb-browser fixture passed')
