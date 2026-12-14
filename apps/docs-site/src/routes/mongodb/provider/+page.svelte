<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/mongodb">MongoDB</a></li>
		<li>Provider setup</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Provider setup</h1>
<p class="py-4 opacity-80">
	<code>MongoProvider</code> wraps a caller-owned driver <code>Db</code>. <code>from(collection)</code> starts deferred read-only roots — composition and inspection send no commands; every terminal creates a fresh aggregate-cursor read. The provider closes only provider-created cursors and never calls <code>client.close()</code>. Raw reads preserve missing fields and driver-native BSON values; evaluated fields need declared scalar schemas.
</p>

<Code snippet={codeHtml['mongodb-provider']} />

<h2 class="text-2xl font-bold mt-8">Scalar schemas</h2>
<p class="py-2 opacity-80 text-sm">
	Every field referenced by a predicate, join key, computed projection, sort, group key, or aggregate argument must be declared (<code>number | string | boolean</code>, dotted paths, <code>nullable</code> for missing-or-null). Querying an undeclared field fails before any I/O. Raw reads need no schema.
</p>

<h2 class="text-2xl font-bold mt-8">Read-only boundaries</h2>
<p class="py-2 opacity-80 text-sm">
	There are no writable roots: no <code>table()</code>, no writes, no transactions. <code>empty()</code> returns no rows without commands. Cross-database joins route through the existing opt-in resolver boundary.
</p>

<DocsNav
	next={{ href: '/mongodb/aggregation', label: 'Aggregation reference' }}
	related={[{ href: '/mongodb', label: 'MongoDB overview' }, { href: '/knex/provider', label: 'Knex provider' }]}
/>
