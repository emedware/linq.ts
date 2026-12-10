<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/collections">Collections</a></li>
		<li>Quickstart</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Collection quickstart</h1>
<p class="py-4 opacity-80">
	The smallest complete path: a literal array, a sync root, one filter and one projection.
	No optional plugin, no <code>async</code>, no <code>lq</code>, no store. The terminal returns a plain array immediately.
</p>

<Code snippet={codeHtml['collections-quickstart']} />

<p class="text-sm opacity-70 mt-4">
	Verified executable: <code>examples/collections-quickstart.ts</code> returns
	<code>['Alice', 'Cara']</code> as an array. Optional families (ordering, sets, grouping, joins,
	aggregates, sequences, writes) each need one additive side-effect import — see
	<a class="link" href="/collections/imports">Imports</a>. For the next steps, copy a
	<a class="link" href="/collections/cookbook">recipe</a> or read the
	<a class="link" href="/collections/semantics">semantics</a> guide.
</p>
<DocsNav
	next={{ href: '/collections/cookbook', label: 'Cookbook' }}
	related={[{ href: '/collections', label: 'Collections' }, { href: '/collections/imports', label: 'Imports' }, { href: '/core/filtering', label: 'Core reference' }]}
/>
