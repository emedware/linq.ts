import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: [
		'src/index.ts',
		'src/provide.ts',
		'src/sync.ts',
		'src/mem-cud.ts',
		'src/join-across-entry.ts',
	],
	format: ['esm', 'cjs'],
	dts: true,
	clean: true,
	sourcemap: true,
	outExtensions: (ctx) => ({
		js: ctx.format === 'cjs' ? '.cjs' : '.js',
		dts: ctx.format === 'cjs' ? '.d.cts' : '.d.ts',
	}),
})
