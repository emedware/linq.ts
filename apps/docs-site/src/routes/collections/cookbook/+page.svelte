<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/collections">Collections</a></li>
		<li>Cookbook</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Collection cookbook</h1>
<p class="py-4 opacity-80">
	Copyable recipes with fixed inputs, minimal required imports, and stated outputs. Each one runs
	in an isolated process against <code>examples/recipe-*.ts</code> — drift between this page and the
	examples fails <code>check:docs</code>. Recipes labeled <strong>MUTATES</strong> patch live data;
	everything else is read-only.
</p>

<h2 class="text-2xl font-bold mt-6">Deduplicate by key</h2>
<p class="text-sm opacity-70 mt-2">First row per key wins. Needs <code>mem-set</code>.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-dedup']} /></div>
<h3 class="text-lg font-bold mt-4">Native equivalent</h3>
<p class="text-sm opacity-70 mt-1">Same first-per-key rule with a <code>Set</code> of keys — key semantics match, including the <code>undefined</code> key.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-dedup-native']} /></div>

<h2 class="text-2xl font-bold mt-8">Join two arrays</h2>
<p class="text-sm opacity-70 mt-2">Inner join over key selectors. Needs <code>mem-join</code>.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-join']} /></div>

<h2 class="text-2xl font-bold mt-8">Group and aggregate</h2>
<p class="text-sm opacity-70 mt-2">Group rows, then count and average each group. Needs <code>mem-group</code> + <code>mem-aggregate</code>.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-group']} /></div>

<h2 class="text-2xl font-bold mt-8">Reconcile records (MUTATES)</h2>
<p class="text-sm opacity-70 mt-2">Merge source rows into a live table: matched rows patch, unmatched source rows insert, unmatched targets stay. Needs <code>mem-merge</code>.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-reconcile']} /></div>

<h2 class="text-2xl font-bold mt-8">Flatten nested data</h2>
<p class="text-sm opacity-70 mt-2">One row per nested element. Needs <code>mem-sequence</code>.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-flatten']} /></div>
<h3 class="text-lg font-bold mt-4">Native equivalent</h3>
<div class="mt-2"><Code snippet={codeHtml['recipe-flatten-native']} /></div>

<h2 class="text-2xl font-bold mt-8">Deterministic paging</h2>
<p class="text-sm opacity-70 mt-2">Order first — paging without <code>orderBy</code> is nondeterministic. Needs <code>mem-order</code>.</p>
<div class="mt-2"><Code snippet={codeHtml['recipe-paging']} /></div>

<DocsNav
	next={{ href: '/collections/semantics', label: 'Semantics' }}
	related={[{ href: '/collections/quickstart', label: 'Quickstart' }, { href: '/collections/imports', label: 'Imports' }, { href: '/core/joins', label: 'Joins reference' }]}
/>
