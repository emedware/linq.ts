<script lang="ts">
import DocsNav from '#lib/DocsNav.svelte'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>PostgREST</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">PostgREST provider</h1>
<p class="py-4 opacity-80">
	Read-only deferred LINQ over a PostgREST HTTP API. The caller owns the transport and the auth
	headers; the provider owns complete, range-proven paged reads.
</p>

<div class="grid md:grid-cols-2 gap-4 mt-4">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Setup tutorial</h2>
			<p class="text-sm opacity-70">Base URL, injected fetch, per-execution headers, unique keys.</p>
			<div class="card-actions justify-end mt-2">
				<a href="/postgrest/provider" class="btn btn-sm btn-primary">Setup</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Paging &amp; capabilities</h2>
			<p class="text-sm opacity-70">Exact count, bounded probes, CORS headers, capability matrix.</p>
			<div class="card-actions justify-end mt-2">
				<a href="/postgrest/paging" class="btn btn-sm">Paging</a>
			</div>
		</div>
	</div>
</div>
<DocsNav
	next={{ href: '/postgrest/provider', label: 'PostgREST setup' }}
	related={[{ href: '/mongodb', label: 'MongoDB overview' }, { href: '/knex/provider', label: 'Knex reference' }]}
/>
