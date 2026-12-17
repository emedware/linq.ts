import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: [
		'src/index.ts',
		'src/cache-entry.ts',
		'src/shared.ts',
		'src/durable-entry.ts',
		'src/cache-auto-entry.ts',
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
