<script lang="ts">
import DocsNav from '#lib/DocsNav.svelte'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>CUD engines</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">CUD engines</h1>
<p class="py-4 opacity-80">
	Queries read; engines write. An engine mounts on a provider and gives its writable roots (<code>from()</code> collections, <code>table()</code> handles) the write methods — <code>insert</code>, <code>update</code>, <code>delete</code>, <code>deleteFrom</code>, <code>upsert</code>, <code>mergeFrom</code>. Reads never need one: if linq is used read-only, skip this section entirely.
</p>

<h2 class="text-2xl font-bold mt-8">Engines</h2>
<div class="overflow-x-auto mt-2">
	<table class="table table-zebra table-sm">
		<thead>
			<tr>
				<th>Engine</th>
				<th>Import</th>
				<th>What it does</th>
			</tr>
		</thead>
		<tbody>
			<tr>
				<td><a class="link" href="/cud-engines/direct"><code>direct</code></a></td>
				<td><code>@linq.ts/core/direct</code></td>
				<td>Method-style writes on writable roots (<code>staff.insert(rows)</code>). The only engine today; future engines (entity tracking, migrations) mount the same way.</td>
			</tr>
		</tbody>
	</table>
</div>

<p class="text-sm opacity-70 mt-4">Compose once in your app's <code>lib/db.ts</code> and share the composed provider — that file is also where you pick the engine.</p>

<p class="text-sm opacity-70 mt-2">Targets belong to their executor: a command against a root owned by another provider (or a settled transaction) is rejected before anything mutates. Transactions stage writes — <code>commit()</code> applies them, <code>rollback()</code> discards them — and settle exactly once.</p>
<DocsNav
	next={{ href: '/cud-engines/direct', label: 'direct engine' }}
	related={[{ href: '/knex/provider', label: 'Provider setup' }]}
/>
