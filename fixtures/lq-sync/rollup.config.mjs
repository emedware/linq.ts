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

const builds = [
	{ input: 'src/main.ts', output: 'dist/bundle.js', min: 'dist/bundle.min.js' },
	{ input: 'src/main-order.ts', output: 'dist/bundle-order.js', min: 'dist/bundle-order.min.js' },
	{ input: 'src/main-insert.ts', output: 'dist/bundle-insert.js', min: 'dist/bundle-insert.min.js' },
	{
		input: 'src/main-combined.ts',
		output: 'dist/bundle-combined.js',
		min: 'dist/bundle-combined.min.js',
	},
	{ input: 'src/main-mem.ts', output: 'dist/bundle-mem.js', min: 'dist/bundle-mem.min.js' },
	// Full-umbrella write variant (historical full-sync comparison): same
	// pipeline over the `mem` umbrella entry point, so the old full-sync
	// ceilings keep guarding the write path.
	{ input: 'src/main-cud.ts', output: 'dist/bundle-cud.js', min: 'dist/bundle-cud.min.js' },
	// No-opt-in negative controls. `main-cud-oops.ts`: native verbs, no `lq`
	// template. `main-missing-read.ts` / `main-missing-write.ts`: missing
	// plugin diagnostics. `compile` is a no-op on verb-only entries (no
	// `lq` template) — that's the point.
	{
		input: 'src/main-cud-oops.ts',
		output: 'dist/bundle-cud-oops.js',
		min: 'dist/bundle-cud-oops.min.js',
	},
	{
		input: 'src/main-missing-read.ts',
		output: 'dist/bundle-missing-read.js',
		min: 'dist/bundle-missing-read.min.js',
	},
	{
		input: 'src/main-missing-write.ts',
		output: 'dist/bundle-missing-write.js',
		min: 'dist/bundle-missing-write.min.js',
	},
]

export default defineConfig(
	builds.flatMap(({ input, output, min }) => [
		{
			input,
			output: { file: output, format: 'es' },
			plugins: [compile, ts(), resolve()],
		},
		{
			input,
			output: { file: min, format: 'es' },
			plugins: [compile, ts(), resolve(), terser()],
		},
	])
)
