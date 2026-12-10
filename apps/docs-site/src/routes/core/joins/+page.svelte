<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/core/filtering">Core</a></li>
		<li>Joins</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Joins</h1>
<p class="py-4 opacity-80">
	<code>join</code> accepts any iterable or query as its inner — no <code>from()</code> wrapping needed. The result selector shapes each matched pair; the same call lowers to a SQL <code>JOIN</code> on the knex provider. The default is an inner join — unmatched outers disappear. Pass <code>'left'</code> as the mode and the inner arrives as <code>Inner &#124; null</code>, so shape nullable fields explicitly (<code>(u, d) =&gt; (&#123; user: u.name, dept: d?.name ?? null &#125;)</code>). In-memory joins need one additive side-effect import — <code>import '@linq.ts/core/mem-join'</code> — which installs the family for the whole app; without it the call throws naming the exact import before reading anything.
</p>

<Code snippet={codeHtml['core-join']} />

<h2 class="text-2xl font-bold mt-8">Outer join</h2>
<p class="text-sm opacity-70 mt-2">Pass <code>'left'</code> as the fifth argument: every outer row survives, and unmatched inners arrive as <code>null</code> — shape the fallback in the result selector.</p>
<div class="mt-2">
<Code snippet={codeHtml['core-join-left']} />
</div>

<h2 class="text-2xl font-bold mt-8">Cross-source joins</h2>
<p class="text-sm opacity-70 mt-2">Direct <code>join</code> stays inside one execution context. Across connections, import <code>@linq.ts/core/join-across</code> once — the entry's only export is <code>configureJoinAcross</code> (global policy: transfer off by default) — and the same <code>join()</code> call resolves cross-context pairs at the first terminal: each remote runs on its own connection, transfer needs <code>allowTransfer</code> (global, per-store, or per-join), and composite keys plus a range <code>match</code> push down as one bound inline relation where supported — otherwise the join evaluates locally within budgets.</p>
<div class="mt-2">
<Code snippet={codeHtml['core-join-across']} />
</div>

<h2 class="text-2xl font-bold mt-8">Transparent cross-context joins</h2>
<p class="text-sm opacity-70 mt-2">Import <code>@linq.ts/core/join-across</code> once and <code>join()</code> itself resolves cross-context pairs at the first terminal — no call-site migration. Without the import, cross-context <code>join()</code> throws before SQL and names the opt-in. Policy layers as global defaults (<code>configureJoinAcross</code>, transfer off) → per-store (<code>store.joinAcrossPolicy</code>, snapshotted at transaction start) → per-join trailing box (the only place sizes and <code>match</code> are accepted — the type checker rejects them above per-join).</p>
<div class="mt-2">
<Code snippet={codeHtml['core-join-transparent']} />
</div>
<DocsNav
	next={{ href: '/core/set-ops', label: 'Set operations' }}
	related={[{ href: '/knex/sql-lowering', label: 'SQL lowering' }]}
/>
