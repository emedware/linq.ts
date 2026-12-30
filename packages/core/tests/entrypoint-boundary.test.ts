import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect } from 'chai'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const repo = join(root, '..', '..')

/**
 * Source-level bundle boundary (tasks 3.2): bundle real uses of each
 * entrypoint with browser platform settings (esbuild metafile, no
 * tree-shaking assumptions — a re-exported helper must fail even if
 * unused) and assert the module graph. The packed-consumer gate
 * (`fixtures/consumer-smoke/checks/check-boundary.mjs`) is the canonical
 * packed mirror; this test catches leaks in `pnpm test` without packing.
 *
 * esbuild is a declared devDependency of @linq.ts/core. A failed resolve
 * THROWS (test fails) — this gate must never silently pass without running.
 */
const coreRequire = createRequire(join(root, 'package.json'))
let esbuildPath: string
try {
	// Resolve through core's OWN node_modules only: tsx's resolver otherwise
	// traverses pnpm's virtual store and finds transitive esbuild copies,
	// masking a missing declared install. A missing declared dependency
	// must fail this gate, never silently skip.
	const declaredDir = join(root, 'node_modules', 'esbuild')
	if (!existsSync(join(declaredDir, 'package.json')))
		throw new Error('declared esbuild not installed under @linq.ts/core/node_modules')
	esbuildPath = coreRequire.resolve('esbuild', { paths: [root] })
	// pnpm installs via a symlink into the virtual store; compare realpaths.
	const realDeclared = realpathSync(declaredDir)
	if (!realpathSync(esbuildPath).startsWith(realDeclared + sep) && esbuildPath !== realDeclared)
		throw new Error(`esbuild resolved outside @linq.ts/core/node_modules: ${esbuildPath}`)
} catch (e) {
	throw new Error(
		`entrypoint-boundary: cannot resolve declared devDependency "esbuild" from @linq.ts/core (${(e as Error).message}) — run \`pnpm install\`. This boundary gate must not skip.`
	)
}

async function bundleInputs(entrySource: string): Promise<string[]> {
	const esbuild = (await import(pathToFileURL(esbuildPath).href)) as {
		build: (
			opts: Record<string, unknown>
		) => Promise<{ metafile: { inputs: Record<string, unknown> } }>
	}
	const dir = mkdtempSync(join(tmpdir(), 'linq-boundary-'))
	try {
		const entry = join(dir, 'entry.ts')
		writeFileSync(entry, entrySource)
		// Empty nearest tsconfig + tsconfigRaw with no paths: inherited
		// workspace tsconfig mappings must not influence resolution.
		writeFileSync(join(dir, 'tsconfig.json'), '{ "compilerOptions": {} }\n')
		const result = await esbuild.build({
			entryPoints: [entry],
			bundle: true,
			format: 'esm',
			platform: 'browser',
			metafile: true,
			absWorkingDir: dir,
			outfile: join(dir, 'bundle.mjs'),
			tsconfigRaw: { compilerOptions: { paths: {} } },
			alias: {
				'@linq.ts/core/cache-http': join(root, 'src/cache-http.ts'),
				'@linq.ts/core/cache-http-server': join(root, 'src/cache-http-server.ts'),
				'@linq.ts/core/cache-sync': join(root, 'src/cache-sync.ts'),
				'@linq.ts/core/durable-batches': join(root, 'src/durable-batches.ts'),
				'@linq.ts/idb/durable-batches': join(repo, 'packages/idb/src/durable-entry.ts'),
				'@linq.ts/idb/cache': join(repo, 'packages/idb/src/cache-entry.ts'),
				'@linq.ts/idb/cache-auto': join(repo, 'packages/idb/src/cache-auto-entry.ts'),
				'@linq.ts/core': join(root, 'src/index.ts'),
				'@linq.ts/core/sync': join(root, 'src/sync.ts'),
				'@linq.ts/core/sync-read': join(root, 'src/sync-read.ts'),
				'@linq.ts/core/watch': join(root, 'src/watch.ts'),
				'@linq.ts/knex/cache-server': join(repo, 'packages/knex/src/cache-server-entry.ts'),
				'@linq.ts/knex/cache': join(repo, 'packages/knex/src/cache-entry.ts'),
				'@linq.ts/google-sheets/cache': join(repo, 'packages/google-sheets/src/cache.ts'),
				'@linq.ts/google-sheets/cache-server': join(
					repo,
					'packages/google-sheets/src/cache-server-entry.ts'
				),
			},
		})
		return Object.keys(result.metafile.inputs)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

/** Sync-client allowlist: ONLY cache-http/cache-sync (plus the entry) may appear. */
const CLIENT_ALLOWED = /(^|[\\/])(cache-(http|sync)|durable-batches)\.ts$/
function clientLeaks(inputs: string[], entryMarker = 'entry.ts'): string[] {
	return inputs.filter((p) => !p.endsWith(entryMarker) && !CLIENT_ALLOWED.test(p))
}

function hasLeak(inputs: string[]): string | undefined {
	return inputs.find(
		(p) =>
			(/cache-server|cache-setup|cache-http-server|cache-entry/.test(p) && /knex/.test(p)) ||
			/node_modules[\\/]knex|node_modules[\\/]mongodb|node_modules[\\/]pg[\\/]/.test(p) ||
			/packages[\\/]knex[\\/]src|packages[\\/]mongodb[\\/]src|packages[\\/]google-sheets[\\/]src/.test(
				p
			)
	)
}

describe('provider entrypoint bundle boundary (3.2)', () => {
	it('sync-client-only graph contains ONLY cache-http/cache-sync (allowlist)', async () => {
		const inputs = await bundleInputs(`
			import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
			const t = createFetchCacheTransport('https://sync.example/api')
			console.log(typeof t.describe, typeof t.pull, typeof t.push)
		`)
		expect(inputs.length, 'graph must be non-empty (gate actually ran)').to.be.greaterThan(0)
		expect(inputs.join('\n')).to.contain('cache-http')
		expect(inputs.join('\n')).to.contain('cache-sync')
		expect(
			clientLeaks(inputs),
			`client graph exceeds allowlist (query/compiler/provider/driver leak): ${inputs.join(', ')}`
		).to.deep.equal([])
		expect(hasLeak(inputs), `client leak in: ${inputs.join(', ')}`).to.equal(undefined)
	})

	it('direct-only root graph excludes synchronization modules', async () => {
		const inputs = await bundleInputs(`
			import { from } from '@linq.ts/core'
			console.log(from([1, 2, 3]).toArray())
		`)
		expect(inputs.length).to.be.greaterThan(0)
		const sync = inputs.filter((p) => /cache-sync|cache-http/.test(p))
		expect(sync, `root leak: ${sync.join(', ')}`).to.deep.equal([])
	})

	it('negative fixture: a client barrel re-exporting a server helper fails', async () => {
		const inputs = await bundleInputs(`
			export { setupCacheTracking } from '@linq.ts/knex/cache-server'
			import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
			console.log(createFetchCacheTransport, setupCacheTracking)
		`)
		expect(inputs.length).to.be.greaterThan(0)
		expect(hasLeak(inputs), 'negative fixture must be caught by the boundary check').to.not.equal(
			undefined
		)
		expect(
			clientLeaks(inputs).length,
			'server re-export must exceed the client allowlist'
		).to.be.greaterThan(0)
	})

	it('negative fixture: a client barrel re-exporting the core query surface fails', async () => {
		const inputs = await bundleInputs(`
			export { from } from '@linq.ts/core'
			import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
			console.log(createFetchCacheTransport, from)
		`)
		expect(inputs.length).to.be.greaterThan(0)
		expect(
			clientLeaks(inputs),
			`query/compiler re-export must exceed the client allowlist: ${inputs.join(', ')}`
		).to.not.deep.equal([])
	})

	it('durable-batches client graph contains only durable-batches/cache-sync (no server/driver leak)', async () => {
		const inputs = await bundleInputs(`
			import { createDurableBatchExecutor } from '@linq.ts/core/durable-batches'
			console.log(typeof createDurableBatchExecutor)
		`)
		expect(inputs.length).to.be.greaterThan(0)
		expect(inputs.join('\n')).to.contain('durable-batches')
		expect(clientLeaks(inputs), `durable graph leak: ${inputs.join(', ')}`).to.deep.equal([])
		expect(hasLeak(inputs), `durable leak in: ${inputs.join(', ')}`).to.equal(undefined)
	})
	it('cache-auto graph contains only idb cache store + core cache contracts (no remote provider/server leak)', async () => {
		const inputs = await bundleInputs(`
			import { startAutoSync } from '@linq.ts/idb/cache-auto'
			console.log(typeof startAutoSync)
		`)
		expect(inputs.length, 'graph must be non-empty (gate actually ran)').to.be.greaterThan(0)
		expect(inputs.join('\n')).to.contain('auto-sync')
		// cache-store is type-only here (erased); the runtime graph stays in idb.
		expect(inputs.join('\n')).to.not.contain('knex')
		expect(inputs.join('\n')).to.not.contain('mongodb')
		expect(inputs.join('\n')).to.not.contain('google-sheets')
		expect(hasLeak(inputs), `cache-auto leak in: ${inputs.join(', ')}`).to.equal(undefined)
	})
	it('package exports declare canonical entries with ESM/CJS/types', () => {
		const core = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
			exports: Record<string, Record<string, string>>
		}
		for (const sub of [
			'./cache-sync',
			'./cache-http',
			'./cache-http-server',
			'./durable-batches',
		]) {
			expect(core.exports[sub]?.types, sub).to.match(/\.d\.ts$/)
			expect(core.exports[sub]?.import, sub).to.match(/\.js$/)
			expect(core.exports[sub]?.require, sub).to.match(/\.cjs$/)
		}
		const idbPkg = JSON.parse(readFileSync(join(repo, 'packages/idb/package.json'), 'utf8')) as {
			exports: Record<string, Record<string, string>>
		}
		expect(idbPkg.exports['./durable-batches']?.import).to.match(/durable-entry\.js$/)
		expect(idbPkg.exports['./cache']?.import).to.match(/cache-entry\.js$/)
		expect(idbPkg.exports['./cache-auto']?.import).to.match(/cache-auto-entry\.js$/)
		const knexPkg = JSON.parse(readFileSync(join(repo, 'packages/knex/package.json'), 'utf8')) as {
			exports: Record<string, Record<string, string>>
		}
		expect(knexPkg.exports['./cache-server']?.import).to.match(/cache-server-entry\.js$/)
		expect(knexPkg.exports['./cache']?.import).to.match(/cache-entry\.js$/)
	})

	it('google-sheets/cache browser graph contains only cache + cache-sync (no provider/server)', async () => {
		const inputs = await bundleInputs(`
			import { createSheetsCacheTransport, maintainSheetsCache } from '@linq.ts/google-sheets/cache'
			console.log(typeof createSheetsCacheTransport, typeof maintainSheetsCache)
		`)
		expect(inputs.length, 'graph must be non-empty (gate actually ran)').to.be.greaterThan(0)
		expect(inputs.join('\\n')).to.contain('google-sheets')
		const norm = (p: string) => p.split('\\').join('/')
		const leaks = inputs.filter(
			(p) =>
				!p.endsWith('entry.ts') &&
				!norm(p).endsWith('google-sheets/src/cache.ts') &&
				!CLIENT_ALLOWED.test(p)
		)
		expect(leaks, `sheets cache client graph leak: ${leaks.join(', ')}`).to.deep.equal([])
		// hasLeak() flags ANY google-sheets/src path (built for entries that
		// must not touch google-sheets at all); here only the server/provider
		// modules are leaks.
		const serverLeak = inputs.find((p) =>
			/cache-server|coordination|coordinated-provider|provider\.ts|source\.ts|cud\.ts/.test(p)
		)
		expect(serverLeak, `sheets cache server leak in: ${inputs.join(', ')}`).to.equal(undefined)
	})

	it('google-sheets/cache packed dist (ESM/CJS/types) load; server dist avoids the provider graph', async () => {
		const gsRoot = join(repo, 'packages/google-sheets')
		for (const f of [
			'dist/cache.js',
			'dist/cache.cjs',
			'dist/cache.d.ts',
			'dist/cache-server-entry.js',
			'dist/cache-server-entry.cjs',
			'dist/cache-server-entry.d.ts',
		])
			expect(existsSync(join(gsRoot, f)), f).to.equal(true)
		const esm = (await import(pathToFileURL(join(gsRoot, 'dist/cache.js')).href)) as Record<
			string,
			unknown
		>
		expect(esm).to.have.property('createSheetsCacheTransport')
		const cjs = coreRequire(join(gsRoot, 'dist/cache.cjs')) as Record<string, unknown>
		expect(cjs).to.have.property('createSheetsCacheTransport')
		const serverEsm = (await import(
			pathToFileURL(join(gsRoot, 'dist/cache-server-entry.js')).href
		)) as Record<string, unknown>
		expect(serverEsm).to.have.property('SheetsCacheServer')
		const serverCjs = coreRequire(join(gsRoot, 'dist/cache-server-entry.cjs')) as Record<
			string,
			unknown
		>
		expect(serverCjs).to.have.property('SheetsCacheServer')
		// The packed browser bundle must not reference server/provider modules.
		const clientBundle = readFileSync(join(gsRoot, 'dist/cache.js'), 'utf8')
		expect(clientBundle).to.not.contain('cache-server')
		expect(clientBundle).to.not.contain('coordinated-provider')
		expect(clientBundle).to.not.contain('AppsScript')
	})

	it('ordinary read bundles exclude optional watch observer code', async () => {
		const readInputs = await bundleInputs(`
			import { from } from '@linq.ts/core/sync'
			console.log(from([1, 2]).toArray())
		`)
		expect(readInputs.join('\n')).to.not.contain('watch.ts')
		expect(readInputs.join('\n')).to.not.contain('view-source.ts')
		expect(readInputs.join('\n')).to.not.contain('view-registry.ts')
		const watchInputs = await bundleInputs(`
			import { watch } from '@linq.ts/core/watch'
			console.log(typeof watch)
		`)
		expect(watchInputs.join('\n')).to.contain('watch.ts')
		expect(watchInputs.join('\n')).to.contain('view-source.ts')
	})

	it('default bundle source carries no cache-sync value import', () => {
		for (const file of ['index.ts', 'provide.ts', 'sync.ts']) {
			const code = readFileSync(join(root, 'src', file), 'utf8')
			expect(code, file).to.not.match(/cache-(sync|http)/)
		}
	})
})
