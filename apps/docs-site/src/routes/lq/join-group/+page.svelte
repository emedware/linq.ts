<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/lq/syntax">LQ DSL</a></li>
		<li>Joins & grouping</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Joins & grouping</h1>
<p class="py-4 opacity-80">
	<code>join</code> pairs sources; <code>into g</code> keeps the group for <code>groupJoin</code> — <code>g</code> is itself a subquery of the matches (possibly empty), composable with <code>count / sum / avg / min / max</code> and <code>entries.where(&hellip;)</code> filters. A <code>join&hellip;into g</code> immediately followed by <code>from v in g.DefaultIfEmpty()</code> is special-cased into a SQL <code>LEFT JOIN</code>: unmatched outers survive with null/default fields on both providers. <code>group</code> with <code>into g</code> continues the query with the group in scope.
</p>

<Code snippet={codeHtml['lq-group']} />
<h2 class="text-2xl font-bold mt-8">Filtering a group continuation</h2>
<p class="py-4 opacity-80">
	After <code>group … into g</code>, <code>where g.count() &gt; 1</code>
	filters groups before the terminal projection. Key-only predicates such as
	<code>where g.key &gt; 1</code> push down before grouping; aggregate predicates,
	including mixed key and aggregate conditions, use the HAVING stage.
	Multiple <code>where</code> clauses compose with the same rules.
	Runtime and compiled queries support both positions on memory and Knex;
	IndexedDB and Sheets filter groups client-side. Aggregate filters do not require
	a preceding <code>select</code>. Group members outside the supported key and
	<code>count / sum / avg / min / max</code> expressions receive a named diagnostic.
	<code>orderby</code> and <code>join</code> after a group continuation remain unsupported.
</p>

<DocsNav
	next={{ href: '/lq/expressions', label: 'Expression language' }}
	related={[{ href: '/core/joins', label: 'Joins' }]}
/>
