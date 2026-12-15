<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Filtering</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Filtering</h1>
<p class="py-4 opacity-80">
	<code>where</code> narrows rows; the <code>first/single/last/elementAt</code> family picks elements, with <code>*OrDefault</code> variants that return <code>dft ?? null</code> instead of throwing. New to the lambda-or-object choice? See <a class="link" href="/coming-from-linq">Coming from LINQ</a>. The throwing family raises <code>InvalidOperationException</code> naming the operator — <code>Sequence contains no elements (first)</code>, <code>Sequence contains more than one element (single)</code>, <code>Index N is out of range (elementAt)</code>. <code>single*</code> rethrows on more-than-one even in its <code>OrDefault</code> form.
</p>

<Code snippet={codeHtml['core-filter']} />

<h2 class="text-2xl font-bold mt-8">Partial-object predicates</h2>
<p class="py-2 opacity-80 text-sm">
	Every unary predicate — <code>where</code>, <code>first / firstOrDefault</code>, <code>single / singleOrDefault</code>, <code>last / lastOrDefault</code>, <code>any</code>, <code>all</code>, <code>count</code>, <code>longCount</code> — takes a callback <em>or</em> a partial object, on all three providers. Object fields AND-match their own enumerable string fields: <code>undefined</code> values are omitted, <code>null</code> matches only <code>null</code>, everything else compares by value-equality. <code>&#123;&#125;</code> (or an undefined-only object) matches every row. Field names are literal top-level keys — including names containing dots. The object is snapshotted at composition time, so mutating it later cannot change a deferred query. In the <code>*OrDefault(predicate, fallback)</code> position the object is the filter and the fallback stays in the second argument; <code>null</code> in the predicate position keeps the existing unfiltered default behavior.
</p>

<Code snippet={codeHtml['core-filter-partial']} />

<h2 class="text-2xl font-bold mt-8">Sequence helpers (both flavors)</h2>
<p class="py-2 opacity-80 text-sm">
	Shared sequence operators (<code>skipWhile</code>, <code>takeWhile</code>, <code>reverse</code>, <code>append</code>, <code>prepend</code>, <code>skipLast</code>, <code>takeLast</code>, <code>chunk</code>, <code>zip</code>) preserve the query flavor — sync terminals stay plain, async (including writable memory roots) return promises. They run over iteration order (Set insertion order; duplicates kept, sources unmutated) and nine need the <code>mem-sequence</code> plugin (<code>selectMany</code> is base). <code>skipWhile</code>/<code>takeWhile</code> take the same partial form with prefix semantics. Remote providers reject unsupported sequence ops explicitly — materialize with <code>toArray()</code> first, then query locally.
</p>

<Code snippet={codeHtml['core-filter-sync']} />

<h2 class="text-2xl font-bold mt-8">Knex: parameterized SQL, zero I/O at composition</h2>
<p class="py-2 opacity-80 text-sm">
	The same calls compile to bound equality conditions (<code>null</code> becomes <code>IS NULL</code>). Composing — including <code>toSQL()</code> / <code>toQueryPlan()</code> — executes nothing. Structured values (objects, arrays) reject explicitly at composition: SQL cannot compare them reliably. <code>all()</code> treats <code>NULL</code> as a counterexample, matching local evaluation. See <a class="link" href="/knex/sql-lowering">SQL lowering</a> and <a class="link" href="/knex/provider">Knex provider</a>.
</p>

<Code snippet={codeHtml['core-filter-sql']} />

<h2 class="text-2xl font-bold mt-8">Explicit <code>bind</code> for closure values</h2>
<p class="py-2 opacity-80 text-sm">
	Hand-written lambdas can close over outer variables the same way: <code>from(rows).bind({`{ k }`}).where((e) =&gt; e.stuff &gt; k)</code>. <code>bind</code> maps names to snapshotted values — scalars (<code>number | string | boolean | null | undefined</code>) plus scalar arrays and Sets (<code>readonly (number | string | boolean | null)[]</code>, <code>ReadonlySet</code>) holding one non-null element type — evaluated at the call site. Mutating the outer variable later changes nothing on any provider; mutating a bound array (or Set) after bind is likewise invisible to composed queries, and rebinding a descendant chain keeps its own snapshot. Collections reject sparse arrays, <code>undefined</code> elements, non-finite numbers, nested values, and mixed types at bind with a diagnostic naming the binding. Bind first, before the operator that mentions the names: an unbound free identifier fails at parse time naming the missing key. Lambda parameters shadow bind keys; bind keys colliding with a range/<code>let</code> name (or a <code>__</code>-sentinel, except the compiler's own <code>__vN</code>) throw. On knex/IDB/sheets a bound identifier lowers to a <code>?</code> parameter like an inlined literal; on mem/sync the run closure is frozen at composition, so rows match knex exactly.
</p>
<Code snippet={codeHtml['core-filter-bind']} />

<h2 class="text-2xl font-bold mt-8">Collection membership (<code>includes</code> / <code>has</code>)</h2>
<p class="py-2 opacity-80 text-sm">
	Inline arrays filter directly: <code>where(u =&gt; [1, 2, 3].includes(u.id))</code> needs no <code>bind</code>. Bound arrays use <code>ids.includes(value)</code>; bound Sets use <code>ids.has(value)</code>. Each takes exactly one scalar-expression argument and returns a boolean in predicates and projections on memory, sync, Knex, IndexedDB, and Sheets. Duplicates never duplicate rows. Null matches only an explicit null element; empty membership is false; negation complements membership, including null rows. Inline arrays must contain scalar constants or bound scalar values; holes, spreads, nested collections, row-dependent elements, and wrong arities reject. Knex uses one parameterized statement with value-list <code>IN</code> and explicit null branches.
</p>
<Code snippet={codeHtml['core-filter-membership']} />

<h2 class="text-2xl font-bold mt-8">IndexedDB: index plans plus residual filtering</h2>

<p class="py-2 opacity-80 text-sm">
	The same calls run in the browser: equality on the keyPath (or a declared index field) lowers to <code>IDBKeyRange</code>, everything else filters client-side with local value-equality, and composition opens no database. Wheres after a projection, join, or <code>groupBy</code> match the new shape. See <a class="link" href="/idb/queries">Queries &amp; key ranges</a>.
</p>

<Code snippet={codeHtml['core-filter-idb']} />
<DocsNav
	next={{ href: '/core/projection', label: 'Projection' }}
	related={[{ href: '/core/aggregations', label: 'Aggregations' }, { href: '/knex/provider', label: 'Knex provider' }, { href: '/idb/queries', label: 'IndexedDB queries' }]}
/>
