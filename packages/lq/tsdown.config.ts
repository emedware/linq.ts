import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: [
		'src/index.ts',
		'src/plugin.ts',
		'src/grammars.ts',
		'src/emit.ts',
		'src/emit-sync.ts',
		'src/emit-read.ts',
		'src/emit-read-sync.ts',
		'src/sync-types.ts',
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
