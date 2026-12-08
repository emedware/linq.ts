<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Extension kit</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Writing a provider</h1>
<p class="py-4 opacity-80">
	A provider is a store plus queryables, all from <code>@linq.ts/core/provide</code>. Reads
	implement <code>Queryable</code> directly — no base class, no inheritance; shared helpers do the
	heavy lifting. Writes extend <code>ATable</code> + <code>AStore</code> and implement a single
	<code>doExecute</code>: the 14 verb methods, guards, and transactions come free. Look at the
	<a class="link" href="/knex/provider">Knex provider</a> for the full-fidelity example and
	<code>packages/idb</code> for the browser-shaped one.
</p>

<h2 class="text-2xl font-bold mt-8">Reads: implement Queryable</h2>
<p class="py-2 opacity-80 text-sm">
	Providers implement <code>Queryable</code> directly and call the shared helpers — there is no
	<code>AQueryable</code> to extend. Push down what the backend does natively (Knex lowers
	<code>where/select/orderBy</code> to SQL, IndexedDB lowers key equality to
	<code>IDBKeyRange</code>); delegate the rest to <code>MemQueryable</code> over fetched rows.
	<code>parsePredicate / parseObject / parseScalarLambda</code> turn lambdas <em>and</em> partial
	objects into backend conditions, and the <code>*OrDefaultImpl</code> helpers supply the fallback
	overloads. Every operator clones the pipeline; nothing touches the backend until a terminal runs.
</p>
<div class="mt-2">
<Code snippet={codeHtml['provider-read']} />
</div>

<h2 class="text-2xl font-bold mt-8">Writes: extend ATable + AStore</h2>
<p class="py-2 opacity-80 text-sm">
	Tables extend <code>ATable&lt;Entry, Handle&gt;</code> (brand, handle/owner wiring, all 14 verbs
	in both count and <code>*Get</code> form); stores extend <code>AStore&lt;Handle&gt;</code>
	(transactions, ownership checks). The only method to implement is
	<code>doExecute(target, command, result)</code>: switch on <code>command.kind</code>
	(<code>insert / update / delete / deleteFrom / upsert / mergeFrom</code>) and run it against the
	backend. Guards (<code>allowFullTable</code>, <code>expected</code>), snapshot detachment, and
	transaction binding are inherited — see <a class="link" href="/writes">Writes</a> for the model
	they implement.
</p>
<div class="mt-2">
<Code snippet={codeHtml['provider-write']} />
</div>

<h2 class="text-2xl font-bold mt-8">Checklist</h2>
<ul class="list-disc list-inside opacity-80 space-y-1 mt-2 text-sm">
	<li>Composing — including <code>toSQL()</code>-style inspection — executes nothing.</li>
	<li>Derived views stay verb-free: only roots carry the table brand (<code>isTable</code> probes it, not <code>instanceof</code>).</li>
	<li>Reject cross-store targets and post-settlement use before mutating.</li>
	<li><code>null</code> matches only <code>null</code>; <code>undefined</code> never overwrites; whole-table matches need <code>allowFullTable</code>.</li>
</ul>
<DocsNav
	next={{ href: '/knex/provider', label: 'Knex provider' }}
	related={[{ href: '/writes', label: 'Writes' }, { href: '/knex/sql-lowering', label: 'SQL lowering' }]}
/>
