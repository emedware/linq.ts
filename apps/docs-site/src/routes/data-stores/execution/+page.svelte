<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/data-stores">Data stores</a></li>
		<li>Execution boundaries</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Execution boundaries</h1>
<p class="py-4 opacity-80">
	Every provider translates what it can and does the rest client-side — or rejects what it cannot
	do at all. Nothing here implies write-once-anywhere portability: check the provider reference
	before assuming an expression pushes down.
</p>

<h2 class="text-2xl font-bold mt-6">Translation vs client work</h2>
<p class="text-sm opacity-70 mt-2">
	Knex lowers column comparisons to parameterized SQL (<code>?</code> bindings, <code>NULL</code> as
	<code>IS NULL</code>). Method calls and non-column shapes reject explicitly at composition —
	never partial rows. IndexedDB lowers keyPath/index equality and ranges to
	<code>IDBKeyRange</code>; everything else filters client-side with local value equality.
	Google Sheets fetches fresh snapshots and evaluates locally. Verified against the provider
	suites (<code>packages/knex/tests</code>) and the inspection example below.
</p>

<h2 class="text-2xl font-bold mt-6">Inspect before executing</h2>
<p class="text-sm opacity-70 mt-2">Composing runs zero statements — <code>toSQL()</code> / <code>toQueryPlan()</code> show the plan without executing it. The quickstart asserts a one-statement plan; the knex diagnostics guide covers <code>executedQueries</code> budgets.</p>
<div class="mt-2"><Code snippet={codeHtml['datastore-inspect']} /></div>

<h2 class="text-2xl font-bold mt-6">Unsupported expressions</h2>
<div class="mt-2"><Code snippet={codeHtml['datastore-unsupported']} /></div>

<h2 class="text-2xl font-bold mt-6">Streaming</h2>
<p class="text-sm opacity-70 mt-2">Terminals buffer; <code>for await</code> streams row-by-row (a real cursor on Knex and IndexedDB). <code>take(n)</code> stops the cursor early when nothing forces a full scan. See <a class="link" href="/knex/streaming">Streaming</a>.</p>

<h2 class="text-2xl font-bold mt-6">Transactions</h2>
<p class="text-sm opacity-70 mt-2">Knex: <code>beginTransaction()</code> stages writes on one connection — <code>commit()</code> applies, <code>rollback()</code> discards, and settled transactions reject. Memory: <code>MemStore</code> stages named roots the same way. IndexedDB exposes scoped reads via <code>query(target)</code>. The quickstart commits one insert and rolls back another.</p>

<h2 class="text-2xl font-bold mt-6">What the library does not do</h2>
<ul class="list-disc list-inside text-sm opacity-80 space-y-1 mt-2">
	<li>No entity tracking — rows are snapshots; re-query to observe changes.</li>
	<li>No automatic relationship loading — joins are explicit (<code>join</code> / <code>groupJoin</code>), never lazy navigation.</li>
	<li>No cross-provider magic — cross-connection joins need the explicit <code>join-across</code> opt-in with a transfer policy.</li>
</ul>

<h2 class="text-2xl font-bold mt-6">Availability</h2>
<p class="text-sm opacity-70 mt-2"><code>@linq.ts/knex</code> and <code>@linq.ts/idb</code> are private workspace packages: install them from local tarballs built from this repo, never from the npm registry. Only <code>@linq.ts/core</code> and <code>@linq.ts/lq</code> publish. See <a class="link" href="/install">Installation</a>.</p>

<DocsNav
	next={{ href: '/knex/provider', label: 'Knex reference' }}
	related={[{ href: '/data-stores/quickstart', label: 'Quickstart' }, { href: '/knex/sql-lowering', label: 'SQL lowering' }, { href: '/writes', label: 'Writes' }]}
/>
