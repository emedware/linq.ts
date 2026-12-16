<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/idb/provider">IndexedDB</a></li>
		<li>Writes</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Writes</h1>
<p class="py-4 opacity-80">
	<code>store(name)</code> roots carry the store handle; views derived from them stay read-only. Writes run in <code>readwrite</code> transactions on the same store — <code>insert</code> / <code>update</code> / <code>delete</code> / <code>deleteFrom</code> / <code>upsert</code> via <code>store.execute</code>, with <code>executeReturning</code> twins — or the native table verbs (<code>users.insert(…)</code>, <code>users.update(…)</code>, …) which delegate to it returning the affected row snapshots instead of a count. KeyPath keys are preserved; <code>mergeFrom</code> across stores rejects explicitly — stage reads per store and write per-store instead.
</p>

<Code snippet={codeHtml['idb-write']} />

<h2 class="text-2xl font-bold mt-8">Transactions</h2>
<p class="py-2 opacity-80 text-sm">
	<code>store.beginTransaction()</code> (or the one-shot <code>store.transaction(targets, callback)</code>) returns a transaction whose <code>query(target)</code> reads through the parent provider and whose <code>execute</code> writes per store — same single-store semantics, same <code>mergeFrom</code> rejection. Transactions settle exactly once: <code>commit()</code> applies, <code>rollback()</code> discards, and any use after settling throws. Targets owned by another provider are rejected before anything mutates.
</p>

<h2 class="text-2xl font-bold mt-8">Runnable browser fixture</h2>
<p class="py-2 opacity-80 text-sm">
	A credential-free inventory app in <code>fixtures/idb-browser</code> dogfoods the provider against native browser storage: it installs <code>@linq.ts/core</code> and <code>@linq.ts/idb</code> from packed tarballs (workspace-excluded, never published), seeds a fixed 8-row dataset with a same-store init marker, and exposes filter/sort/page/group plus insert/update/delete over provider queries and writes. Reloads persist committed changes; delete-all stays empty until the explicit <strong>Reset fixture</strong> action. Run <code>sh fixtures/idb-browser/refresh.sh</code> then <code>npm run test:browser</code> inside the fixture (Chromium via <code>npx playwright install chromium</code>); <code>pnpm test:browser</code> runs both steps from the repo root. Coverage is Chromium-only; the <code>fake-indexeddb</code> unit suite stays for fast breadth.
</p>

<DocsNav
	next={{ href: '/idb/cache', label: 'Cached store & sync' }}
	related={[
		{ href: '/idb/queries', label: 'Queries & key ranges' },
		{ href: '/writes', label: 'Writes' },
		{ href: '/writes/verb-methods', label: 'Verb methods' }
	]}
/>
