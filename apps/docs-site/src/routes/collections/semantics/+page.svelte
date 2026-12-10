<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/collections">Collections</a></li>
		<li>Semantics</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Collection semantics</h1>
<p class="py-4 opacity-80">
	How in-memory queries behave. These are ordinary JavaScript collection semantics plus library
	choices (laziness, value equality) — the data-store guides explain where stores differ. All
	examples below execute with the documented outcomes (<code>examples/semantics.ts</code>).
</p>

<h2 class="text-2xl font-bold mt-6">Laziness</h2>
<p class="text-sm opacity-70 mt-2">Composing builds a pipeline; nothing runs until a terminal (<code>toArray</code>, <code>count</code>, <code>first</code>, …). Shared with all providers — see <a class="link" href="/core/filtering">Filtering</a> and <a class="link" href="/data-stores/execution">execution boundaries</a>.</p>
<div class="mt-2"><Code snippet={codeHtml['semantics-laziness']} /></div>

<h2 class="text-2xl font-bold mt-6">Repeated enumeration</h2>
<p class="text-sm opacity-70 mt-2">Array and <code>Set</code> roots re-read their live backing on every terminal. Mutating the array between terminals changes the next result — queries observe, never snapshot.</p>

<h2 class="text-2xl font-bold mt-6">One-shot generators</h2>
<p class="text-sm opacity-70 mt-2">A generator root streams once (C# parity, no memoization). Enumerate it and it is consumed — materialize with <code>toArray()</code> or recreate the source to repeat.</p>
<div class="mt-2"><Code snippet={codeHtml['semantics-generator']} /></div>

<h2 class="text-2xl font-bold mt-6">Value vs reference equality</h2>
<p class="text-sm opacity-70 mt-2">Set operations compare by value (<code>stableKey</code>, sorted-key JSON), not reference. A native <code>Set</code> keeps reference-distinct rows; <code>distinct</code> collapses equal shapes. Never imply native <code>Set</code> object identity equals library value equality.</p>
<div class="mt-2"><Code snippet={codeHtml['semantics-equality']} /></div>

<h2 class="text-2xl font-bold mt-6">Ordering</h2>
<p class="text-sm opacity-70 mt-2">No implicit order: <code>orderBy</code> decides, <code>skip/take</code> slice the ordered window. Paging without ordering is nondeterministic — the <a class="link" href="/collections/cookbook">cookbook paging recipe</a> shows the required shape. See <a class="link" href="/core/ordering-paging">Ordering &amp; paging</a>.</p>

<h2 class="text-2xl font-bold mt-6">Sync vs async terminals</h2>
<p class="text-sm opacity-70 mt-2"><code>@linq.ts/core/sync</code> terminals return plain values — no promise, no <code>await</code>. <code>@linq.ts/core</code> async roots return promises with identical operators. <code>for await</code> streams row-by-row (a cursor on remote providers). See <a class="link" href="/collections/imports">Imports</a> for which entry to pick.</p>

<h2 class="text-2xl font-bold mt-6">Mutation boundaries</h2>
<p class="text-sm opacity-70 mt-2">Reads never mutate. Writes are explicit verbs (<code>insert/update/delete/mergeFrom</code> + transactions) covered by <a class="link" href="/writes">Writes</a> — cookbook recipes that mutate are labeled <strong>MUTATES</strong> and import a write family (<code>mem-insert</code>, <code>mem-merge</code>, …).</p>

<DocsNav
	next={{ href: '/collections/imports', label: 'Imports' }}
	related={[{ href: '/collections/cookbook', label: 'Cookbook' }, { href: '/core/filtering', label: 'Core reference' }, { href: '/data-stores/execution', label: 'Data-store execution' }]}
/>
