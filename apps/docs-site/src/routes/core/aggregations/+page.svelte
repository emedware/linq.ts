<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Aggregations</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Aggregations</h1>
<p class="py-4 opacity-80">
	<code>count / sum / avg / min / max</code> fold a sequence to one value (<code>average</code> is an alias of <code>avg</code>). The same call runs in-memory on arrays and as one SQL statement on knex — the page shows both sides. Empty-sequence behavior is C#-faithful: <code>min / max / avg</code> throw <code>InvalidOperationException</code> on zero rows, while <code>sum</code> and <code>count</code> return <code>0</code>. In-memory reductions need one additive side-effect import — <code>import '@linq.ts/core/mem-aggregate'</code> — and grouped queries need <code>import '@linq.ts/core/mem-group'</code>; each installs its family for the whole app, and without it the call throws naming the exact import before reading anything.
</p>

<h2 class="text-2xl font-bold mt-6">In-memory</h2>
<div class="mt-2">
<Code snippet={codeHtml['core-agg']} />
</div>
<h2 class="text-2xl font-bold mt-6">Grouped</h2>
<div class="mt-2">
<Code snippet={codeHtml['core-agg-group']} />
</div>
<h2 class="text-2xl font-bold mt-6">What the server receives</h2>
<p class="text-sm opacity-70 mt-2">One statement: per-group <code>COUNT</code>/<code>AVG</code> computed where the rows live, not in JS.</p>
<div class="mt-2">
<Code snippet={codeHtml['core-agg-sql']} title="SQL — groupBy lowers to GROUP BY" />
</div>

<h2 class="text-2xl font-bold mt-6">Partial predicates on counts</h2>
<p class="text-sm opacity-70 mt-2"><code>count</code> / <code>longCount</code> (and <code>any</code> / <code>all</code>) take the same callback-or-partial predicates as <code>where</code> — see <a class="link" href="/core/filtering">Filtering</a> for the full semantics. Omitted predicates count every row in the current window; empty objects match every row.</p>
<div class="mt-2">
<Code snippet={codeHtml['core-filter-partial']} title="ts — count/all with partial objects" />
</div>
<DocsNav
	next={{ href: '/writes', label: 'Writes' }}
	related={[{ href: '/writes/verb-methods', label: 'Verb methods' }]}
/>
