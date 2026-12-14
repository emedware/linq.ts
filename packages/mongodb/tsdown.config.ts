import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: ['src/index.ts', 'src/fake.ts'],
	format: ['esm', 'cjs'],
	dts: true,
	clean: true,
	sourcemap: true,
	external: ['mongodb'],
	outExtensions: (ctx) => ({
		js: ctx.format === 'cjs' ? '.cjs' : '.js',
		dts: ctx.format === 'cjs' ? '.d.cts' : '.d.ts',
	}),
})
