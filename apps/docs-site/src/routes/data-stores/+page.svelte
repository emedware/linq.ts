<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Query and update data stores</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Query and update data stores</h1>
<p class="py-4 opacity-80">
	Queries that run where the rows live — SQL via Knex, IndexedDB in the browser — with explicit
	binding, inspection before execution, and transaction boundaries. Start with the
	<a class="link" href="/data-stores/quickstart">local SQLite walkthrough</a>, then read
	<a class="link" href="/data-stores/execution">execution boundaries</a> before assuming any
	expression pushes down. Availability is stated honestly: providers ship as local tarballs from
	this repo today, not from the npm registry.
</p>

<div class="grid md:grid-cols-2 gap-4 mt-4">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Local quickstart (Knex + SQLite)</h2>
			<p class="text-sm opacity-70">Bind, inspect the plan, commit and roll back — deterministic and self-cleaning.</p>
			<div class="card-actions justify-end mt-2">
				<a href="/data-stores/quickstart" class="btn btn-sm btn-primary">Quickstart</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Execution boundaries</h2>
			<p class="text-sm opacity-70">Translation vs client work, streaming, transactions, and what the library does not do (no entity tracking, no automatic relationship loading).</p>
			<div class="card-actions justify-end mt-2">
				<a href="/data-stores/execution" class="btn btn-sm">Execution</a>
				<a href="/knex/provider" class="btn btn-sm btn-ghost">Knex reference</a>
			</div>
		</div>
	</div>
</div>
<DocsNav
	next={{ href: '/data-stores/quickstart', label: 'Data-store quickstart' }}
	related={[{ href: '/collections', label: 'Work with arrays and sets' }, { href: '/knex/provider', label: 'Knex reference' }, { href: '/idb/provider', label: 'IndexedDB reference' }]}
/>
