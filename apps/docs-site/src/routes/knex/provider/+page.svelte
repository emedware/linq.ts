<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/knex/provider">Knex SQL</a></li>
		<li>Provider setup</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Provider setup</h1>
<p class="py-4 opacity-80">
	<code>KnexStore</code> wraps a knex instance. <code>from(table)</code> and <code>table(name)</code> both start table roots — queryable plus native write verbs (<code>insert/update/delete/…</code>) with no composition step; derived views stay verb-free. <code>range / repeat / empty</code> compile to recursive CTEs, so generated sequences never round-trip through JS. Transactions live on the store itself: <code>store.transaction({ users, audit }, async ({ users, audit }) => …)</code>. Create one store per connection in your <code>lib/db.ts</code> so every import shares it.
</p>

<Code snippet={codeHtml['knex-provider']} />
<DocsNav
	next={{ href: '/knex/sql-lowering', label: 'SQL lowering' }}
	related={[{ href: '/cud-engines', label: 'CUD engines' }]}
/>
