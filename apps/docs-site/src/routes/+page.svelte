<script lang="ts">
	import Code from '#lib/Code.svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="hero bg-base-200 rounded-box">
	<div class="hero-content text-center py-16">
		<div class="max-w-2xl">
			<img src="/favicon.svg" width="96" height="96" alt="LinQ.ts logo" class="mx-auto mb-4" />
			<div class="badge badge-primary mb-4">Composable queries over collections and data stores</div>
			<h1 class="text-5xl font-bold">linq.ts</h1>
			<p class="py-6 text-lg opacity-80">
				Two starting paths, one composable API. Work with arrays and Sets synchronously with
				<code>@linq.ts/core/sync</code>, or query and update data stores (SQL, IndexedDB)
				with explicit binding and inspection. Sugared <code>lq</code> comprehensions compile
				to the same fluent calls — optional in both paths.
			</p>
			<div class="flex gap-2 justify-center flex-wrap">
				<a href="/collections" class="btn btn-primary">Work with arrays and sets</a>
				<a href="/data-stores" class="btn btn-primary btn-outline">Query and update data stores</a>
			</div>
			<div class="flex gap-2 justify-center flex-wrap mt-2">
				<a href="/install" class="btn btn-ghost btn-sm">Installation</a>
				<a href="/quickstart" class="btn btn-ghost btn-sm">Combined quickstart</a>
				<a href="/core/filtering" class="btn btn-ghost btn-sm">Shared operator reference</a>
			</div>
		</div>
	</div>
</div>

<div class="grid md:grid-cols-3 gap-4 mt-8">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">In-memory</h2>
			<p class="opacity-70 text-sm">
				Deferred pipelines over <code>from</code> roots — value-equality set ops, sync + async terminals.
			</p>
			<div class="card-actions justify-end">
				<a href="/core/filtering" class="btn btn-sm">Core</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">SQL via Knex</h2>
			<p class="opacity-70 text-sm">
				One statement per terminal, <code>toSQL()</code> inspection, cursor streaming, statement budgets.
			</p>
			<div class="card-actions justify-end">
				<a href="/knex/provider" class="btn btn-sm">Knex</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">IndexedDB</h2>
			<p class="opacity-70 text-sm">
				Browser-first provider — IDBKeyRange pushdown, cursor streaming, readwrite writes.
			</p>
			<div class="card-actions justify-end">
				<a href="/idb/provider" class="btn btn-sm">IndexedDB</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">LQ comprehension</h2>
			<p class="opacity-70 text-sm">
				Sugared comprehension syntax, compiled to the same fluent calls — no second execution path.
				The <a class="link" href="/editors/vscode">VS Code extension</a> adds highlighting,
				member completion, type hover, and diagnostics.
			</p>
			<div class="card-actions justify-end">
				<a href="/playground" class="btn btn-sm">LQ</a>
			</div>
		</div>
	</div>
</div>

<div class="mt-8">
	<h2 class="font-bold mb-2">For your app</h2>
	<Code snippet={codeHtml['home-install']} />
</div>

<div class="mt-8">
	<h2 class="font-bold mb-2">To hack on linq.ts itself</h2>
	<Code snippet={codeHtml['home-dev']} />
</div>
<DocsNav
	next={{ href: '/install', label: 'Installation' }}
	related={[{ href: '/quickstart', label: 'Quickstart' }]}
/>
