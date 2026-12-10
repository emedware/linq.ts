<script lang="ts">
	import Code from '#lib/Code.svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/writes">Writes</a></li>
		<li>Verb methods</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Verb methods</h1>
<p class="py-4 opacity-80">
	One method per write command on every table root — <code>mem.from(rows)</code>, <code>store.table(name)</code>, and <code>store.store(name)</code>. Every command has a
	<code>*Get</code>
	twin — same mutation, but returning the affected row snapshots instead of a count, for when the
	caller needs to see what was written (post-images for <code>insert</code>/<code>
		update
	</code>/<code>upsert</code>, pre-images for <code>delete</code>). This is one of two spellings for the same write model — the other is the <a class="link" href="/lq/writes">lq verbs</a>, which build the same deferred commands. Guards (<code>allowFullTable</code>, <code>expected</code>) live here; the lq page shows only the syntax that feeds them. Reads are untouched — if linq is
	used read-only, skip this section.
</p>

<div class="mt-2">
	<Code snippet={codeHtml['verb-setup']} />
</div>

<h2 class="text-2xl font-bold mt-8">insert</h2>
<div class="mt-2">
	<Code snippet={codeHtml['verb-insert']} />
</div>

<h2 class="text-2xl font-bold mt-8">update</h2>
<div class="mt-2">
	<Code snippet={codeHtml['verb-update']} />
</div>
<p class="text-sm opacity-70 mt-2">
	An object <code>match</code> with no defined fields selects the whole table and throws unless you
	pass <code>allowFullTable: true</code>. <code>expected: 'one'</code> rejects zero or multiple matches
	before mutating.
</p>

<h2 class="text-2xl font-bold mt-8">delete</h2>
<div class="mt-2">
	<Code snippet={codeHtml['verb-delete']} />
</div>

<h2 class="text-2xl font-bold mt-8">deleteFrom</h2>
<p class="text-sm opacity-70 mt-2">
	Source-driven delete: removes exactly the target rows matched by a source query via
	<code>match(target, source)</code>. Duplicate hits are idempotent — each affected target is
	deleted once, never rejected like merge pairings. Whole-table hit-sets need
	<code>allowFullTable: true</code>. Works on every provider (Knex lowers it to one
	<code>DELETE WHERE EXISTS</code>, no MERGE needed).
</p>
<div class="mt-2">
	<Code snippet={codeHtml['verb-delete-from']} />
</div>

<h2 class="text-2xl font-bold mt-8">upsert</h2>
<div class="mt-2">
	<Code snippet={codeHtml['verb-upsert']} />
</div>

<h2 class="text-2xl font-bold mt-8">mergeFrom</h2>
<p class="text-sm opacity-70 mt-2">
	Upsert driven by a source query: each source row is paired 1:1 with a target row via <code>
		match(target, source)
	</code>. Duplicate pairings (two sources for one target, or one source for two targets) throw
	before anything mutates — on failure the target is untouched.
</p>
<div class="mt-2">
	<Code snippet={codeHtml['verb-merge']} />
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
	<code>core/sync</code> <code>from(rows)</code> over Array/Set yields a live
	<code>SyncMemTable</code> shell; any other non-string iterable yields a read-only
	<code>SyncQueryable</code> view. Additive imports — narrow write plugins
	(<code>import '@linq.ts/core/mem-insert'</code>,
	<code>import '@linq.ts/core/mem-update'</code>,
	<code>import '@linq.ts/core/mem-merge'</code> for
	upsert/<code>mergeFrom</code>/<code>deleteFrom</code>, or the full
	<code>import '@linq.ts/core/mem'</code> umbrella) — restore the
	write runner: tables expose the same verbs returning plain counts/snapshots — no promises.
	Without the import, writes throw the opt-in error loudly, never
	silent. Matching, defined-patch, clone, plan, and guard logic is shared with async; only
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
<Code snippet={codeHtml['verb-transaction-mem']} />
</div>
<p class="text-sm opacity-70 mt-2">
	Memory: pass mem.from(rows) roots (arrays or Sets). The live collections stay untouched until
	commit; aliases of the same collection share staged state.
</p>
<div class="mt-2">
<Code snippet={codeHtml['verb-transaction-knex']} />
</div>
<p class="text-sm opacity-70 mt-2">
	Knex: pass store.table(name) roots — reads and writes run on one transaction connection. 
</p>
<DocsNav
	next={{ href: '/knex/provider', label: 'Provider setup' }}
	related={[
		{ href: '/writes', label: 'Writes' },
		{ href: '/lq/writes', label: 'LQ writes' },
	]}
/>
