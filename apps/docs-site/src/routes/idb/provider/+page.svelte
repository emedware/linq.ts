<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/idb/provider">IndexedDB</a></li>
		<li>Provider setup</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Provider setup</h1>
<p class="py-4 opacity-80">
	<code>IndexedDbStore</code> is the browser-first provider: the same <code>QuerySource</code> surface as in-memory and Knex, over one IndexedDB object store per root. <code>from(storeName)</code> and <code>store(name)</code> both start table roots — queryable plus native write verbs with no composition step; derived views stay verb-free. Stores and indexes can only be created in <code>onupgradeneeded</code>, so the schema is declared up front on the store — bump <code>version</code> when adding stores or indexes. Transactions live on the store itself: <code>store.transaction({ users }, async ({ users }) => …)</code>.
</p>

<Code snippet={codeHtml['idb-provider']} />

<h2 class="text-2xl font-bold mt-8">Deferred until the terminal</h2>
<p class="py-2 opacity-80 text-sm">
	Every operator clones the op list; no <code>indexedDB.open</code> happens until a terminal (<code>toArray()</code>, <code>first()</code>, <code>count()</code>, aggregates, …). Composing without a terminal opens no transaction. A store name missing from the declared schema fails explicitly at <code>from()</code>/query time, naming the expected <code>stores: &#123; … &#125;</code> entry — and a store missing from the actual database (version not bumped) fails naming the <code>version</code> bump.
</p>

<h2 class="text-2xl font-bold mt-8">Browser runtime, Node polyfill</h2>
<p class="py-2 opacity-80 text-sm">
	The provider references <code>globalThis.indexedDB</code> lazily and ships no polyfill — browsers have it natively. In bare Node the first query or write throws an explicit error naming the missing global; tests register <code>fake-indexeddb</code> (a devDependency of <code>@linq.ts/idb</code>, e.g. <code>import 'fake-indexeddb/auto'</code> in test setup).
</p>

<DocsNav
	next={{ href: '/idb/queries', label: 'Queries & key ranges' }}
	related={[{ href: '/idb/writes', label: 'Writes' }, { href: '/knex/provider', label: 'Knex provider' }]}
/>
