<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/postgrest">PostgREST</a></li>
		<li>Paging &amp; capabilities</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Paging &amp; capabilities</h1>
<p class="py-4 opacity-80">
	Reads traverse server-capped pages by their returned <code>Content-Range</code> intervals —
	a short page is never mistaken for the end. Counts are exact and window-adjusted; probes
	(
	<code>first</code>/<code>single</code>/<code>any</code>/<code>elementAt</code>) request at most
	the rows they need. Separate page requests are separate reads: <strong>no snapshot isolation</strong>
	under concurrent writes.
</p>

<Code snippet={codeHtml['postgrest-paging']} />

<h2 class="text-2xl font-bold mt-8">Capability matrix</h2>
<p class="py-2 opacity-80 text-sm">
	Filter = column-to-literal comparisons, null checks, <code>&amp;&amp;</code>/<code>||</code>/<code>!</code>
	(+ partial objects). Projection = flat fields/aliases or one scalar. Ordering = <code>orderBy</code>/<code>thenBy</code>
	chains (+ <code>reverse()</code> when ordered). Windows = normalized <code>skip</code>/<code>take</code> — nothing may follow a window (<code>where</code>/<code>orderBy</code>/<code>select</code> after <code>take</code> rejects before requests).
	Aggregates beyond exact <code>count()</code>, grouping, set ops, joins within one endpoint, and
	arbitrary JS evaluation reject explicitly. For those, materialize with <code>toArray()</code> and
	query the rows locally — locally means explicitly.
</p>

<h2 class="text-2xl font-bold mt-8">Inspection safety</h2>
<p class="py-2 opacity-80 text-sm">
	<code>toRequestPlan()</code> returns resource, encoded parameters, terminal intent, and the paging
	strategy with <strong>no credentials</strong> — but literal filter values are included, so treat plans
	as potentially sensitive before logging them.
</p>

<DocsNav
	related={[{ href: '/postgrest/provider', label: 'PostgREST setup' }, { href: '/mongodb/aggregation', label: 'MongoDB aggregation' }]}
/>
