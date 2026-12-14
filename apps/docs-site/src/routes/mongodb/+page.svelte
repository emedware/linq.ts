<script lang="ts">
import DocsNav from '#lib/DocsNav.svelte'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>MongoDB</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">MongoDB provider</h1>
<p class="py-4 opacity-80">
	Read-only aggregation provider: the same <code>Queryable</code> surface as in-memory/Knex, lowered to one aggregation pipeline per terminal. The caller owns the driver client — the provider never closes it.
</p>

<div class="grid md:grid-cols-2 gap-4 mt-4">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Setup tutorial</h2>
			<p class="text-sm opacity-70">Collection roots, caller ownership, scalar schemas, BSON codecs.</p>
			<div class="card-actions justify-end mt-2">
				<a href="/mongodb/provider" class="btn btn-sm btn-primary">Setup</a>
			</div>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Aggregation reference</h2>
			<p class="text-sm opacity-70">Pipeline lowering, null/missing rules, joins, and the capability matrix.</p>
			<div class="card-actions justify-end mt-2">
				<a href="/mongodb/aggregation" class="btn btn-sm">Aggregation</a>
			</div>
		</div>
	</div>
</div>
<DocsNav
	next={{ href: '/mongodb/provider', label: 'MongoDB setup' }}
	related={[{ href: '/knex/provider', label: 'Knex reference' }, { href: '/idb/provider', label: 'IndexedDB reference' }]}
/>
