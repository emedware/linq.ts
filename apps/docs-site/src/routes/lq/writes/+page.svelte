<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/lq/syntax">LQ DSL</a></li>
		<li>Writes</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">LQ writes</h1>
<p class="py-4 opacity-80">
	Operation-first CUD through the same lazy tag: <code>update u in &#36;&#123;target&#125; where … select &#123; patch &#125;</code>,
	<code>delete u in &#36;&#123;target&#125; where …</code>, and <code>insert in &#36;&#123;target&#125; select &#123; record &#125;</code>
	(or source-driven <code>insert in &#36;&#123;target&#125; from s in &#36;&#123;source&#125; where … select &#123; record &#125;</code>).
	These compile to the same deferred commands as the <a class="link" href="/writes/verb-methods">verb methods</a> (same guards, same result modes) — this page covers only the syntax and dispatch; the verb page is the reference for guards and snapshots.
	Targets are table roots (<code>mem.from(…)</code>, <code>store.table(…)</code>, <code>store.store(…)</code>) — every root is a table with native verbs;
	transaction-bound roots dispatch through the live transaction. Every write builds a deferred
	<code>WriteOnlyQueryable</code>: <code>count()</code>/<code>await</code> share one count-mode execution,
	<code>toArray()</code> selects rows mode (full snapshots where the provider supports returning),
	and the outcome (or failure) is retained for later consumers on the same instance.
	All other query methods reject without executing, and write-only queryables never feed another query.
</p>

<h2 class="text-2xl font-bold mt-6">Syntax and dispatch</h2>
<Code snippet={codeHtml['lq-writes-syntax']} />

<h2 class="text-2xl font-bold mt-6">Table-to-table updates and deletes</h2>
<p class="py-4 opacity-80">
	Source-driven <code>update</code>/<code>delete</code> move data from one table to another:
	matched rows AND patch values come from a selection over another table. The join
	keys ride the head (<code>on u.id equals s.id</code>); the pair <code>where</code>
	folds into the join match so each provider executes one command
	(<code>mergeFrom</code> for update, <code>deleteFrom</code> for delete).
	Construction stays deferred: target, source, and value placeholders evaluate once,
	the source reads once per execution, and a projection/match failure leaves the
	target untouched. Predicate-free forms still require <code>allowFullTable</code> —
	the bare join never implies it.
</p>
<Code snippet={codeHtml['lq-source-update']} />
<Code snippet={codeHtml['lq-source-delete']} />

<h2 class="text-2xl font-bold mt-6">Results and result modes</h2>
<p class="py-4 opacity-80">
	<code>count()</code> reports affected records; <code>toArray()</code> reports full post-images
	(insert/update) or pre-images (delete) where returning is available. <code>await cmd</code> is count.
	Ordinary read queries stay non-thenable — awaiting one returns the query object and runs nothing.
</p>
<Code snippet={codeHtml['lq-writes-results']} />

<h2 class="text-2xl font-bold mt-6">Options and source exclusion</h2>
<p class="py-4 opacity-80">
	<code>writeOptions(cmd, {'{'} expected, allowFullTable, extra {'}'})</code> configures the pending command
	synchronously — predicate-free <code>update</code>/<code>delete</code> still require explicit
	<code>allowFullTable</code>, and a predicate never implies it. Configuring after execution starts
	rejects — configure the pending source before the first <code>count()</code>/<code>toArray()</code>/<code>await</code>.
	Failures are retained; construct a new command for another intentional run
	(each instance executes at most once — a failed instance never retries).
</p>
<Code snippet={codeHtml['lq-writes-options']} />

<h2 class="text-2xl font-bold mt-6">Result-mode errors and retry</h2>
<p class="py-4 opacity-80">
	The first terminal selects the mode: <code>count()</code> (or <code>await</code>, which assimilates
	as count) captures no row snapshots — a later <code>toArray()</code> on the same instance rejects
	with a result-mode error instead of re-executing or fetching rows.
	<code>toArray()</code> first caches snapshots, so a later <code>count()</code> serves the cached
	length. Thenables assimilate: <code>Promise.resolve(cmd)</code>, <code>async</code> returns, and
	<code>Promise.all</code> all share the single count-mode execution.
</p>
<DocsNav
	next={{ href: '/lq/plugin', label: 'Build plugin' }}
	related={[
		{ href: '/writes/verb-methods', label: 'Verb methods' },
		{ href: '/lq/syntax', label: 'LQ syntax' },
		{ href: '/lq/join-group', label: 'Joins & grouping' },
		{ href: '/editors/ts-plugin', label: 'TS Server plugin' },
	]}
/>
