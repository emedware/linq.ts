<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/mongodb">MongoDB</a></li>
		<li>Aggregation</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Aggregation reference</h1>
<p class="py-4 opacity-80">
	One aggregation pipeline per terminal, stages in logical composition order. <code>toPipeline()</code> inspects the collection plus BSON-preserving cloned stages without executing; literal values can be sensitive. Guard generation rejects <code>$out</code>/<code>$merge</code>/raw-stage injection by construction.
</p>

<Code snippet={codeHtml['mongodb-aggregation']} />

<h2 class="text-2xl font-bold mt-8">Null, missing, and ordering</h2>
<p class="py-2 opacity-80 text-sm">
	Missing fields normalize to <code>null</code> for evaluation and projections; raw documents keep their shape. Server-side type guards reject incompatible array/object values with collection/path context instead of silent array matching. Null order: null-first ascending, null-last descending; collation is simple/binary. Guards add pipeline work and can limit index use — check representative filters with <code>explain</code>.
</p>

<h2 class="text-2xl font-bold mt-8">Capability matrix</h2>
<div class="overflow-x-auto text-sm py-2">
	<table class="table table-zebra">
		<thead><tr><th>Surface</th><th>MongoDB</th></tr></thead>
		<tbody>
			<tr><td>where / select / orderBy / skip / take</td><td>server-side</td></tr>
			<tr><td>inner / left equality joins (same database)</td><td><code>$lookup</code> with composed inner pipeline</td></tr>
			<tr><td>groupBy + HAVING, count / sum / avg / min / max</td><td><code>$group</code> + post-group <code>$match</code>; one aggregate command</td></tr>
			<tr><td>any / all / first / single / elementAt / minBy / maxBy</td><td>bounded probes (<code>$limit</code>)</td></tr>
			<tr><td>cursor iteration</td><td>aggregate cursor; closes on return, error, cancellation</td></tr>
			<tr><td>BSON (ObjectId / Date / Long / Decimal128)</td><td>preserved raw; numeric terminals convert only safe values</td></tr>
			<tr><td>set ops, distinct, groupJoin, selectMany, defaultIfEmpty, folds, range/repeat</td><td>reject explicitly — materialize first</td></tr>
		</tbody>
	</table>
</div>

<DocsNav
	next={{ href: '/mongodb/provider', label: 'MongoDB setup' }}
	related={[{ href: '/data-stores/execution', label: 'Execution boundaries' }, { href: '/knex/sql-lowering', label: 'SQL lowering' }]}
/>
