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
	<code>union</code> / <code>intersect</code> / <code>except</code> (plus <code>*By</code> keyed variants), <code>concat</code>, <code>distinct</code>, and <code>sequenceEqual</code> — all by <code>stableKey</code> value-equality. The other side accepts any iterable or query — arrays, <code>Set</code>s, generators, even one-shot generators (consumed once, C# parity, no memoization). <code>union</code> dedups while <code>concat</code> keeps duplicates; <code>sequenceEqual</code> compares pairwise and order-sensitively. <code>*By</code> variants keep the first row per key. There is no custom comparer — case-insensitive matching belongs in the key expression (<code>LOWER(col)</code>), not a JS closure. On knex, the two sides must both be knex queries for a single statement; mixing in-memory rows falls back to a client-side evaluation. In-memory set ops need one additive side-effect import — <code>import '@linq.ts/core/mem-set'</code> (<code>concat</code> lives in <code>mem-sequence</code>) — which installs the family for the whole app; without it the call throws naming the exact import before reading anything.
</p>

<Code snippet={codeHtml['core-setops']} />
<DocsNav
	next={{ href: '/core/aggregations', label: 'Aggregations' }}
	related={[{ href: '/core/joins', label: 'Joins' }]}
/>
