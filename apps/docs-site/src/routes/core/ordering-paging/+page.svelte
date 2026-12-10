<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Ordering & paging</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Ordering & paging</h1>
<p class="py-4 opacity-80">
	<code>orderBy</code> / <code>orderByDescending</code> plus <code>thenBy*</code> for tiebreaks; <code>skip</code> / <code>take</code> page the ordered window (SQL: <code>LIMIT</code>/<code>OFFSET</code>). Paging past the end is not an error — it yields an empty array. On knex, <code>skip</code>/<code>take</code> compose with aggregates by wrapping the built query (<code>from(&hellip;__agg)</code>), so <code>count()</code> after paging counts the window, not the table. On in-memory roots these operators need one additive side-effect import — <code>import '@linq.ts/core/mem-order'</code> — which installs the family for the whole app; without it the call throws naming the exact import before reading anything. See <a class="link" href="/quickstart">Quickstart</a> for the full plugin list.
</p>

<Code snippet={codeHtml['core-ordering']} />
<DocsNav
	next={{ href: '/core/joins', label: 'Joins' }}
	related={[{ href: '/core/projection', label: 'Projection' }]}
/>
