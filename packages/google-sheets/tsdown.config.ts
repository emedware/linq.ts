import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: [
		'src/index.ts',
		'src/auth-browser.ts',
		'src/coordination.ts',
		'src/coordinated-provider.ts',
		'src/coordination-server.ts',
		'src/cache.ts',
		'src/cache-server-entry.ts',
		'src/scheduling-entry.ts',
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
