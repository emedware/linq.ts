<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/idb/provider">IndexedDB</a></li>
		<li>Queries & key ranges</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Queries & key ranges</h1>
<p class="py-4 opacity-80">
	IndexedDB queries run the same operators as in-memory — <code>where</code> / <code>select</code> / <code>orderBy</code> / <code>skip</code> / <code>take</code> / <code>distinct</code> / <code>join</code> / <code>groupBy</code> / set ops / aggregates / materializers — with identical semantics (<code>stableKey</code> value-equality, <code>InvalidOperationException</code> on empty <code>single</code>/<code>first</code>). The cursor yields candidates; everything else replays through the in-memory pipeline client-side.
</p>

<Code snippet={codeHtml['idb-query']} />

<h2 class="text-2xl font-bold mt-8">Key-range pushdown</h2>
<p class="py-2 opacity-80 text-sm">
	<code>&&amp;</code>-conjunctions of <code>==/&gt;=/&gt;/&lt;= /&lt;</code> on one keyPath or index field lower to <code>IDBKeyRange</code> (<code>only</code> / <code>bound</code> / <code>lowerBound</code> / <code>upperBound</code>) with an index cursor where the field is indexed. The keyPath wins over indexes when both match. <code>||</code>, method calls, and multi-field ranges fall back to a full-store scan plus client filter.
</p>

<Code snippet={codeHtml['idb-keyrange']} />

<p class="text-sm opacity-70 mt-2">A missing index never fails silently: without a keyPath or index match the provider scans the full store rather than throwing or returning partial rows.</p>

<h2 class="text-2xl font-bold mt-8">Partial-object predicates</h2>
<p class="py-2 opacity-80 text-sm">
	<code>where</code>, <code>first / single / last</code> (+ <code>OrDefault</code>), <code>any</code>, <code>all</code>, <code>count</code>, and <code>longCount</code> take the same partial objects as in-memory (see <a class="link" href="/core/filtering">Filtering</a>). Equality on the keyPath or a declared index field keeps key-range optimization; multi-field partials use the best single-field range and check the rest client-side with local value-equality. No database opens during composition. See also <a class="link" href="/idb/provider">Provider setup</a>.
</p>

<Code snippet={codeHtml['core-filter-idb']} />

<h2 class="text-2xl font-bold mt-8">Ordering & paging</h2>
<p class="py-2 opacity-80 text-sm">
	<code>orderBy</code> / <code>thenBy</code> / <code>skip</code> / <code>take</code> apply client-side over the cursor stream — there is no server-side sort. <code>reverse()</code> without a preceding <code>orderBy</code> throws: order explicitly first or materialize with <code>toArray()</code>. Joining by store name is rejected — pass a <code>Queryable</code>, an iterable, or the rows from another store query first.
</p>

<h2 class="text-2xl font-bold mt-8">Streaming</h2>
<p class="py-2 opacity-80 text-sm">
	Queries are <code>AsyncIterable</code>: <code>for await</code> yields rows one-by-one without buffering the full set, and <code>take(n)</code> stops the cursor early instead of draining the store.
</p>

<Code snippet={codeHtml['idb-stream']} />
<DocsNav
	next={{ href: '/idb/writes', label: 'Writes' }}
	related={[{ href: '/idb/provider', label: 'Provider setup' }, { href: '/knex/streaming', label: 'Knex streaming' }]}
/>
