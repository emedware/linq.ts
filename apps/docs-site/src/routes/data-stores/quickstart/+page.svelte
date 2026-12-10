<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/data-stores">Data stores</a></li>
		<li>Quickstart</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Data-store quickstart</h1>
<p class="py-4 opacity-80">
	A complete local walkthrough over SQLite: explicit quoted-value binding, plan inspection before
	execution, and a commit plus a rollback. Deterministic, self-contained, and self-cleaning —
	the executable source (<code>examples/datastore-quickstart.ts</code>) creates its own
	<code>:memory:</code> database and destroys it. Requires the private
	<code>@linq.ts/knex</code> workspace package (local tarball) plus <code>knex</code> and
	<code>sqlite3</code>.
</p>

<Code snippet={codeHtml['datastore-quickstart']} />

<p class="text-sm opacity-70 mt-4">
	Expected outcome: rows <code>[&#123; name: 'Alice' &#125;, &#123; name: 'Bo' &#125;]</code>,
	a one-statement plan with a <code>?</code> binding, two committed rows, and zero <code>Zed</code>
	rows after rollback. Next: <a class="link" href="/data-stores/execution">execution boundaries</a>
	for translation limits, streaming, and transaction scope.
</p>
<DocsNav
	next={{ href: '/data-stores/execution', label: 'Execution boundaries' }}
	related={[{ href: '/data-stores', label: 'Data stores' }, { href: '/knex/provider', label: 'Knex reference' }, { href: '/install', label: 'Installation' }]}
/>
