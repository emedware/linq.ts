<script lang="ts">
	import Code from '#lib/Code.svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/cud-engines">Writes</a></li>
		<li>table writes</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">table writes</h1>
<p class="py-4 opacity-80">
	Native write verbs on every table root — no composition step; <code>mem.from(rows)</code>, <code>store.table(name)</code>, and <code>store.store(name)</code> roots expose one method per write command. Every command has a
	<code>*Get</code>
	twin — same mutation, but returning the affected row snapshots instead of a count, for when the
	caller needs to see what was written (post-images for <code>insert</code>/<code>
		update
	</code>/<code>upsert</code>, pre-images for <code>delete</code>). Reads are untouched — if linq is
	used read-only, skip this section.
</p>

<div class="mt-2">
	<Code snippet={codeHtml['direct-setup']} />
</div>

<h2 class="text-2xl font-bold mt-8">insert</h2>
<div class="mt-2">
	<Code snippet={codeHtml['direct-insert']} />
</div>

<h2 class="text-2xl font-bold mt-8">update</h2>
<div class="mt-2">
	<Code snippet={codeHtml['direct-update']} />
</div>
<p class="text-sm opacity-70 mt-2">
	An object <code>match</code> with no defined fields selects the whole table and throws unless you
	pass <code>allowFullTable: true</code>. <code>expected: 'one'</code> rejects zero or multiple matches
	before mutating.
</p>

<h2 class="text-2xl font-bold mt-8">delete</h2>
<div class="mt-2">
	<Code snippet={codeHtml['direct-delete']} />
</div>

<h2 class="text-2xl font-bold mt-8">deleteFrom</h2>
<p class="text-sm opacity-70 mt-2">
	Source-driven delete: removes exactly the target rows matched by a source query via
	<code>match(target, source)</code>. Duplicate hits are idempotent — each affected target is
	deleted once, never rejected like merge pairings. Whole-table hit-sets need
	<code>allowFullTable: true</code>. Works on every provider (Knex lowers it to one
	<code>DELETE WHERE EXISTS</code>, no MERGE needed).
</p>

<h2 class="text-2xl font-bold mt-8">upsert</h2>
<div class="mt-2">
	<Code snippet={codeHtml['direct-upsert']} />
</div>

<h2 class="text-2xl font-bold mt-8">mergeFrom</h2>
<p class="text-sm opacity-70 mt-2">
	Upsert driven by a source query: each source row is paired 1:1 with a target row via <code>
		match(target, source)
	</code>. Duplicate pairings (two sources for one target, or one source for two targets) throw
	before anything mutates — on failure the target is untouched.
</p>
<div class="mt-2">
	<Code snippet={codeHtml['direct-merge']} />
</div>
<ul class="list-disc list-inside opacity-80 space-y-1 mt-2 text-sm">
	<li>
		<code>whenMatched(target, source)</code> — returns the patch applied to the matched target row (only
		the returned properties are overwritten; both callbacks receive row snapshots, so mutating their
		arguments cannot corrupt stored rows).
	</li>
	<li>
		<code>whenNotMatched(source)</code> — returns the full row inserted for an unmatched source row.
	</li>
</ul>

<h2 class="text-2xl font-bold mt-8">Sync writes (in-memory)</h2>
<p class="opacity-80 mt-2">
	<code>core/sync</code> <code>from(rows)</code> over an object collection (<code
		>Entry[] | Set&lt;Entry&gt;</code
	>) yields a sync table with the same verbs returning plain counts/snapshots — no promises.
	Any other non-string iterable yields a read-only <code>SyncQuerySource</code>. Matching,
	defined-patch, clone, plan, and guard logic is shared with async; only
	<code>mergeFrom</code>/<code>deleteFrom</code> materialization differs (sync
	<code>toArray()</code>, rejecting async sources before mutation).
</p>
<div class="mt-2">
	<Code snippet={codeHtml['sync-writes']} />
</div>

<h2 class="text-2xl font-bold mt-8">transaction</h2>
<p class="opacity-80 mt-2">
	One atomic callback over named writable roots. Bound roots keep their entry types and expose ordinary
	direct methods plus transaction-scoped reads, so queries inside the callback observe staged writes.
	The callback result resolves after commit; a throw rolls everything back and rethrows. Escaped roots
	reject after settlement — await everything inside the callback.
</p>
<div class="mt-2">
<Code snippet={codeHtml['direct-transaction-mem']} />
</div>
<p class="text-sm opacity-70 mt-2">
	Memory: pass mem.from(rows) roots (arrays or Sets). The live collections stay untouched until
	commit; aliases of the same collection share staged state.
</p>
<div class="mt-2">
<Code snippet={codeHtml['direct-transaction-knex']} />
</div>
<p class="text-sm opacity-70 mt-2">
	Knex: pass store.table(name) roots — reads and writes run on one transaction connection. 
</p>
<DocsNav
	next={{ href: '/knex/provider', label: 'Provider setup' }}
	related={[{ href: '/cud-engines', label: 'CUD engines' }]}
/>
