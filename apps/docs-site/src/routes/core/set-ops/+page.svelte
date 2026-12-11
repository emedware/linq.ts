<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Set operations</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Set operations</h1>
<p class="py-4 opacity-80">
	<code>union</code> / <code>intersect</code> / <code>except</code> (plus <code>*By</code> keyed variants), <code>concat</code>, <code>distinct</code>, and <code>sequenceEqual</code> — all by <code>stableKey</code> value-equality. The other side accepts any iterable or query — arrays, <code>Set</code>s, generators, even one-shot generators (consumed once, C# parity, no memoization). <code>union</code> dedups while <code>concat</code> keeps duplicates; <code>sequenceEqual</code> compares pairwise and order-sensitively. <code>*By</code> variants keep the first row per key. There is no custom comparer — case-insensitive matching belongs in the key expression (<code>LOWER(col)</code>, <code>u.email.toLowerCase()</code>), not a JS closure. On knex, the two sides must both be knex queries for a single statement; mixing in-memory rows falls back to a client-side evaluation. In-memory set ops need narrow additive side-effect imports — <code>import '@linq.ts/core/mem-set'</code> for <code>distinct/union/intersect/except (+By)</code>, <code>import '@linq.ts/core/mem-sequence'</code> for <code>concat</code> — which install their family for the whole app; without the right one the call throws naming the exact import before reading anything. The examples below use the sync entry (<code>from '@linq.ts/core/sync'</code>), so terminals return values directly with no <code>await</code>; the async <code>from '@linq.ts/core'</code> entry takes the same operators with <code>await</code> on terminals.
</p>

<Code snippet={codeHtml['core-setops']} title="ts — plain set ops (sync, no await)" />

<h2 class="text-2xl font-bold mt-8">Keyed variants</h2>
<p class="py-2 opacity-80 text-sm">
	<code>distinctBy / unionBy / intersectBy / exceptBy</code> project each row to a key and dedupe by key value — the first row per key wins on every provider. No comparer argument: keep the key a plain column expression on knex, or lowercase (or otherwise normalize) inside the selector for case-insensitive matching.
</p>

<Code snippet={codeHtml['core-setops-by']} title="ts — By variants (sync, no await)" />
<DocsNav
	next={{ href: '/core/aggregations', label: 'Aggregations' }}
	related={[{ href: '/core/joins', label: 'Joins' }]}
/>
