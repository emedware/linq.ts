import { lqPlugin } from '@linq.ts/lq/plugin'
import typescript from '@rollup/plugin-typescript'
import terser from '@rollup/plugin-terser'
import { defineConfig } from 'rollup'
import { nodeResolve } from '@rollup/plugin-node-resolve'

const compile = lqPlugin({ mode: 'compile', flavor: 'sync' })
const ts = () => typescript({ tsconfig: './tsconfig.json', module: 'ESNext' })
// `nodeResolve` inlines `@linq.ts/*` tarball deps into the bundle so the
// output is self-contained (no `import … from '@linq.ts/…'` left) — that is
// what the parser-free assertions check.
const resolve = () =>
	nodeResolve({ resolveOnly: [/^@linq\.ts\//], extensions: ['.ts', '.mts', '.js', '.mjs'] })

export default defineConfig([
	{
		input: 'src/main.ts',
		output: { file: 'dist/bundle.js', format: 'es' },
		plugins: [compile, ts(), resolve()],
	},
	{
		input: 'src/main.ts',
		output: { file: 'dist/bundle.min.js', format: 'es' },
		plugins: [compile, ts(), resolve(), terser()],
	},
	// `+mem-cud` write variant: same pipeline over the CUD entry point, so
	// the old full-sync ceilings keep guarding the write path.
	{
		input: 'src/main-cud.ts',
		output: { file: 'dist/bundle-cud.js', format: 'es' },
		plugins: [compile, ts(), resolve()],
	},
	{
		input: 'src/main-cud.ts',
		output: { file: 'dist/bundle-cud.min.js', format: 'es' },
		plugins: [compile, ts(), resolve(), terser()],
	},
	// No-opt-in negative control (verbs, no `lq` template): same insert shape
	// as `main-cud.ts` but WITHOUT the `mem-cud` side-effect import, so the
	// bundle must carry no CUD machinery and must throw the opt-in error at
	// execution. `compile` is a no-op here (no `lq` template) — that's the point.
	{
		input: 'src/main-cud-oops.ts',
		output: { file: 'dist/bundle-cud-oops.js', format: 'es' },
		plugins: [compile, ts(), resolve()],
	},
	{
		input: 'src/main-cud-oops.ts',
		output: { file: 'dist/bundle-cud-oops.min.js', format: 'es' },
		plugins: [compile, ts(), resolve(), terser()],
	},
])
