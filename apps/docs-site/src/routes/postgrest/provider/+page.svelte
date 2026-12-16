<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/postgrest">PostgREST</a></li>
		<li>Provider setup</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Provider setup</h1>
<p class="py-4 opacity-80">
	<code>PostgrestProvider</code> takes a base URL, an injected <code>fetch</code>, and a
	per-execution header supplier. Composition and <code>toRequestPlan()</code> inspection send no
	requests; every terminal re-reads with fresh headers. Authentication lives in your supplier —
	never on query objects, never in plans.
</p>

<Code snippet={codeHtml['postgrest-provider']} />

<h2 class="text-2xl font-bold mt-8">Unique paging keys</h2>
<p class="py-2 opacity-80 text-sm">
	Declare <code>resources: {'{ users: { uniqueKeys: [\'id\'] } }'}</code>. Multi-page reads append
	them as deterministic tie-breakers; without them a read needing a second page fails explicitly
	instead of returning unstable partial results.
</p>

<h2 class="text-2xl font-bold mt-8">CORS &amp; authorization</h2>
<p class="py-2 opacity-80 text-sm">
	Browser calls must expose <code>Content-Range</code> (<code>Access-Control-Expose-Headers:
	Content-Range, Accept-Ranges</code>) or paged reads fail with a setup diagnostic. Keep row-level
	security and role grants in PostgreSQL — the provider only forwards your <code>Authorization</code>
	header. Cancellation: pass <code>signal</code> in the provider options.
</p>

<h2 class="text-2xl font-bold mt-8">Read-only boundaries</h2>
<p class="py-2 opacity-80 text-sm">
	There are no writable roots: no <code>table()</code>, no writes, no transactions.
	<code>empty()</code> returns no rows without requests. Cross-context joins route through core's
	opt-in resolver seam.
</p>

<DocsNav
	next={{ href: '/postgrest/paging', label: 'Paging & capabilities' }}
	related={[{ href: '/postgrest', label: 'PostgREST overview' }, { href: '/mongodb/provider', label: 'MongoDB provider' }]}
/>
