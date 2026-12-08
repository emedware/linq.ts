<script lang="ts">
import DocsNav from '#lib/DocsNav.svelte'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Writes</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Writes: tables and transactions</h1>
<p class="py-4 opacity-80">
	Every root is a table: queryable plus native write verbs — <code>insert</code>, <code>update</code>, <code>delete</code>, <code>deleteFrom</code>, <code>upsert</code>, <code>mergeFrom</code> (each with a <code>*Get</code> twin). Memory tables come from <code>mem.from(rows)</code>; SQL tables from <code>store.table(name)</code>; IndexedDB tables from <code>store.store(name)</code>; Sheets tables from <code>store.table(name)</code>. Derived views stay verb-free. Unlike C# LINQ, persistence lives here, not in a separate ORM — see <a class="link" href="/coming-from-linq">Coming from LINQ</a>. Reads never need any of this: if linq is used read-only, skip this section entirely.
</p>
<p class="py-2 opacity-80">
	Two spellings, one model: call the <a class="link" href="/writes/verb-methods">verb methods</a> directly (<code>users.update(…)</code>), or write the equivalent <a class="link" href="/lq/writes">lq verbs</a> (<code>update u in &#36;&#123;users&#125; …</code>) — both build the same deferred write command with the same guards.
</p>

<p class="text-sm opacity-70 mt-4">Create one store per connection in your app's <code>lib/db.ts</code> and share it — every import gets the same tables and transactions.</p>

<p class="text-sm opacity-70 mt-2">Targets belong to their store: a command against a root from another store (or a settled transaction) is rejected before anything mutates. Transactions stage writes — <code>commit()</code> applies them, <code>rollback()</code> discards them — and settle exactly once.</p>
<DocsNav
	next={{ href: '/writes/verb-methods', label: 'Verb methods' }}
	related={[
		{ href: '/lq/writes', label: 'LQ writes' },
		{ href: '/knex/provider', label: 'Provider setup' },
	]}
/>
