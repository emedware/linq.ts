<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/idb/provider">IndexedDB</a></li>
		<li>Cached store &amp; sync</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Browser cached store &amp; sync</h1>
<p class="py-4 opacity-80">
	<code>@linq.ts/idb/cache</code> keeps complete tables durably in IndexedDB, partitioned by store and UI-selected POV, and journals coalesced pending writes. Ordinary verbs and <code>lq</code> writes run locally first (generated keys get negative temporary IDs); <code>pull()</code>, <code>push()</code>, and <code>sync()</code> are explicit. A conflicting pull keeps the candidate cursor and remote values in RAM only — the durable cursor advances only after <code>resolve()</code> accepts remote, keeps local, or supplies replacement values.
</p>

<Code snippet={codeHtml['cache-sync']} />

<h2 class="text-2xl font-bold mt-8">Server tracking (<code>@linq.ts/knex/cache-server</code>)</h2>
<p class="py-2 opacity-80 text-sm">
	<code>setupCacheTracking(knex, descriptor)</code> is idempotent: it validates stable primary keys (composite supported), discovers or accepts declared foreign keys, bootstraps existing rows, and installs insert/update/delete triggers writing companion metadata under a per-store transactional clock — so raw SQL from any client is tracked in its own transaction. <code>KnexCacheServer</code> serves opaque-cursor pulls (bootstrap, incremental, paginated) and whole-batch conditional pushes with desired-state no-ops, <code>creationRequestId</code> retry recognition, and FK-ordered temp-ID remapping. <code>maintain(...)</code> is called by your scheduler: it reclaims tombstones/receipts and expires older cursors, which then require a full re-download (pending edits survive for reconciliation). Hosts own authentication and routing: pass <code>authGeneration</code> so cursors are scoped to the authorized namespace, and mount <code>createCacheHttpHandlers(server)</code> (framework-neutral, from <code>@linq.ts/core/cache-http-server</code> / <code>@linq.ts/knex/cache-server</code>) on the server or the injected <code>createFetchCacheTransport(url)</code> from <code>@linq.ts/core/cache-http</code> on the client — browser bundles never import the Knex/driver graph. <code>@linq.ts/knex/cache</code> remains a deprecated server-only alias of <code>cache-server</code>.
</p>

<h2 class="text-2xl font-bold mt-8">Notes</h2>
<p class="py-2 opacity-80 text-sm">
	The POV is a UI selection only; server authentication supplies authority, and <code>localStorage</code> may remember the selected POV as a preference — IndexedDB is the source of truth. Automatic sync-on-reconnect is a follow-up module; MongoDB and other adapters can implement the same <code>CacheSyncTransport</code> contract later. The per-store tracking lock serializes tracked writes, an intentionally simple initial correctness model.
</p>

<DocsNav
	next={{ href: '/writes', label: 'Writes' }}
	related={[{ href: '/idb/writes', label: 'Writes' }, { href: '/idb/provider', label: 'Provider setup' }]}
/>
