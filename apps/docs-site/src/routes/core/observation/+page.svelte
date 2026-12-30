<script lang="ts">
	import Code from '#lib/Code.svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Observation</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Observation &amp; view listeners</h1>
<p class="py-4 opacity-80">
	<code>@linq.ts/core/watch</code> is an optional entry for observing an ordinary read query.
	Compose the query first and call <code>watch(query, options)</code> last; creation executes no
	query and creates no database object. Observed handles expose five materializers
		(<code>toArray</code>, <code>toList</code>, <code>toHashSet</code>, <code>toDictionary</code>,
	<code>toLookup</code>), <code>changed()</code>, keyed <code>changes()</code>, exact
	<code>subscribe</code>, cheap <code>subscribeDirty</code>, <code>invalidate()</code>,
	<code>dirty</code>, <code>coverage</code> and <code>dispose()</code>. They intentionally reject
	query composition and writes.
</p>
<p class="pb-4 opacity-80">
	Snapshots are isolated from source and consumer mutations. The default comparison handles acyclic
	plain records, arrays, <code>Date</code> and primitives; unsupported values require explicit
	<code>snapshot</code> and <code>equals</code> options or fail loudly. Materializers share one
	full ordered baseline, so lossy conversions like a set or dictionary still detect order and
	duplicate changes.
</p>

<Code snippet={codeHtml['view-watch']} />

<h2 class="text-2xl font-bold mt-8">Exact delivery and hints</h2>
<p class="py-4 opacity-80">
	Exact subscriptions establish an initial result (even an empty one) and emit only later visible
	differences from their own last delivered snapshot. Signals coalesce per microtask; a signal
	during subscriber work queues one follow-up evaluation. A callback may keep unread values for as
	long as it needs: delivery preserves unread differences instead of silently skipping them.
	Callback errors are isolated and reported through the subscriber error callback.
</p>
<Code snippet={codeHtml['view-subscribe']} />

<h2 class="text-2xl font-bold mt-8">Plain arrays and Sets</h2>
<p class="py-4 opacity-80">
	Memory roots cover <strong>local-writes</strong>: sync/async CRUD, <code>mergeFrom</code>,
	<code>deleteFrom</code> and transaction commits publish after the visible mutation; rollbacks and
	failed writes publish nothing. Aliases share collection identity, and joins/set operands union
	their dependencies. Plain arrays provide local coverage only: raw in-place edits are not
	signalled, so <code>dirty</code> can remain false while <code>changed()</code> detects the
	difference. Call <code>invalidate()</code> from the host after direct edits.
</p>
<Code snippet={codeHtml['view-memory']} />

<h2 class="text-2xl font-bold mt-8">Cached tables and remote events</h2>
<p class="py-4 opacity-80">
	Cached tables track their cache instance and table name. Local writes publish after durable
	persistence; <code>pull</code>, conflict reconciliation/replacement, <code>resetPartition</code>
	and POV switches publish after rows become visible. A host invalidation hint starts the
	auto-sync flow and the exact view updates only when the pull commits a visible change. Cross-tab
	limitations: another tab's write is not signalled directly to this tab's watchers; it arrives
	after this store's own pull/reconciliation or an explicit host/programmatic invalidation.
</p>
<Code snippet={codeHtml['view-cache']} />

<h2 class="text-2xl font-bold mt-8">Coverage and host hooks</h2>
<p class="py-4 opacity-80">
	<code>coverage</code> reports each dependency's available signal sources
	(<code>local-writes</code>, <code>provider-events</code>, <code>host-signals</code> or
	<code>manual</code>) and gaps. Opaque iterables are incomplete with an explicit reason;
	one-shot iterator roots are rejected before enumeration. A host/provider
	<code>subscribeInvalidations(signal)</code> hook returns its teardown, which
	<code>dispose()</code> calls. Forward external commits after they become queryable, and call
	<code>signal</code> after a reconnect gap to force a refresh.
</p>
<Code snippet={codeHtml['view-coverage']} />

<DocsNav
	prev={{ href: '/core/aggregations', label: 'Aggregations' }}
	related={[
		{ href: '/core/set-ops', label: 'Set operations' },
		{ href: '/idb/cache', label: 'Cached store & sync' },
	]}
/>
