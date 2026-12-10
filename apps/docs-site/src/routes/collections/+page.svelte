<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Work with arrays and sets</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Work with arrays and sets</h1>
<p class="py-4 opacity-80">
	Synchronous queries over in-memory rows — no database, no provider, no build plugin. Start
	<a class="link" href="/collections/quickstart">here</a>, copy a
	<a class="link" href="/collections/cookbook">recipe</a>, or check the
	<a class="link" href="/collections/semantics">semantics</a> and
	<a class="link" href="/collections/imports">imports</a> guides. Operator details live under
	<a class="link" href="/core/filtering">Core</a>; <code>lq</code> stays optional everywhere.
</p>

<div class="grid md:grid-cols-2 gap-4 mt-4">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">First query (sync, copyable)</h2>
			<Code snippet={codeHtml['collections-quickstart']} />
			<div class="card-actions justify-end mt-2">
				<a href="/collections/quickstart" class="btn btn-sm btn-primary">Quickstart</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Common recipes</h2>
			<p class="text-sm opacity-70">Deduplicate, join, group, reconcile, flatten, page — each with fixed inputs and expected output.</p>
			<div class="card-actions justify-end mt-2">
				<a href="/collections/cookbook" class="btn btn-sm">Cookbook</a>
				<a href="/collections/semantics" class="btn btn-sm btn-ghost">Semantics</a>
				<a href="/collections/imports" class="btn btn-sm btn-ghost">Imports</a>
			</div>
		</div>
	</div>
</div>
<DocsNav
	next={{ href: '/collections/quickstart', label: 'Collection quickstart' }}
	related={[{ href: '/data-stores', label: 'Query and update data stores' }, { href: '/core/filtering', label: 'Core reference' }, { href: '/collections/cookbook', label: 'Cookbook' }]}
/>
