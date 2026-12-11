<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/knex/provider">Knex SQL</a></li>
		<li>SQL lowering</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">SQL lowering</h1>
<p class="py-4 opacity-80">
	Every operator clones the builder; only terminals (<code>toArray()</code>, <code>first()</code>, <code>count()</code>, &hellip;) execute — including <code>sequenceEqual</code>, which probes with <code>COUNT</code> first and skips the row fetch on a length mismatch. <code>toQueryPlan()</code> returns a one-element array today because every query lowers to a single statement. <code>toSQL()</code> / <code>toQueryPlan()</code> inspect the single parameterized statement without running it (<code>executedQueries</code> stays empty).
</p>

<Code snippet={codeHtml['knex-sql']} />

<h2 class="text-2xl font-bold mt-8">Partial-object predicates</h2>
<p class="py-2 opacity-80 text-sm">
	<code>where</code>, <code>first / single / last</code> (+ <code>OrDefault</code>), <code>any</code>, <code>all</code>, <code>count</code>, and <code>longCount</code> also take partial objects, compiled to bound equality conditions with the same snapshot semantics as in-memory (see <a class="link" href="/core/filtering">Filtering</a>). Collation follows the column/database; structured values reject at composition; <code>all()</code> treats <code>NULL</code> as a counterexample. Client-evaluated fallbacks (post-set-op rows) reuse the same matcher.
</p>

<Code snippet={codeHtml['core-filter-sql']} />
<h2 class="text-2xl font-bold mt-8">Collection membership</h2>
<p>Inline membership such as <code>where(u =&gt; [25, 30].includes(u.age))</code> translates directly to a parameterized <code>IN</code> list without <code>.bind()</code>.</p>
<p class="py-2 opacity-80 text-sm">
	Bound arrays (<code>ids.includes(value)</code>) and Sets (<code>ids.has(value)</code>) compile to one parameterized statement: non-null values lower to a bound value-list <code>IN</code> (each element a <code>?</code> binding — strings with SQL punctuation travel as bindings, never interpolation), null adds an explicit <code>IS NULL</code> branch, null-only lists emit <code>IS NULL</code>, and empty lists emit constant false (<code>1 = 0</code>, no invalid empty <code>IN</code>). All forms are total booleans (never SQL unknown), so <code>!</code> negation and projected flags (marker <code>CASE</code> decoding to booleans) complement membership exactly, matching memory. Scoped columns (joins) and nested scalar expressions preserve their bindings each time the expression repeats. Very large lists exceed driver parameter caps — the driver error propagates (no silent batching); split the list or materialize first.
</p>

<Code snippet={codeHtml['knex-membership']} />
<h2 class="text-2xl font-bold mt-8">Filtering groups with HAVING</h2>
<p class="py-2 opacity-80 text-sm">
	<code>groupBy(keySelector, resultSelector, having)</code> accepts an optional
	<code>(key, entries) =&gt; boolean</code> predicate. For example,
	<code>(key, entries) =&gt; entries.count() &gt; 1</code> keeps groups with multiple members.
	The predicate can combine the key with <code>count / sum / avg / min / max</code>,
	including filtered aggregates. Knex emits <code>GROUP BY … HAVING …</code> in one
	parameterized statement, reusing the aggregate expressions rather than requiring projected aliases.
	Memory, sync, IndexedDB, and Sheets evaluate the same filter over groups before projection.
	A regular <code>where()</code> after grouping still addresses the projected row;
	use the third argument for SQL HAVING semantics.
</p>

<DocsNav
	next={{ href: '/knex/streaming', label: 'Streaming' }}
	related={[{ href: '/core/joins', label: 'Joins' }, { href: '/core/filtering', label: 'Filtering' }]}
/>
