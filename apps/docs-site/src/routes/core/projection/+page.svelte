<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Projection</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Projection</h1>
<p class="py-4 opacity-80">
	<code>select</code> reshapes each row. Combine with <code>distinct</code> (value-equality via <code>stableKey</code>, not reference equality) to drop duplicates — in-memory <code>distinct</code> needs one additive side-effect import, <code>import '@linq.ts/core/mem-set'</code>. Selecting a bare column (<code>select(u =&gt; u.name)</code>) is a scalar projection — on knex it becomes a single <code>value</code> column unwrapped by <code>toArray()</code>, and scalar-only helpers like <code>order()</code> operate on it.
</p>

<Code snippet={codeHtml['core-projection']} />
<DocsNav
	next={{ href: '/core/ordering-paging', label: 'Ordering & paging' }}
	related={[{ href: '/core/filtering', label: 'Filtering' }]}
/>
