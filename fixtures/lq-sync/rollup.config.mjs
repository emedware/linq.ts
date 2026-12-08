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
		output: { file: 'dist/bundle.js', format: 'es', sourcemap: true },
		plugins: [compile, ts(), resolve()],
	},
	{
		input: 'src/main.ts',
		output: { file: 'dist/bundle.min.js', format: 'es', sourcemap: true },
		plugins: [compile, ts(), resolve(), terser()],
	},
])
