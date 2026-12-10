<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/collections">Collections</a></li>
		<li>Imports & bundles</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Imports & bundles</h1>
<p class="py-4 opacity-80">
	Copy only what you read. Base sync queries need no plugin; every optional operator family is one
	additive side-effect import for the whole app. The measured bundle report below names its entry,
	package version, build conditions, and raw/minified/gzip sizes — reproduce it with the documented command.
</p>

<h2 class="text-2xl font-bold mt-6">Base: no plugin</h2>
<div class="mt-2"><Code snippet={codeHtml['imports-base']} /></div>

<h2 class="text-2xl font-bold mt-6">Narrow families</h2>
<div class="mt-2"><Code snippet={codeHtml['imports-narrow']} /></div>

<h2 class="text-2xl font-bold mt-6">Full-memory umbrella</h2>
<div class="mt-2"><Code snippet={codeHtml['imports-full']} /></div>

<h2 class="text-2xl font-bold mt-6">Sync vs sync-read</h2>
<p class="text-sm opacity-70 mt-2"><code>core/sync</code> roots over arrays/sets are writable tables once a write family is imported. <code>core/sync-read</code> is the read-only root — the right choice for compiled <code>lq</code> reads and any code that must never mutate.</p>
<div class="mt-2"><Code snippet={codeHtml['imports-syncread']} /></div>

<h2 class="text-2xl font-bold mt-6">Async in-memory</h2>
<div class="mt-2"><Code snippet={codeHtml['imports-async']} /></div>

<h2 class="text-2xl font-bold mt-6">Runtime vs compiled lq</h2>
<p class="text-sm opacity-70 mt-2"><code>lq</code> is optional sugar in both paths — the runtime tag desugars to the same fluent calls. Compiled builds erase the parser via the build plugin (see the <code>lq-build</code> skill); never enable the runtime unnecessarily for a small collection app.</p>
<div class="mt-2"><Code snippet={codeHtml['imports-lq']} /></div>

<h2 class="text-2xl font-bold mt-6">Measured bundles</h2>
<p class="text-sm opacity-70 mt-2">Fluent base/narrow entries and compiled <code>lq</code> share one report so claims stay comparable. Sizes are application-bundle bytes for the listed entry — not installed package size. Reproduce with <code>pnpm build &amp;&amp; pnpm --filter docs-site bundle:report</code> (workspace dist); min* is a comment/whitespace-stripped approximation, gzip of min*. Compiled rows are referenced from the fixture's rollup + terser numbers. <code>@linq.ts/core 0.1.0</code>, report date per output.</p>
<!-- BUNDLE-REPORT:START -->
<h3 class="text-lg font-bold mt-4">Fluent (this repo dist)</h3>
<table class="table table-sm mt-2">
	<thead><tr><th>Entry</th><th>Raw (B)</th><th>Min* (B)</th><th>Gzip(min) (B)</th><th>Shared chunks</th></tr></thead>
	<tbody>
		<tr><td>fluent-base (sync, no plugin)</td><td>100553</td><td>65743</td><td>15003</td><td>8</td></tr>
		<tr><td>fluent-narrow (sync + mem-order + mem-set)</td><td>106877</td><td>71031</td><td>15874</td><td>8</td></tr>
		<tr><td>fluent-full-memory (sync + mem umbrella)</td><td>102205</td><td>66798</td><td>15174</td><td>9</td></tr>
	</tbody>
</table>
<h3 class="text-lg font-bold mt-4">Compiled lq (referenced, fixtures/lq-sync README 2026-12-10, rollup + terser)</h3>
<table class="table table-sm mt-2">
	<thead><tr><th>Entry</th><th>Min (B)</th><th>Gzip (B)</th></tr></thead>
	<tbody>
		<tr><td>compiled-sync base (filter/project over Set)</td><td>10765</td><td>3632</td></tr>
		<tr><td>compiled-sync ordering</td><td>12153</td><td>4044</td></tr>
		<tr><td>compiled-sync insert-only</td><td>21028</td><td>6543</td></tr>
		<tr><td>compiled-sync full-memory insert</td><td>36298</td><td>9862</td></tr>
	</tbody>
</table>
<p class="text-sm opacity-70 mt-2">Reading the table: application bundle bytes for the listed entry — not installed package size. Distinguishes shipped package dependencies from code retained in an application bundle: the shared chunks column counts inlined dist chunks.</p>
<!-- BUNDLE-REPORT:END -->

<DocsNav
	next={{ href: '/data-stores', label: 'Query and update data stores' }}
	related={[{ href: '/collections/cookbook', label: 'Cookbook' }, { href: '/lq/plugin', label: 'Build plugin' }, { href: '/core/filtering', label: 'Core reference' }]}
/>
