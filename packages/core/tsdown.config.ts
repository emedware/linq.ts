import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: [
		'src/index.ts',
		'src/provide.ts',
		'src/sync.ts',
		'src/sync-read.ts',
		'src/mem-features.ts',
		'src/mem-impl-common.ts',
		'src/mem-all.ts',
		'src/mem-order.ts',
		'src/mem-set.ts',
		'src/mem-group.ts',
		'src/mem-join.ts',
		'src/mem-aggregate.ts',
		'src/mem-sequence.ts',
		'src/mem-insert.ts',
		'src/mem-update.ts',
		'src/mem-delete.ts',
		'src/mem-merge.ts',
		'src/mem-transaction.ts',
		'src/join-across-entry.ts',
		'src/cache-sync.ts',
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
